//! User settings kept as JSON in the app's config folder.

use std::path::Path;

use serde::{Deserialize, Serialize};

/// One radio: how openft hears it, feeds it, and controls it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Radio {
    pub id: String,
    /// Nickname, e.g. "G90 de casa". Empty until the user names it.
    pub name: String,
    /// Audio from the radio (RX), see `openft_audio::list_inputs`.
    pub input: String,
    /// Audio to the radio (TX), see `openft_audio::list_outputs`.
    pub output: String,
    /// Radio control (CAT); model 0 = none.
    pub rig: crate::rig::RigSettings,
}

/// What a device is to a radio: its audio in, its audio out, or its CAT port.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceKind {
    Rx,
    Tx,
    Cat,
}

/// A name the user gave a sound card or serial port ("IC-7300 RX"), kept
/// by the USB socket it is on, so identical devices don't swap names.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeviceName {
    pub kind: DeviceKind,
    /// `openft_core::usb::UsbPort::key`
    pub usb: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Own callsign, used to highlight who called you.
    pub callsign: String,
    /// Own Maidenhead locator (4 characters are sent in CQ).
    pub grid: String,
    pub radios: Vec<Radio>,
    /// Id of the radio in use.
    pub active: String,
    /// Other programs openft sends to (WSJT-X protocol).
    pub share: crate::share::ShareSettings,
    /// Reporting heard stations to PSK Reporter.
    pub psk: crate::psk::PskSettings,
    /// Sending contacts and decodes to om-logger.
    pub omlog: crate::omlog::OmlogSettings,
    /// Names given to sound cards and serial ports.
    pub names: Vec<DeviceName>,
    // Before radio profiles there was a single radio: read only, to migrate.
    #[serde(skip_serializing)]
    input: String,
    #[serde(skip_serializing)]
    output: String,
    #[serde(skip_serializing)]
    rig: crate::rig::RigSettings,
}

impl Settings {
    /// Settings from older versions: their single radio becomes the first profile.
    fn migrate(mut self) -> Settings {
        if self.radios.is_empty() && !self.input.is_empty() {
            self.radios.push(Radio {
                id: "1".into(),
                name: String::new(),
                input: std::mem::take(&mut self.input),
                output: std::mem::take(&mut self.output),
                rig: std::mem::take(&mut self.rig),
            });
        }
        if !self.radios.iter().any(|r| r.id == self.active) {
            self.active = self
                .radios
                .first()
                .map(|r| r.id.clone())
                .unwrap_or_default();
        }
        self
    }
}

/// Reads settings; a missing or damaged file gives the defaults.
pub fn load(path: &Path) -> Settings {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Settings>(&s).ok())
        .unwrap_or_default()
        .migrate()
}

pub fn save(path: &Path, settings: &Settings) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(
        path,
        serde_json::to_string_pretty(settings).expect("plain struct"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_settings_load_without_names_and_names_round_trip() {
        let old: Settings =
            serde_json::from_str(r#"{"callsign":"PY4KS","grid":"GH80AC","radios":[],"active":""}"#)
                .unwrap();
        assert!(old.names.is_empty());
        let mut s = old.clone();
        s.names.push(DeviceName {
            kind: DeviceKind::Rx,
            usb: "pci-0000:00:14.0-usb-0:3.1".into(),
            name: "IC-7300 RX".into(),
        });
        let text = serde_json::to_string(&s).unwrap();
        assert!(text.contains(r#""kind":"rx""#));
        let back: Settings = serde_json::from_str(&text).unwrap();
        assert_eq!(back.names, s.names);
    }

    #[test]
    fn single_radio_from_older_versions_becomes_a_profile() {
        let dir = std::env::temp_dir().join(format!("openft-migrate-{}", std::process::id()));
        let path = dir.join("settings.json");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            &path,
            r#"{"callsign":"PY4KS","grid":"GH80AC","input":"in","output":"out","rig":{"model":3088,"port":"/dev/ttyUSB0","baud":19200}}"#,
        )
        .unwrap();
        let s = load(&path);
        assert_eq!(s.radios.len(), 1);
        assert_eq!(s.active, s.radios[0].id);
        assert_eq!(
            (s.radios[0].input.as_str(), s.radios[0].output.as_str()),
            ("in", "out")
        );
        assert_eq!(s.radios[0].rig.model, 3088);
        save(&path, &s).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(
            !text.contains("\"input\": \"in\",\n  \"output\""),
            "old fields are not written back: {text}"
        );
        assert_eq!(load(&path), s);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn roundtrip_and_defaults() {
        let dir = std::env::temp_dir().join(format!("openft-settings-{}", std::process::id()));
        let path = dir.join("settings.json");
        assert_eq!(load(&path), Settings::default());
        let s = Settings {
            callsign: "PY2XYZ".into(),
            grid: "GG66".into(),
            radios: vec![Radio {
                id: "a".into(),
                name: "G90".into(),
                input: "pulseaudio:x".into(),
                output: "pulseaudio:y".into(),
                rig: crate::rig::RigSettings {
                    model: 3088,
                    port: "/dev/serial/by-id/usb-FTDI".into(),
                    baud: 19200,
                    ptt: crate::rig::Ptt::Cat,
                },
            }],
            active: "a".into(),
            ..Settings::default()
        };
        save(&path, &s).unwrap();
        assert_eq!(load(&path), s);
        std::fs::write(&path, "not json").unwrap();
        assert_eq!(load(&path), Settings::default());
        let _ = std::fs::remove_dir_all(dir);
    }
}
