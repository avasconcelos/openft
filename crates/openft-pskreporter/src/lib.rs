//! Reports the stations openft hears to PSK Reporter (pskreporter.info).
//!
//! The protocol is IPFIX (RFC 5101) over UDP, as described at
//! <https://pskreporter.info/pskdev.html>. [`packet`] builds one datagram;
//! [`Reporter`] decides what goes in it and when, following the site's rules:
//! at most one datagram every five minutes, each station at most once every
//! five minutes, and the templates in the first three datagrams and hourly.

mod ipfix;
mod reporter;

pub use ipfix::{packet, Receiver, Spot};
pub use reporter::{sender, Reporter};

/// Where reports go.
pub const SERVER: &str = "report.pskreporter.info:4739";
/// A listener that only analyses packets, publishing nothing: for testing.
pub const TEST_SERVER: &str = "report.pskreporter.info:14739";
