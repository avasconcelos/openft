//! Finding a radio's CAT port and sound card without unplugging anything.
//! Only reading commands go to the radio: never PTT, never a setting.

use std::time::Instant;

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

/// The output on the same USB card as the input.
pub fn output_for(input_usb: &str, outputs: &[Dev]) -> Option<String> {
    outputs
        .iter()
        .find(|d| d.usb.as_deref() == Some(input_usb))
        .map(|d| d.id.clone())
}

/// Asks the radio for its frequency on `port` at each baud in turn; the
/// first answer wins.
pub fn probe(model: u32, port: &str, bauds: &[u32], deadline: Instant) -> Option<(u32, u64)> {
    for &baud in bauds {
        if Instant::now() > deadline {
            break;
        }
        let r = openft_rig::Rigctld::start(model, port, baud).and_then(|d| {
            crate::leftovers::remember(d.pid(), d.port());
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
    fn the_output_is_the_one_on_the_same_card() {
        let outs = [dev("o1", Some("k:5")), dev("o2", Some("k:3.1"))];
        assert_eq!(output_for("k:3.1", &outs), Some("o2".into()));
        assert_eq!(output_for("k:9", &outs), None);
    }
}
