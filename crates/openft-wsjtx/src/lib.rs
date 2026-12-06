//! The UDP protocol WSJT-X speaks to other programs (GridTracker, CQRLOG,
//! JTAlert, loggers), so they work with openft too.
//!
//! Every message is a Qt `QDataStream` (big-endian): a magic number, the
//! schema, the message type and the sender's id, then the fields of that type.
//! Strings are UTF-8 with a 32-bit length (`0xffffffff` = null). Only the
//! messages openft sends or acts on are modelled; any other type is read as
//! [`Message::Other`].
//!
//! Reference: `Network/NetworkMessage.hpp` in the WSJT-X sources (described
//! here, not copied).

use thiserror::Error;

pub const MAGIC: u32 = 0xadbc_cbda;
/// The schema openft writes (Qt 5.4 streams, what WSJT-X 2.x uses).
pub const SCHEMA: u32 = 2;
/// The newest schema openft understands.
pub const MAX_SCHEMA: u32 = 3;
/// QDate's Julian day number of 1970-01-01.
const JD_UNIX_EPOCH: i64 = 2_440_588;
const DAY_MS: i64 = 86_400_000;

#[derive(Debug, Error, PartialEq)]
pub enum Error {
    #[error("not a WSJT-X message")]
    NotWsjtx,
    #[error("message ends too early")]
    Short,
    #[error("text is not UTF-8")]
    Text,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Status {
    pub dial_hz: u64,
    pub mode: String,
    pub dx_call: String,
    pub report: String,
    pub tx_mode: String,
    pub tx_enabled: bool,
    pub transmitting: bool,
    pub decoding: bool,
    pub rx_df: u32,
    pub tx_df: u32,
    pub de_call: String,
    pub de_grid: String,
    pub dx_grid: String,
    pub tx_watchdog: bool,
    pub sub_mode: String,
    pub fast_mode: bool,
    pub special_op_mode: u8,
    pub freq_tolerance: u32,
    pub tr_period_s: u32,
    pub config_name: String,
    pub tx_message: String,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Decode {
    /// False when the decode is a replay of an older one.
    pub new: bool,
    /// Time of the slot, ms since UTC midnight.
    pub time_ms: u32,
    pub snr: i32,
    pub dt: f64,
    /// Audio frequency, Hz.
    pub df: u32,
    /// "~" is FT8, "+" is FT4.
    pub mode: String,
    pub message: String,
    pub low_confidence: bool,
    pub off_air: bool,
}

/// Another program asks to answer a decode, as if it was double-clicked.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Reply {
    pub time_ms: u32,
    pub snr: i32,
    pub dt: f64,
    pub df: u32,
    pub mode: String,
    pub message: String,
    pub low_confidence: bool,
    /// Keyboard modifiers held (Qt flags, shifted right 24 bits).
    pub modifiers: u8,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct QsoLogged {
    /// End of the contact, ms since the Unix epoch (UTC).
    pub off_ms: i64,
    pub dx_call: String,
    pub dx_grid: String,
    pub tx_hz: u64,
    pub mode: String,
    pub report_sent: String,
    pub report_rcvd: String,
    pub tx_power: String,
    pub comments: String,
    pub name: String,
    /// Start of the contact, ms since the Unix epoch (UTC).
    pub on_ms: i64,
    pub operator_call: String,
    pub my_call: String,
    pub my_grid: String,
    pub exchange_sent: String,
    pub exchange_rcvd: String,
    pub prop_mode: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Message {
    Heartbeat {
        max_schema: u32,
        version: String,
        revision: String,
    },
    Status(Status),
    Decode(Decode),
    Clear,
    Reply(Reply),
    QsoLogged(QsoLogged),
    Close,
    HaltTx {
        auto_only: bool,
    },
    LoggedAdif(String),
    /// A type openft does not use.
    Other(u32),
}

impl Message {
    fn kind(&self) -> u32 {
        match self {
            Message::Heartbeat { .. } => 0,
            Message::Status(_) => 1,
            Message::Decode(_) => 2,
            Message::Clear => 3,
            Message::Reply(_) => 4,
            Message::QsoLogged(_) => 5,
            Message::Close => 6,
            Message::HaltTx { .. } => 8,
            Message::LoggedAdif(_) => 12,
            Message::Other(k) => *k,
        }
    }
}

struct W(Vec<u8>);

impl W {
    fn u8(&mut self, v: u8) {
        self.0.push(v);
    }
    fn bool(&mut self, v: bool) {
        self.u8(v.into());
    }
    fn u32(&mut self, v: u32) {
        self.0.extend_from_slice(&v.to_be_bytes());
    }
    fn i32(&mut self, v: i32) {
        self.0.extend_from_slice(&v.to_be_bytes());
    }
    fn u64(&mut self, v: u64) {
        self.0.extend_from_slice(&v.to_be_bytes());
    }
    fn i64(&mut self, v: i64) {
        self.0.extend_from_slice(&v.to_be_bytes());
    }
    fn f64(&mut self, v: f64) {
        self.0.extend_from_slice(&v.to_be_bytes());
    }
    fn str(&mut self, s: &str) {
        self.u32(s.len() as u32);
        self.0.extend_from_slice(s.as_bytes());
    }
    /// QDateTime in UTC: Julian day, ms of the day, time spec 1 (UTC).
    fn datetime(&mut self, unix_ms: i64) {
        self.i64(JD_UNIX_EPOCH + unix_ms.div_euclid(DAY_MS));
        self.u32(unix_ms.rem_euclid(DAY_MS) as u32);
        self.u8(1);
    }
}

struct R<'a>(&'a [u8]);

impl R<'_> {
    fn take(&mut self, n: usize) -> Result<&[u8], Error> {
        if self.0.len() < n {
            return Err(Error::Short);
        }
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Ok(a)
    }
    fn u8(&mut self) -> Result<u8, Error> {
        Ok(self.take(1)?[0])
    }
    fn bool(&mut self) -> Result<bool, Error> {
        Ok(self.u8()? != 0)
    }
    fn u32(&mut self) -> Result<u32, Error> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn i32(&mut self) -> Result<i32, Error> {
        Ok(i32::from_be_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn u64(&mut self) -> Result<u64, Error> {
        Ok(u64::from_be_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn i64(&mut self) -> Result<i64, Error> {
        Ok(i64::from_be_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn f64(&mut self) -> Result<f64, Error> {
        Ok(f64::from_be_bytes(self.take(8)?.try_into().unwrap()))
    }
    /// A null string reads as empty.
    fn str(&mut self) -> Result<String, Error> {
        let n = self.u32()?;
        if n == u32::MAX {
            return Ok(String::new());
        }
        String::from_utf8(self.take(n as usize)?.to_vec()).map_err(|_| Error::Text)
    }
    fn datetime(&mut self) -> Result<i64, Error> {
        let day = self.i64()?;
        let ms = self.u32()?;
        let spec = self.u8()?;
        if spec == 2 {
            self.i32()?; // offset from UTC, s
        }
        Ok((day - JD_UNIX_EPOCH) * DAY_MS + i64::from(ms))
    }
}

/// The datagram for `msg`, sent by the program called `id`.
pub fn encode(id: &str, msg: &Message) -> Vec<u8> {
    let mut w = W(Vec::with_capacity(128));
    w.u32(MAGIC);
    w.u32(SCHEMA);
    w.u32(msg.kind());
    w.str(id);
    match msg {
        Message::Heartbeat {
            max_schema,
            version,
            revision,
        } => {
            w.u32(*max_schema);
            w.str(version);
            w.str(revision);
        }
        Message::Status(s) => {
            w.u64(s.dial_hz);
            w.str(&s.mode);
            w.str(&s.dx_call);
            w.str(&s.report);
            w.str(&s.tx_mode);
            w.bool(s.tx_enabled);
            w.bool(s.transmitting);
            w.bool(s.decoding);
            w.u32(s.rx_df);
            w.u32(s.tx_df);
            w.str(&s.de_call);
            w.str(&s.de_grid);
            w.str(&s.dx_grid);
            w.bool(s.tx_watchdog);
            w.str(&s.sub_mode);
            w.bool(s.fast_mode);
            w.u8(s.special_op_mode);
            w.u32(s.freq_tolerance);
            w.u32(s.tr_period_s);
            w.str(&s.config_name);
            w.str(&s.tx_message);
        }
        Message::Decode(d) => {
            w.bool(d.new);
            w.u32(d.time_ms);
            w.i32(d.snr);
            w.f64(d.dt);
            w.u32(d.df);
            w.str(&d.mode);
            w.str(&d.message);
            w.bool(d.low_confidence);
            w.bool(d.off_air);
        }
        Message::Reply(r) => {
            w.u32(r.time_ms);
            w.i32(r.snr);
            w.f64(r.dt);
            w.u32(r.df);
            w.str(&r.mode);
            w.str(&r.message);
            w.bool(r.low_confidence);
            w.u8(r.modifiers);
        }
        Message::QsoLogged(q) => {
            w.datetime(q.off_ms);
            w.str(&q.dx_call);
            w.str(&q.dx_grid);
            w.u64(q.tx_hz);
            w.str(&q.mode);
            w.str(&q.report_sent);
            w.str(&q.report_rcvd);
            w.str(&q.tx_power);
            w.str(&q.comments);
            w.str(&q.name);
            w.datetime(q.on_ms);
            w.str(&q.operator_call);
            w.str(&q.my_call);
            w.str(&q.my_grid);
            w.str(&q.exchange_sent);
            w.str(&q.exchange_rcvd);
            w.str(&q.prop_mode);
        }
        Message::HaltTx { auto_only } => w.bool(*auto_only),
        Message::LoggedAdif(adif) => w.str(adif),
        Message::Clear | Message::Close | Message::Other(_) => {}
    }
    w.0
}

/// Reads a datagram: the sender's id and its message. Fields a newer
/// schema adds at the end are ignored.
pub fn decode(bytes: &[u8]) -> Result<(String, Message), Error> {
    let mut r = R(bytes);
    if r.u32().map_err(|_| Error::NotWsjtx)? != MAGIC {
        return Err(Error::NotWsjtx);
    }
    let _schema = r.u32()?;
    let kind = r.u32()?;
    let id = r.str()?;
    let msg = match kind {
        0 => Message::Heartbeat {
            max_schema: r.u32()?,
            version: r.str()?,
            revision: r.str()?,
        },
        1 => Message::Status(Status {
            dial_hz: r.u64()?,
            mode: r.str()?,
            dx_call: r.str()?,
            report: r.str()?,
            tx_mode: r.str()?,
            tx_enabled: r.bool()?,
            transmitting: r.bool()?,
            decoding: r.bool()?,
            rx_df: r.u32()?,
            tx_df: r.u32()?,
            de_call: r.str()?,
            de_grid: r.str()?,
            dx_grid: r.str()?,
            tx_watchdog: r.bool()?,
            sub_mode: r.str()?,
            fast_mode: r.bool()?,
            special_op_mode: r.u8()?,
            freq_tolerance: r.u32()?,
            tr_period_s: r.u32()?,
            config_name: r.str()?,
            tx_message: r.str()?,
        }),
        2 => Message::Decode(Decode {
            new: r.bool()?,
            time_ms: r.u32()?,
            snr: r.i32()?,
            dt: r.f64()?,
            df: r.u32()?,
            mode: r.str()?,
            message: r.str()?,
            low_confidence: r.bool()?,
            off_air: r.bool()?,
        }),
        3 => Message::Clear,
        4 => Message::Reply(Reply {
            time_ms: r.u32()?,
            snr: r.i32()?,
            dt: r.f64()?,
            df: r.u32()?,
            mode: r.str()?,
            message: r.str()?,
            low_confidence: r.bool()?,
            modifiers: r.u8().unwrap_or(0), // older senders leave it out
        }),
        5 => Message::QsoLogged(QsoLogged {
            off_ms: r.datetime()?,
            dx_call: r.str()?,
            dx_grid: r.str()?,
            tx_hz: r.u64()?,
            mode: r.str()?,
            report_sent: r.str()?,
            report_rcvd: r.str()?,
            tx_power: r.str()?,
            comments: r.str()?,
            name: r.str()?,
            on_ms: r.datetime()?,
            operator_call: r.str()?,
            my_call: r.str()?,
            my_grid: r.str()?,
            exchange_sent: r.str()?,
            exchange_rcvd: r.str()?,
            prop_mode: r.str()?,
        }),
        6 => Message::Close,
        8 => Message::HaltTx {
            auto_only: r.bool()?,
        },
        12 => Message::LoggedAdif(r.str()?),
        k => Message::Other(k),
    };
    Ok((id, msg))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A heartbeat written out by hand from the protocol description.
    #[test]
    fn heartbeat_matches_the_wire_format() {
        let got = encode(
            "openft",
            &Message::Heartbeat {
                max_schema: 3,
                version: "0.1.0".into(),
                revision: "".into(),
            },
        );
        let mut want = vec![0xad, 0xbc, 0xcb, 0xda, 0, 0, 0, 2, 0, 0, 0, 0];
        want.extend_from_slice(&[0, 0, 0, 6]);
        want.extend_from_slice(b"openft");
        want.extend_from_slice(&[0, 0, 0, 3, 0, 0, 0, 5]);
        want.extend_from_slice(b"0.1.0");
        want.extend_from_slice(&[0, 0, 0, 0]);
        assert_eq!(got, want);
    }

    #[test]
    fn reads_a_reply_from_another_program() {
        // GridTracker asking to answer "CQ K1ABC FN42" heard at 14:32:15, -12 dB, 1500 Hz
        let mut b = vec![0xad, 0xbc, 0xcb, 0xda, 0, 0, 0, 2, 0, 0, 0, 4];
        b.extend_from_slice(&[0, 0, 0, 11]);
        b.extend_from_slice(b"GridTracker");
        b.extend_from_slice(&52_335_000u32.to_be_bytes());
        b.extend_from_slice(&(-12i32).to_be_bytes());
        b.extend_from_slice(&0.2f64.to_be_bytes());
        b.extend_from_slice(&1500u32.to_be_bytes());
        b.extend_from_slice(&[0, 0, 0, 1, b'~']);
        b.extend_from_slice(&[0, 0, 0, 13]);
        b.extend_from_slice(b"CQ K1ABC FN42");
        b.extend_from_slice(&[0, 0]);
        let (id, msg) = decode(&b).unwrap();
        assert_eq!(id, "GridTracker");
        assert_eq!(
            msg,
            Message::Reply(Reply {
                time_ms: 52_335_000,
                snr: -12,
                dt: 0.2,
                df: 1500,
                mode: "~".into(),
                message: "CQ K1ABC FN42".into(),
                low_confidence: false,
                modifiers: 0,
            })
        );
    }

    #[test]
    fn every_message_reads_back_as_written() {
        let all = [
            Message::Heartbeat {
                max_schema: 3,
                version: "0.1.0".into(),
                revision: "abc".into(),
            },
            Message::Status(Status {
                dial_hz: 14_074_000,
                mode: "FT8".into(),
                dx_call: "K1ABC".into(),
                report: "-12".into(),
                tx_mode: "FT8".into(),
                tx_enabled: true,
                transmitting: true,
                decoding: false,
                rx_df: 1500,
                tx_df: 1520,
                de_call: "PY4KS".into(),
                de_grid: "GH80".into(),
                dx_grid: "FN42".into(),
                tx_watchdog: false,
                sub_mode: "".into(),
                fast_mode: false,
                special_op_mode: 0,
                freq_tolerance: u32::MAX,
                tr_period_s: 15,
                config_name: "G90".into(),
                tx_message: "K1ABC PY4KS GH80".into(),
            }),
            Message::Decode(Decode {
                new: true,
                time_ms: 52_335_000,
                snr: -7,
                dt: -0.3,
                df: 812,
                mode: "~".into(),
                message: "PY4KS JA1XYZ PM95".into(),
                low_confidence: false,
                off_air: false,
            }),
            Message::Clear,
            Message::QsoLogged(QsoLogged {
                off_ms: 1_765_000_123_000,
                dx_call: "K1ABC".into(),
                dx_grid: "FN42".into(),
                tx_hz: 14_075_520,
                mode: "FT8".into(),
                report_sent: "-12".into(),
                report_rcvd: "-08".into(),
                on_ms: 1_765_000_020_000,
                my_call: "PY4KS".into(),
                my_grid: "GH80".into(),
                ..Default::default()
            }),
            Message::Close,
            Message::HaltTx { auto_only: false },
            Message::LoggedAdif("<call:5>K1ABC <eor>".into()),
        ];
        for m in all {
            let (id, back) = decode(&encode("openft", &m)).unwrap();
            assert_eq!((id.as_str(), &back), ("openft", &m));
        }
    }

    #[test]
    fn dates_before_and_after_midnight() {
        let mut w = W(Vec::new());
        w.datetime(0);
        assert_eq!(
            &w.0[..8],
            &2_440_588i64.to_be_bytes(),
            "1970-01-01 is JD 2440588"
        );
        let mut r = R(&w.0);
        assert_eq!(r.datetime().unwrap(), 0);
        let mut w = W(Vec::new());
        w.datetime(DAY_MS - 1);
        assert_eq!(R(&w.0).datetime().unwrap(), DAY_MS - 1);
    }

    #[test]
    fn null_strings_read_as_empty() {
        let mut b = vec![0xad, 0xbc, 0xcb, 0xda, 0, 0, 0, 2, 0, 0, 0, 6];
        b.extend_from_slice(&[0xff, 0xff, 0xff, 0xff]);
        assert_eq!(decode(&b).unwrap(), (String::new(), Message::Close));
    }

    #[test]
    fn junk_and_short_datagrams_are_errors() {
        assert_eq!(decode(b"hello world, not wsjtx"), Err(Error::NotWsjtx));
        assert_eq!(decode(&[0xad, 0xbc]), Err(Error::NotWsjtx));
        let full = encode("x", &Message::HaltTx { auto_only: true });
        assert_eq!(decode(&full[..full.len() - 1]), Err(Error::Short));
    }

    #[test]
    fn unknown_types_are_named_not_rejected() {
        let b = encode("JTAlert", &Message::Other(13));
        assert_eq!(decode(&b).unwrap().1, Message::Other(13));
    }
}
