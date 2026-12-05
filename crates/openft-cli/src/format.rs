//! Text output in the same layout WSJT-X uses for decodes.

use openft_core::Decode;

/// Formats a decode like a WSJT-X line, e.g. `000000  -7  0.6  955 ~  CQ IU8DMZ JN70`.
pub fn format_decode(slot: &str, d: &Decode) -> String {
    format!(
        "{slot} {:>3} {:>4.1} {:>4} ~  {}",
        d.snr_db.round() as i32,
        d.dt_s,
        d.freq_hz.round() as i32,
        d.message
    )
}

/// Slot label (`HHMMSS`) taken from a `YYMMDD_HHMMSS` file name, or `000000`.
pub fn slot_from_file_name(name: &str) -> String {
    let bytes = name.as_bytes();
    let is_stamp = bytes.len() >= 13
        && bytes[6] == b'_'
        && bytes[..6]
            .iter()
            .chain(&bytes[7..13])
            .all(u8::is_ascii_digit);
    if is_stamp {
        name[7..13].to_string()
    } else {
        "000000".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_matches_wsjtx() {
        let d = Decode {
            snr_db: -7.2,
            dt_s: 0.6,
            freq_hz: 955.4,
            message: "CQ IU8DMZ JN70".into(),
        };
        assert_eq!(
            format_decode("000000", &d),
            "000000  -7  0.6  955 ~  CQ IU8DMZ JN70"
        );
    }

    #[test]
    fn slot_from_wsjtx_file_name() {
        assert_eq!(slot_from_file_name("191111_110130.wav"), "110130");
        assert_eq!(slot_from_file_name("test_01.wav"), "000000");
        assert_eq!(slot_from_file_name("websdr_test1.wav"), "000000");
    }
}
