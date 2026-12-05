//! System clock check over SNTP (RFC 4330). FT8 decodes only when the clock
//! is within about ±1 s of the other stations.

use std::net::{ToSocketAddrs, UdpSocket};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Default NTP server.
pub const DEFAULT_SERVER: &str = "pool.ntp.org:123";

/// Largest offset still reported as good, in seconds.
pub const GOOD_LIMIT_S: f64 = 0.5;

/// Result of a clock check.
#[derive(Debug, Clone, PartialEq)]
pub enum ClockStatus {
    /// Offset small enough for FT8. Positive means the system clock is behind.
    Good { offset_s: f64 },
    /// Offset too large: decodes and transmissions will fail.
    Off { offset_s: f64 },
    /// The server could not be reached; the reason is human readable.
    Unknown(String),
}

/// Classifies a measured offset.
pub fn classify(offset_s: f64) -> ClockStatus {
    if offset_s.abs() <= GOOD_LIMIT_S {
        ClockStatus::Good { offset_s }
    } else {
        ClockStatus::Off { offset_s }
    }
}

/// Measures the system clock offset against `server` (`host:port`).
pub fn check(server: &str, timeout: Duration) -> ClockStatus {
    match measure(server, timeout) {
        Ok(offset_s) => classify(offset_s),
        Err(reason) => ClockStatus::Unknown(reason),
    }
}

/// Seconds between the NTP epoch (1900) and the Unix epoch (1970).
const NTP_UNIX_DELTA: f64 = 2_208_988_800.0;

fn now_ntp() -> f64 {
    let d = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    d.as_secs_f64() + NTP_UNIX_DELTA
}

fn read_timestamp(b: &[u8]) -> f64 {
    let secs = u32::from_be_bytes([b[0], b[1], b[2], b[3]]);
    let frac = u32::from_be_bytes([b[4], b[5], b[6], b[7]]);
    f64::from(secs) + f64::from(frac) / 4_294_967_296.0
}

fn measure(server: &str, timeout: Duration) -> Result<f64, String> {
    let addr = server
        .to_socket_addrs()
        .map_err(|e| format!("cannot resolve {server}: {e}"))?
        .next()
        .ok_or_else(|| format!("no address for {server}"))?;
    let socket = UdpSocket::bind(if addr.is_ipv4() {
        "0.0.0.0:0"
    } else {
        "[::]:0"
    })
    .map_err(|e| format!("cannot open UDP socket: {e}"))?;
    socket
        .set_read_timeout(Some(timeout))
        .map_err(|e| e.to_string())?;

    // LI = 0, version 4, mode 3 (client)
    let mut request = [0u8; 48];
    request[0] = 0b00_100_011;
    let t1 = now_ntp();
    socket
        .send_to(&request, addr)
        .map_err(|e| format!("cannot reach {server}: {e}"))?;
    let mut reply = [0u8; 48];
    let (n, _) = socket
        .recv_from(&mut reply)
        .map_err(|e| format!("no answer from {server}: {e}"))?;
    let t4 = now_ntp();
    if n < 48 || reply[0] & 0b111 != 4 {
        return Err(format!("unexpected answer from {server}"));
    }
    let t2 = read_timestamp(&reply[32..40]); // server receive
    let t3 = read_timestamp(&reply[40..48]); // server transmit
    if t3 == 0.0 {
        return Err(format!("{server} sent an empty timestamp"));
    }
    Ok(((t2 - t1) + (t3 - t4)) / 2.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_thresholds() {
        assert_eq!(classify(0.2), ClockStatus::Good { offset_s: 0.2 });
        assert_eq!(classify(-0.6), ClockStatus::Off { offset_s: -0.6 });
        assert_eq!(classify(0.5), ClockStatus::Good { offset_s: 0.5 });
    }

    #[test]
    fn unreachable_server_is_unknown() {
        // port 9 (discard) on localhost never answers NTP
        let status = check("127.0.0.1:9", Duration::from_millis(300));
        assert!(matches!(status, ClockStatus::Unknown(_)), "{status:?}");
    }

    #[test]
    fn bad_server_name_is_unknown() {
        let status = check("no-such-host.invalid:123", Duration::from_millis(300));
        assert!(matches!(status, ClockStatus::Unknown(_)), "{status:?}");
    }

    #[test]
    #[ignore = "needs internet"]
    fn real_ntp_offset_small() {
        match check(DEFAULT_SERVER, Duration::from_secs(3)) {
            ClockStatus::Good { offset_s } => assert!(offset_s.abs() < 0.5),
            other => panic!("{other:?}"),
        }
    }
}
