//! IPFIX datagram layout for PSK Reporter.

/// PSK Reporter's IPFIX enterprise number.
const ENTERPRISE: u32 = 30351;
const RECEIVER_TEMPLATE: u16 = 0x9A92;
const SENDER_TEMPLATE: u16 = 0x9A93;
/// Variable-length field.
const VAR: u16 = 0xFFFF;

/// The station that heard the spots (us).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Receiver {
    pub callsign: String,
    pub locator: String,
    /// Program name and version, e.g. "openft 0.1.0".
    pub software: String,
}

/// One heard station.
#[derive(Debug, Clone, PartialEq)]
pub struct Spot {
    pub callsign: String,
    /// Real RF frequency: dial plus audio offset.
    pub freq_hz: u32,
    pub snr: i8,
    /// ADIF mode, "FT8" or "FT4".
    pub mode: String,
    /// Grid sent in the message, empty when unknown.
    pub locator: String,
    /// Unix seconds of the slot the station was heard in.
    pub time_s: u32,
}

fn field(out: &mut Vec<u8>, id: u16, len: u16) {
    out.extend_from_slice(&(0x8000 | id).to_be_bytes());
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(&ENTERPRISE.to_be_bytes());
}

/// Wraps `body` in a set with id `id`, null-padded to a multiple of 4.
fn set(out: &mut Vec<u8>, id: u16, body: &[u8]) {
    let pad = (4 - body.len() % 4) % 4;
    out.extend_from_slice(&id.to_be_bytes());
    out.extend_from_slice(&((4 + body.len() + pad) as u16).to_be_bytes());
    out.extend_from_slice(body);
    out.extend(std::iter::repeat_n(0, pad));
}

/// A string as PSK Reporter wants it: one length byte, then at most 254 bytes.
fn text(out: &mut Vec<u8>, s: &str) {
    let mut b = &s.as_bytes()[..s.len().min(254)];
    while std::str::from_utf8(b).is_err() {
        b = &b[..b.len() - 1];
    }
    out.push(b.len() as u8);
    out.extend_from_slice(b);
}

fn templates(out: &mut Vec<u8>) {
    // receiver: an options template (set 3), scoped by its first field
    let mut r = Vec::new();
    r.extend_from_slice(&RECEIVER_TEMPLATE.to_be_bytes());
    r.extend_from_slice(&3u16.to_be_bytes()); // fields
    r.extend_from_slice(&1u16.to_be_bytes()); // scope fields
    field(&mut r, 2, VAR); // receiverCallsign
    field(&mut r, 4, VAR); // receiverLocator
    field(&mut r, 8, VAR); // decodingSoftware
    set(out, 3, &r);
    // sender: a template (set 2)
    let mut s = Vec::new();
    s.extend_from_slice(&SENDER_TEMPLATE.to_be_bytes());
    s.extend_from_slice(&7u16.to_be_bytes());
    field(&mut s, 1, VAR); // senderCallsign
    field(&mut s, 5, 4); // frequency
    field(&mut s, 6, 1); // sNR
    field(&mut s, 10, VAR); // mode
    field(&mut s, 3, VAR); // senderLocator
    field(&mut s, 11, 1); // informationSource
    s.extend_from_slice(&150u16.to_be_bytes()); // flowStartSeconds (IANA)
    s.extend_from_slice(&4u16.to_be_bytes());
    set(out, 2, &s);
}

/// Bytes of one spot, in the sender template's order.
pub(crate) fn record(s: &Spot) -> Vec<u8> {
    let mut r = Vec::new();
    text(&mut r, &s.callsign);
    r.extend_from_slice(&s.freq_hz.to_be_bytes());
    r.push(s.snr as u8);
    text(&mut r, &s.mode);
    text(&mut r, &s.locator);
    r.push(1); // informationSource: decoded automatically
    r.extend_from_slice(&s.time_s.to_be_bytes());
    r
}

/// One datagram. `seq` counts the spots sent before this one; `domain` is a
/// random id kept for the whole run; `with_templates` adds the descriptions.
pub fn packet(
    seq: u32,
    domain: u32,
    now_s: u32,
    rx: &Receiver,
    spots: &[Spot],
    with_templates: bool,
) -> Vec<u8> {
    let mut out = vec![0; 16];
    if with_templates {
        templates(&mut out);
    }
    let mut r = Vec::new();
    text(&mut r, &rx.callsign);
    text(&mut r, &rx.locator);
    text(&mut r, &rx.software);
    set(&mut out, RECEIVER_TEMPLATE, &r);
    if !spots.is_empty() {
        let body: Vec<u8> = spots.iter().flat_map(record).collect();
        set(&mut out, SENDER_TEMPLATE, &body);
    }
    let len = out.len() as u16;
    out[0..2].copy_from_slice(&10u16.to_be_bytes());
    out[2..4].copy_from_slice(&len.to_be_bytes());
    out[4..8].copy_from_slice(&now_s.to_be_bytes());
    out[8..12].copy_from_slice(&seq.to_be_bytes());
    out[12..16].copy_from_slice(&domain.to_be_bytes());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rx() -> Receiver {
        Receiver {
            callsign: "PY4KS".into(),
            locator: "GH80AC".into(),
            software: "openft 0.1.0".into(),
        }
    }
    fn spot() -> Spot {
        Spot {
            callsign: "N1DQ".into(),
            freq_hz: 14_075_123,
            snr: -12,
            mode: "FT8".into(),
            locator: "FN42".into(),
            time_s: 1_200_960_084,
        }
    }
    fn u16_at(b: &[u8], i: usize) -> u16 {
        u16::from_be_bytes([b[i], b[i + 1]])
    }

    #[test]
    fn header_holds_version_length_time_sequence_and_domain() {
        let p = packet(7, 0xDEADBEEF, 1_200_960_114, &rx(), &[spot()], false);
        assert_eq!(&p[0..2], &[0x00, 0x0A]);
        assert_eq!(u16_at(&p, 2) as usize, p.len());
        assert_eq!(&p[4..8], &[0x47, 0x95, 0x32, 0x72]); // the page's example time
        assert_eq!(&p[8..12], &[0, 0, 0, 7]);
        assert_eq!(&p[12..16], &[0xDE, 0xAD, 0xBE, 0xEF]);
    }

    #[test]
    fn strings_are_length_prefixed_and_sets_padded_to_four() {
        let p = packet(0, 1, 0, &rx(), &[], false);
        // receiver set right after the header
        assert_eq!(u16_at(&p, 16), RECEIVER_TEMPLATE);
        let len = u16_at(&p, 18) as usize;
        assert_eq!(len % 4, 0);
        assert_eq!(&p[20..26], b"\x05PY4KS");
        assert_eq!(&p[26..33], b"\x06GH80AC");
        assert_eq!(&p[33..46], b"\x0Copenft 0.1.0");
        assert!(p[46..16 + len].iter().all(|&b| b == 0));
        assert_eq!(p.len(), 16 + len);
    }

    #[test]
    fn a_spot_record_follows_the_sender_template() {
        let r = record(&spot());
        let mut want = b"\x04N1DQ".to_vec();
        want.extend_from_slice(&14_075_123u32.to_be_bytes());
        want.push(0xF4); // -12
        want.extend_from_slice(b"\x03FT8\x04FN42\x01");
        want.extend_from_slice(&1_200_960_084u32.to_be_bytes());
        assert_eq!(r, want);
    }

    #[test]
    fn templates_come_first_and_describe_both_records() {
        let p = packet(0, 1, 0, &rx(), &[spot()], true);
        assert_eq!(u16_at(&p, 16), 3); // options template set
        let r_len = u16_at(&p, 18) as usize;
        assert_eq!(&p[20..26], &[0x9A, 0x92, 0, 3, 0, 1]);
        assert_eq!(
            &p[26..34],
            &[0x80, 0x02, 0xFF, 0xFF, 0x00, 0x00, 0x76, 0x8F]
        );
        let s = 16 + r_len;
        assert_eq!(u16_at(&p, s), 2); // template set
        assert_eq!(&p[s + 4..s + 8], &[0x9A, 0x93, 0, 7]);
        let s_len = u16_at(&p, s + 2) as usize;
        assert_eq!(&p[s + s_len - 4..s + s_len], &[0x00, 0x96, 0x00, 0x04]); // flowStartSeconds
                                                                             // then the receiver and sender data
        assert_eq!(u16_at(&p, s + s_len), RECEIVER_TEMPLATE);
    }

    #[test]
    fn long_strings_are_cut_at_254_bytes_on_a_character_boundary() {
        let mut out = Vec::new();
        text(&mut out, &"é".repeat(200)); // 400 bytes
        assert_eq!(out[0], 254);
        assert!(std::str::from_utf8(&out[1..]).is_ok());
        assert_eq!(out.len(), 255);
    }
}
