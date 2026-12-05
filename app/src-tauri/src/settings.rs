//! User settings kept as JSON in the app's config folder.

use std::path::Path;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Own callsign, used to highlight who called you.
    pub callsign: String,
    /// Own Maidenhead locator (4 characters are sent in CQ).
    pub grid: String,
    /// Audio input id (see `openft_audio::list_inputs`).
    pub input: String,
    /// Audio output id that feeds the radio (see `openft_audio::list_outputs`).
    pub output: String,
    /// Radio control (CAT); model 0 = none.
    pub rig: crate::rig::RigSettings,
}

/// Reads settings; a missing or damaged file gives the defaults.
pub fn load(path: &Path) -> Settings {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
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
    fn roundtrip_and_defaults() {
        let dir = std::env::temp_dir().join(format!("openft-settings-{}", std::process::id()));
        let path = dir.join("settings.json");
        assert_eq!(load(&path), Settings::default());
        let s = Settings {
            callsign: "PY2XYZ".into(),
            grid: "GG66".into(),
            input: "pulseaudio:x".into(),
            output: "pulseaudio:y".into(),
            rig: crate::rig::RigSettings {
                model: 3088,
                port: "/dev/serial/by-id/usb-FTDI".into(),
                baud: 19200,
            },
        };
        save(&path, &s).unwrap();
        assert_eq!(load(&path), s);
        std::fs::write(&path, "not json").unwrap();
        assert_eq!(load(&path), Settings::default());
        let _ = std::fs::remove_dir_all(dir);
    }
}
