//! Finding a radio's CAT port and sound card without unplugging anything.
//! Only reading commands go to the radio, plus the attenuator (or preamp),
//! which is always put back. Never PTT.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use openft_core::usb;
use openft_rig::{Rig, RigError};
use serde::Serialize;

/// A sound card as the detection sees it.
#[derive(Debug, Clone)]
pub struct Dev {
    pub id: String,
    pub usb: Option<String>,
}

/// How the sound card was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum How {
    /// On the same USB hub as the CAT port (radio with a built-in USB hub).
    Hub,
    /// The only USB card no other radio uses.
    Only,
    /// Its noise changed when openft switched the attenuator.
    Att,
}

/// The sound card of the radio whose CAT port is on `cat_usb`, when the USB
/// layout alone tells: same hub as the CAT port, or the only free USB card.
/// `claimed`: ids other radios already use.
pub fn pick_audio(
    cat_usb: Option<&str>,
    inputs: &[Dev],
    claimed: &[String],
) -> Option<(String, How)> {
    let cat = cat_usb.and_then(|k| usb::parse(&format!("{k}:1.0")));
    if let Some(cat) = &cat {
        let hub = inputs.iter().find(|d| {
            d.usb
                .as_deref()
                .and_then(|k| usb::parse(&format!("{k}:1.0")))
                .is_some_and(|p| usb::same_hub(&p, cat))
        });
        if let Some(d) = hub {
            return Some((d.id.clone(), How::Hub));
        }
    }
    let free: Vec<&Dev> = inputs
        .iter()
        .filter(|d| d.usb.is_some() && !claimed.contains(&d.id))
        .collect();
    match free.as_slice() {
        [only] => Some((only.id.clone(), How::Only)),
        _ => None,
    }
}

/// The one input whose level moved by 6 dB or more; none or several: None.
pub fn changed(before: &[(String, f32)], after: &[(String, f32)]) -> Option<String> {
    let moved: Vec<&String> = after
        .iter()
        .filter(|(id, a)| {
            before
                .iter()
                .find(|(b, _)| b == id)
                .is_some_and(|(_, b)| (a - b).abs() >= 6.0)
        })
        .map(|(id, _)| id)
        .collect();
    match moved.as_slice() {
        [one] => Some((*one).clone()),
        _ => None,
    }
}

/// The output on the same USB card as the input.
pub fn output_for(input_usb: &str, outputs: &[Dev]) -> Option<String> {
    outputs
        .iter()
        .find(|d| d.usb.as_deref() == Some(input_usb))
        .map(|d| d.id.clone())
}

/// Runs `f` with the attenuator switched (on if it was off, off if it was
/// on); falls back to the preamp when the radio has no attenuator through
/// CAT. Whatever `f` returns, the old setting is put back.
pub fn with_attenuator<T>(
    rig: &mut Rig,
    f: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let (name, old, on) = match rig.level("ATT") {
        Ok(Some(v)) => ("ATT", v, 20.0),
        _ => match rig.level("PREAMP") {
            Ok(Some(v)) => ("PREAMP", v, 10.0),
            _ => {
                return Err(
                    "the radio switches neither its attenuator nor its preamp through CAT".into(),
                )
            }
        },
    };
    let new = if old > 0.0 { 0.0 } else { on };
    rig.set_level(name, new).map_err(|e| e.to_string())?;
    crate::applog::line("detect", &format!("{name} {old} -> {new}"));
    let out = f();
    let back = rig.set_level(name, old);
    crate::applog::line("detect", &format!("{name} back to {old}: {back:?}"));
    out
}

/// Average level of each input over `secs`, all at once. Inputs that don't
/// open are left out.
pub fn levels(ids: &[String], secs: f64) -> Vec<(String, f32)> {
    let captures: Vec<(String, openft_audio::Capture)> = ids
        .iter()
        .filter_map(|id| Some((id.clone(), openft_audio::Capture::start(id).ok()?)))
        .collect();
    let mut sums: HashMap<String, (f32, u32)> = HashMap::new();
    let end = Instant::now() + Duration::from_secs_f64(secs);
    while Instant::now() < end {
        for (id, c) in &captures {
            while let Ok(openft_audio::AudioEvent::Block { level_db, .. }) = c.blocks().try_recv() {
                let e = sums.entry(id.clone()).or_default();
                e.0 += level_db;
                e.1 += 1;
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    sums.into_iter()
        .filter(|(_, (_, n))| *n > 0)
        .map(|(id, (s, n))| (id, s / n as f32))
        .collect()
}

/// Asks the radio for its frequency on `port` at each baud in turn; the
/// first answer wins.
pub fn probe(model: u32, port: &str, bauds: &[u32], deadline: Instant) -> Option<(u32, u64)> {
    for &baud in bauds {
        if Instant::now() > deadline {
            break;
        }
        let r = openft_rig::Rigctld::start(model, port, baud).and_then(|d| {
            let f = Rig::connect(&d.addr())?.frequency();
            drop(d);
            f
        });
        crate::applog::line("detect", &format!("{port} @ {baud}: {r:?}"));
        if let Ok(hz) = r {
            return Some((baud, hz));
        }
        if matches!(r, Err(RigError::NotInstalled)) {
            break;
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dev(id: &str, usb: Option<&str>) -> Dev {
        Dev {
            id: id.into(),
            usb: usb.map(Into::into),
        }
    }

    #[test]
    fn the_card_on_the_cat_ports_hub_wins() {
        let ins = [
            dev("a", Some("pci-0000:00:14.0-usb-0:3.1")),
            dev("b", Some("pci-0000:00:14.0-usb-0:5")),
        ];
        assert_eq!(
            pick_audio(Some("pci-0000:00:14.0-usb-0:3.2"), &ins, &[]),
            Some(("a".into(), How::Hub))
        );
    }

    #[test]
    fn the_only_free_usb_card_is_picked_and_cards_of_other_radios_are_not() {
        let ins = [
            dev("a", Some("pci-0000:00:14.0-usb-0:3.1")),
            dev("b", Some("pci-0000:00:14.0-usb-0:5")),
            dev("int", None),
        ];
        assert_eq!(
            pick_audio(None, &ins, &["a".into()]),
            Some(("b".into(), How::Only))
        );
        assert_eq!(pick_audio(None, &ins, &[]), None);
    }

    #[test]
    fn only_one_clear_change_counts() {
        let b = [("a".to_string(), 40.0), ("b".to_string(), 42.0)];
        assert_eq!(
            changed(&b, &[("a".into(), 20.0), ("b".into(), 41.5)]),
            Some("a".into())
        );
        assert_eq!(changed(&b, &[("a".into(), 20.0), ("b".into(), 20.0)]), None);
        assert_eq!(changed(&b, &[("a".into(), 37.0), ("b".into(), 43.0)]), None);
    }

    #[test]
    fn the_output_is_the_one_on_the_same_card() {
        let outs = [dev("o1", Some("k:5")), dev("o2", Some("k:3.1"))];
        assert_eq!(output_for("k:3.1", &outs), Some("o2".into()));
        assert_eq!(output_for("k:9", &outs), None);
    }
}
