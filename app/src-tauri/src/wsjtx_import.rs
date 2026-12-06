//! Taking over from WSJT-X on this computer: its station, radio and audio
//! settings (WSJT-X.ini) and its contact log (wsjtx_log.adi).

use std::path::{Path, PathBuf};

use serde::Serialize;

/// What openft found of WSJT-X. Empty strings mean "not set there".
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub callsign: String,
    pub grid: String,
    /// The radio as WSJT-X names it, e.g. "Xiegu G90".
    pub rig: String,
    /// Its Hamlib model number in openft; 0 when unknown or none.
    pub rig_model: u32,
    /// Serial port, or "host:port" of a rigctld.
    pub port: String,
    pub baud: u32,
    /// "vox", "cat", or "" for methods openft does not do yet.
    pub ptt: String,
    /// Sound device names as WSJT-X stores them.
    pub input: String,
    pub output: String,
    /// The WSJT-X log, when there is one.
    pub log: Option<PathBuf>,
}

/// `key=value` lines of one INI section; Qt quotes values holding commas.
fn section(text: &str, name: &str) -> Vec<(String, String)> {
    let mut inside = false;
    let mut out = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            inside = line == format!("[{name}]");
        } else if inside {
            if let Some((k, v)) = line.split_once('=') {
                let v = v.trim();
                let v = v
                    .strip_prefix('"')
                    .and_then(|v| v.strip_suffix('"'))
                    .unwrap_or(v);
                out.push((k.trim().to_string(), v.to_string()));
            }
        }
    }
    out
}

/// Reads WSJT-X.ini. `models` are Hamlib's (id, maker, name), to number the radio.
pub fn parse_ini(text: &str, models: &[(u32, String, String)]) -> Found {
    let cfg = section(text, "Configuration");
    let get = |k: &str| {
        cfg.iter()
            .find(|(key, _)| key == k)
            .map(|(_, v)| v.clone())
            .unwrap_or_default()
    };
    let rig = get("Rig");
    let network = rig.to_ascii_lowercase().contains("net rigctl");
    let rig_model = if rig.is_empty() || rig == "None" {
        0
    } else if network {
        2
    } else {
        models
            .iter()
            .find(|(_, maker, name)| format!("{maker} {name}").eq_ignore_ascii_case(&rig))
            .map(|(id, ..)| *id)
            .unwrap_or(0)
    };
    let ptt = get("PTTMethod");
    Found {
        callsign: get("MyCall"),
        grid: get("MyGrid"),
        rig: if rig == "None" { String::new() } else { rig },
        rig_model,
        port: if network {
            get("CATNetworkPort")
        } else {
            get("CATSerialPort")
        },
        baud: get("CATSerialRate").parse().unwrap_or(0),
        ptt: if ptt.contains("PTT_method_VOX") {
            "vox".into()
        } else if ptt.contains("PTT_method_CAT") {
            "cat".into()
        } else {
            String::new()
        },
        input: get("SoundInName"),
        output: get("SoundOutName"),
        log: None,
    }
}

/// Where WSJT-X keeps its INI and its data, per system (Qt's standard paths).
fn places(config: &Path, local_data: &Path, home: &Path) -> (Vec<PathBuf>, PathBuf) {
    (
        vec![
            config.join("WSJT-X.ini"),                   // Linux
            local_data.join("WSJT-X.ini"),               // Windows (%LOCALAPPDATA%)
            home.join("Library/Preferences/WSJT-X.ini"), // macOS
        ],
        local_data.join("WSJT-X").join("wsjtx_log.adi"),
    )
}

/// Looks for WSJT-X on this computer; `None` when it was never set up here.
pub fn find(config: &Path, local_data: &Path, home: &Path) -> Option<Found> {
    let (inis, log) = places(config, local_data, home);
    let text = inis.iter().find_map(|p| std::fs::read_to_string(p).ok());
    let log = log.is_file().then_some(log);
    if text.is_none() && log.is_none() {
        return None;
    }
    let models: Vec<(u32, String, String)> = openft_rig::models()
        .map(|l| l.into_iter().map(|m| (m.id, m.maker, m.name)).collect())
        .unwrap_or_default();
    let mut found = text.map(|t| parse_ini(&t, &models)).unwrap_or_default();
    found.log = log;
    Some(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    const INI: &str = r#"[Common]
Mode=FT8

[Configuration]
CATNetworkPort=
CATSerialPort=/dev/ttyUSB0
CATSerialRate=19200
MyCall=PY4KS
MyGrid=GH80AC
PTTMethod=@Variant(\0\0\0\x7f\0\0\0\x1eTransceiverFactory::PTTMethod\0\0\0\0\xfPTT_method_VOX\0)
Rig=Xiegu G90
SoundInName=alsa_input.pci-0000_00_1f.3.analog-stereo
SoundOutName=alsa_output.pci-0000_00_1f.3.analog-stereo

[MultiSettings]
Default\Configuration\MyCall=OTHER
"#;

    fn models() -> Vec<(u32, String, String)> {
        vec![
            (3088, "Xiegu".into(), "G90".into()),
            (3073, "Icom".into(), "IC-7300".into()),
        ]
    }

    #[test]
    fn reads_station_radio_and_audio_from_the_configuration_section() {
        let f = parse_ini(INI, &models());
        assert_eq!(f.callsign, "PY4KS");
        assert_eq!(f.grid, "GH80AC");
        assert_eq!(f.rig, "Xiegu G90");
        assert_eq!(f.rig_model, 3088);
        assert_eq!(f.port, "/dev/ttyUSB0");
        assert_eq!(f.baud, 19200);
        assert_eq!(f.ptt, "vox");
        assert_eq!(f.input, "alsa_input.pci-0000_00_1f.3.analog-stereo");
        assert_eq!(f.output, "alsa_output.pci-0000_00_1f.3.analog-stereo");
    }

    #[test]
    fn a_rigctld_on_the_network_becomes_model_2_with_its_address() {
        let ini = "[Configuration]\nRig=Hamlib NET rigctl\nCATNetworkPort=localhost:4532\nPTTMethod=@Variant(PTT_method_CAT)\n";
        let f = parse_ini(ini, &models());
        assert_eq!(
            (f.rig_model, f.port.as_str(), f.ptt.as_str()),
            (2, "localhost:4532", "cat")
        );
    }

    #[test]
    fn no_radio_or_an_unknown_one_is_model_0() {
        assert_eq!(
            parse_ini("[Configuration]\nRig=None\n", &models()).rig_model,
            0
        );
        assert_eq!(
            parse_ini("[Configuration]\nRig=Acme X1\n", &models()).rig_model,
            0
        );
        assert_eq!(
            parse_ini(
                "[Configuration]\nPTTMethod=@Variant(PTT_method_DTR)\n",
                &models()
            )
            .ptt,
            ""
        );
    }

    #[test]
    fn finds_the_ini_and_the_log_where_wsjtx_keeps_them() {
        let root = std::env::temp_dir().join(format!("openft-wsjtx-{}", std::process::id()));
        let (config, data) = (root.join("config"), root.join("data"));
        std::fs::create_dir_all(data.join("WSJT-X")).unwrap();
        std::fs::create_dir_all(&config).unwrap();
        assert!(find(&config, &data, &root).is_none());
        std::fs::write(config.join("WSJT-X.ini"), INI).unwrap();
        std::fs::write(data.join("WSJT-X/wsjtx_log.adi"), "<eoh>").unwrap();
        let f = find(&config, &data, &root).unwrap();
        assert_eq!(f.callsign, "PY4KS");
        assert_eq!(f.log, Some(data.join("WSJT-X/wsjtx_log.adi")));
        let _ = std::fs::remove_dir_all(&root);
    }
}
