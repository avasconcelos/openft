//! Contact log, kept as an ADIF file: the format every logger imports.

use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// One finished contact.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Contact {
    pub call: String,
    pub grid: Option<String>,
    /// Band name, e.g. "20m".
    pub band: String,
    /// Radio frequency (dial + audio), Hz.
    pub freq_hz: f64,
    /// ADIF MODE: "MFSK" for an FT4 contact, see [`Contact::effective_mode`].
    pub mode: String,
    /// ADIF SUBMODE: "FT4" for an FT4 contact.
    #[serde(default)]
    pub submode: Option<String>,
    pub rst_sent: String,
    pub rst_rcvd: String,
    /// Start and end, ms since the Unix epoch (UTC).
    pub start_ms: i64,
    pub end_ms: i64,
    pub my_call: String,
    pub my_grid: String,
    /// Country of `call` (cty.dat name), filled in when logged.
    #[serde(default)]
    pub country: Option<String>,
    /// Its flag code (flag-icons).
    #[serde(default)]
    pub flag: Option<String>,
    /// Fields openft does not use (comments, QSL...), kept as they came.
    #[serde(default)]
    pub extra: Vec<(String, String)>,
}

impl Contact {
    /// The mode people know the contact by (FT4, not MFSK). Every comparison
    /// uses it, so a log written before the ADIF pair still matches.
    pub fn effective_mode(&self) -> String {
        openft_core::effective_mode(&self.mode, self.submode.as_deref())
    }

    /// Mode and submode as the ADIF table wants them (FT4 -> MFSK + FT4).
    pub fn normalized(mut self) -> Self {
        let m = openft_core::normalize_adif_mode(&self.mode, self.submode.as_deref());
        self.mode = m.mode;
        self.submode = m.submode;
        self
    }
}

/// ADIF fields openft reads into [`Contact`]; the rest go to `extra`.
const KNOWN: [&str; 15] = [
    "CALL",
    "GRIDSQUARE",
    "MODE",
    "SUBMODE",
    "RST_SENT",
    "RST_RCVD",
    "QSO_DATE",
    "TIME_ON",
    "QSO_DATE_OFF",
    "TIME_OFF",
    "BAND",
    "FREQ",
    "STATION_CALLSIGN",
    "MY_GRIDSQUARE",
    "COUNTRY",
];

/// The ADIF header, with the version of the mode table openft writes by.
pub fn header() -> String {
    let v = openft_core::adif_version();
    format!(
        "openft contact log\n<ADIF_VER:{}>{v}\n<PROGRAMID:6>openft\n<EOH>\n",
        v.len()
    )
}

/// The ADIF_VER a log file says it was written with.
fn file_version(text: &str) -> Option<String> {
    let head = &text[..text.to_ascii_uppercase().find("<EOH>")?];
    let at = head.to_ascii_uppercase().find("<ADIF_VER:")?;
    let rest = &head[at + 10..];
    let close = rest.find('>')?;
    let len: usize = rest[..close].parse().ok()?;
    Some(rest[close + 1..].chars().take(len).collect())
}

/// Days since 1970-01-01 to (year, month, day). Howard Hinnant's algorithm.
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = i64::from(m);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// ("YYYYMMDD", "HHMMSS") in UTC.
pub(crate) fn date_time(ms: i64) -> (String, String) {
    let s = ms.div_euclid(1000);
    let (y, m, d) = civil(s.div_euclid(86_400));
    let t = s.rem_euclid(86_400);
    (
        format!("{y:04}{m:02}{d:02}"),
        format!("{:02}{:02}{:02}", t / 3600, t % 3600 / 60, t % 60),
    )
}

fn to_ms(date: &str, time: &str) -> Option<i64> {
    let n = |s: &str, a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
    let days = days_from_civil(n(date, 0, 4)?, n(date, 4, 6)? as u32, n(date, 6, 8)? as u32);
    let secs = n(time, 0, 2)? * 3600 + n(time, 2, 4)? * 60 + n(time, 4, 6).unwrap_or(0);
    Some((days * 86_400 + secs) * 1000)
}

fn field(out: &mut String, name: &str, value: &str) {
    if !value.is_empty() {
        out.push_str(&format!("<{name}:{}>{value} ", value.chars().count()));
    }
}

/// One ADIF record, ending with `<EOR>` and a newline.
pub fn to_adif(c: &Contact) -> String {
    let (qso_date, time_on) = date_time(c.start_ms);
    let (date_off, time_off) = date_time(c.end_ms);
    let mut r = String::new();
    field(&mut r, "CALL", &c.call);
    field(&mut r, "GRIDSQUARE", c.grid.as_deref().unwrap_or(""));
    let m = openft_core::normalize_adif_mode(&c.mode, c.submode.as_deref());
    field(&mut r, "MODE", &m.mode);
    field(&mut r, "SUBMODE", m.submode.as_deref().unwrap_or(""));
    field(&mut r, "RST_SENT", &c.rst_sent);
    field(&mut r, "RST_RCVD", &c.rst_rcvd);
    field(&mut r, "QSO_DATE", &qso_date);
    field(&mut r, "TIME_ON", &time_on);
    field(&mut r, "QSO_DATE_OFF", &date_off);
    field(&mut r, "TIME_OFF", &time_off);
    field(&mut r, "BAND", &c.band);
    field(&mut r, "FREQ", &format!("{:.6}", c.freq_hz / 1e6));
    field(&mut r, "STATION_CALLSIGN", &c.my_call);
    field(&mut r, "MY_GRIDSQUARE", &c.my_grid);
    field(&mut r, "COUNTRY", c.country.as_deref().unwrap_or(""));
    for (k, v) in &c.extra {
        field(&mut r, k, v);
    }
    r.push_str("<EOR>\n");
    r
}

/// Fields of each record in an ADIF text, names in upper case.
fn records(text: &str) -> Vec<Vec<(String, String)>> {
    let body = match text.to_ascii_uppercase().find("<EOH>") {
        Some(i) => &text[i + 5..],
        None if text.starts_with('<') => text,
        None => return Vec::new(),
    };
    let (mut out, mut cur, mut rest) = (Vec::new(), Vec::new(), body);
    while let Some(open) = rest.find('<') {
        let Some(close) = rest[open..].find('>') else {
            break;
        };
        let tag = &rest[open + 1..open + close];
        rest = &rest[open + close + 1..];
        let mut parts = tag.split(':');
        let name = parts.next().unwrap_or("").to_ascii_uppercase();
        if name == "EOR" {
            out.push(std::mem::take(&mut cur));
            continue;
        }
        let len: usize = parts.next().and_then(|l| l.parse().ok()).unwrap_or(0);
        let value: String = rest.chars().take(len).collect();
        rest = &rest[value.len()..];
        cur.push((name, value));
    }
    out
}

/// Why a record could not be read.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Problem {
    NoCall,
    NoDate,
}

/// Contacts in an ADIF text. Records without a call or a date are skipped.
pub fn parse(text: &str) -> Vec<Contact> {
    parse_checked(text).0
}

/// Contacts in an ADIF text, and what was wrong with the records skipped.
pub fn parse_checked(text: &str) -> (Vec<Contact>, Vec<Problem>) {
    let mut problems = Vec::new();
    let contacts = records(text)
        .into_iter()
        .filter_map(|r| {
            let get = |n: &str| r.iter().find(|(k, _)| k == n).map(|(_, v)| v.clone());
            let Some(call) = get("CALL").filter(|c| !c.trim().is_empty()) else {
                problems.push(Problem::NoCall);
                return None;
            };
            let call = call.trim().to_uppercase();
            let Some(start_ms) =
                get("QSO_DATE").and_then(|d| to_ms(&d, &get("TIME_ON").unwrap_or_default()))
            else {
                problems.push(Problem::NoDate);
                return None;
            };
            let end_ms = get("QSO_DATE_OFF")
                .zip(get("TIME_OFF"))
                .and_then(|(d, t)| to_ms(&d, &t))
                .unwrap_or(start_ms);
            let country = openft_core::country_of(&call);
            Some(Contact {
                grid: get("GRIDSQUARE"),
                band: get("BAND").unwrap_or_default().to_lowercase(),
                freq_hz: get("FREQ")
                    .and_then(|f| f.parse::<f64>().ok())
                    .map_or(0.0, |f| f * 1e6),
                mode: get("MODE").unwrap_or_default(),
                submode: get("SUBMODE"),
                rst_sent: get("RST_SENT").unwrap_or_default(),
                rst_rcvd: get("RST_RCVD").unwrap_or_default(),
                start_ms,
                end_ms,
                my_call: get("STATION_CALLSIGN").unwrap_or_default(),
                my_grid: get("MY_GRIDSQUARE").unwrap_or_default(),
                country: get("COUNTRY").or_else(|| country.map(|c| c.name.clone())),
                flag: country.and_then(|c| c.flag.clone()),
                extra: r
                    .iter()
                    .filter(|(k, _)| !KNOWN.contains(&k.as_str()))
                    .cloned()
                    .collect(),
                call,
            })
        })
        .map(Contact::normalized)
        .collect();
    (contacts, problems)
}

/// Adds `c` to the log at `path`, creating it with a header if needed.
pub fn append(path: &Path, c: &Contact) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let new = !path.exists();
    let mut f = OpenOptions::new().create(true).append(true).open(path)?;
    if new {
        f.write_all(header().as_bytes())?;
    }
    f.write_all(to_adif(c).as_bytes())
}

/// Fills in country and flag from the call (after an edit).
pub fn with_country(mut c: Contact) -> Contact {
    c.call = c.call.trim().to_uppercase();
    let country = openft_core::country_of(&c.call);
    c.country = country.map(|x| x.name.clone());
    c.flag = country.and_then(|x| x.flag.clone());
    c.normalized()
}

/// Replaces the log at `path` with `contacts`. The old log is kept as
/// `log.adi.bak`, and the new one is written aside first so a crash
/// never leaves half a log.
pub fn write_all(path: &Path, contacts: &[Contact]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut text = header();
    for c in contacts {
        text.push_str(&to_adif(c));
    }
    let tmp = path.with_extension("adi.tmp");
    std::fs::write(&tmp, text)?;
    if path.exists() {
        std::fs::copy(path, path.with_extension("adi.bak"))?;
    }
    std::fs::rename(tmp, path)
}

/// Takes `remove` out of the log and puts `add` in, rewriting the file once.
/// Only the changed contacts travel, so a 30k-contact log stays quick to
/// edit. Returns the added contacts with their country filled in.
pub fn change(path: &Path, remove: &[Contact], add: Vec<Contact>) -> std::io::Result<Vec<Contact>> {
    let mut log = read(path)?;
    let mut gone: HashMap<_, usize> = HashMap::new();
    for c in remove {
        *gone.entry(key(c)).or_default() += 1;
    }
    if !gone.is_empty() {
        log.retain(|c| match gone.get_mut(&key(c)) {
            Some(n) if *n > 0 => {
                *n -= 1;
                false
            }
            _ => true,
        });
    }
    let add: Vec<Contact> = add.into_iter().map(with_country).collect();
    log.extend(add.iter().cloned());
    log.sort_by_key(|c| c.start_ms);
    write_all(path, &log)?;
    Ok(add)
}

/// Same contact: same call, band and mode, started in the same minute.
fn key(c: &Contact) -> (String, String, String, i64) {
    (
        c.call.clone(),
        c.band.clone(),
        c.effective_mode(),
        c.start_ms.div_euclid(60_000),
    )
}

/// What an import did.
#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    /// Contacts added to the log.
    pub added: Vec<Contact>,
    /// Contacts already in the log.
    pub duplicates: usize,
    /// Records repeating an earlier one of the same file.
    pub repeated: usize,
    /// Records without a callsign.
    pub no_call: usize,
    /// Records without a valid date.
    pub no_date: usize,
}

/// Adds the contacts of `adif` that are not in the log yet.
pub fn import(path: &Path, adif: &str) -> std::io::Result<ImportReport> {
    let mut log = read(path)?;
    let logged: std::collections::HashSet<_> = log.iter().map(key).collect();
    let mut seen = std::collections::HashSet::new();
    let (contacts, problems) = parse_checked(adif);
    let mut report = ImportReport {
        no_call: problems.iter().filter(|p| **p == Problem::NoCall).count(),
        no_date: problems.iter().filter(|p| **p == Problem::NoDate).count(),
        ..ImportReport::default()
    };
    for c in contacts {
        let k = key(&c);
        if logged.contains(&k) {
            report.duplicates += 1;
        } else if !seen.insert(k) {
            report.repeated += 1;
        } else {
            report.added.push(c);
        }
    }
    if !report.added.is_empty() {
        log.extend(report.added.iter().cloned());
        log.sort_by_key(|c| c.start_ms);
        write_all(path, &log)?;
    }
    Ok(report)
}

/// Writes `contacts` as a new ADIF file at `path` (an export).
pub fn export(path: &Path, contacts: &[Contact]) -> std::io::Result<()> {
    let mut text = header();
    for c in contacts {
        text.push_str(&to_adif(c));
    }
    std::fs::write(path, text)
}

/// Empties the log at `path`, first copying it to a dated file beside it
/// (`log-YYYYMMDD-HHMMSS.adi`) that later changes never overwrite.
/// Returns that copy's path, or None when there was no log.
pub fn clear(path: &Path, now_ms: i64) -> std::io::Result<Option<std::path::PathBuf>> {
    if !path.exists() {
        return Ok(None);
    }
    let (d, t) = date_time(now_ms);
    let copy = path.with_file_name(format!("log-{d}-{t}.adi"));
    std::fs::copy(path, &copy)?;
    write_all(path, &[])?;
    Ok(Some(copy))
}

/// Every contact in the log at `path` (none if there is no log yet).
/// Rewrites the log when it was written with another ADIF table (or before
/// openft wrote MODE/SUBMODE pairs), so the file itself follows the table.
/// Returns whether it rewrote. The old log stays as `log.adi.bak`.
pub fn upgrade(path: &Path) -> std::io::Result<bool> {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    if file_version(&text).as_deref() == Some(openft_core::adif_version()) {
        return Ok(false);
    }
    let (contacts, problems) = parse_checked(&text);
    // a record openft cannot read would be dropped by the rewrite: keep the file
    if !problems.is_empty() {
        return Ok(false);
    }
    write_all(path, &contacts)?;
    Ok(true)
}

pub fn read(path: &Path) -> std::io::Result<Vec<Contact>> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(parse(&text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn contact() -> Contact {
        Contact {
            call: "K1ABC".into(),
            grid: Some("FN42".into()),
            band: "20m".into(),
            freq_hz: 14_075_512.0,
            mode: "FT8".into(),
            submode: None,
            rst_sent: "-07".into(),
            rst_rcvd: "+02".into(),
            start_ms: 1_765_000_005_000, // 2025-12-06 05:46:45 UTC
            end_ms: 1_765_000_065_000,
            my_call: "PY4KS".into(),
            my_grid: "GH80AC".into(),
            country: Some("United States".into()),
            flag: Some("us".into()),
            extra: Vec::new(),
        }
    }

    fn temp_log(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("openft-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir.join("log.adi")
    }

    #[test]
    fn ft4_is_written_as_the_adif_pair() {
        let mut c = contact();
        c.mode = "FT4".into();
        let r = to_adif(&c);
        assert!(r.contains("<MODE:4>MFSK <SUBMODE:3>FT4 "), "{r}");
        assert!(header().contains("<ADIF_VER:5>3.1.8"));
        let back = parse(&format!("{}{r}", header()));
        assert_eq!(
            (back[0].mode.as_str(), back[0].submode.as_deref()),
            ("MFSK", Some("FT4"))
        );
        assert_eq!(back[0].effective_mode(), "FT4");
        assert!(back[0].extra.is_empty(), "SUBMODE is not an extra field");
    }

    #[test]
    fn old_modes_are_read_as_the_pair() {
        let text =
            "<EOH>\n<CALL:5>K1ABC <QSO_DATE:8>20251206 <TIME_ON:4>0546 <MODE:5>PSK31 <EOR>\n\
                    <CALL:5>K1ABC <QSO_DATE:8>20251206 <TIME_ON:4>0547 <MODE:7>NEWMODE <EOR>";
        let log = parse(text);
        assert_eq!(
            (log[0].mode.as_str(), log[0].submode.as_deref()),
            ("PSK", Some("PSK31"))
        );
        assert_eq!(
            (log[1].mode.as_str(), log[1].submode.as_deref()),
            ("NEWMODE", None)
        );
    }

    #[test]
    fn an_ft4_contact_logged_before_matches_one_imported_as_mfsk() {
        let path = temp_log("ft4-dupe");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        // how openft 0.3 wrote it
        std::fs::write(
            &path,
            "openft contact log\n<ADIF_VER:5>3.1.4\n<PROGRAMID:6>openft\n<EOH>\n\
             <CALL:5>K1ABC <QSO_DATE:8>20251206 <TIME_ON:6>054645 <BAND:3>20m <MODE:3>FT4 <EOR>\n",
        )
        .unwrap();
        let other = "<EOH>\n<CALL:5>K1ABC <QSO_DATE:8>20251206 <TIME_ON:4>0546 <BAND:3>20m \
                     <MODE:4>MFSK <SUBMODE:3>FT4 <EOR>";
        let r = import(&path, other).unwrap();
        assert_eq!((r.added.len(), r.duplicates), (0, 1));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn upgrade_rewrites_a_log_from_another_table_once() {
        let path = temp_log("upgrade");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let old = "openft contact log\n<ADIF_VER:5>3.1.4\n<PROGRAMID:6>openft\n<EOH>\n\
                   <CALL:5>K1ABC <QSO_DATE:8>20251206 <TIME_ON:6>054645 <BAND:3>20m <MODE:3>FT4 <COMMENT:2>hi <EOR>\n";
        std::fs::write(&path, old).unwrap();
        assert!(upgrade(&path).unwrap());
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("<ADIF_VER:5>3.1.8"), "{text}");
        assert!(text.contains("<MODE:4>MFSK <SUBMODE:3>FT4 "), "{text}");
        assert!(text.contains("<COMMENT:2>hi"), "{text}");
        assert_eq!(
            std::fs::read_to_string(path.with_extension("adi.bak")).unwrap(),
            old
        );
        assert!(!upgrade(&path).unwrap(), "already on this table");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn upgrade_leaves_a_log_it_cannot_read_whole() {
        let path = temp_log("upgrade-broken");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let old = "<ADIF_VER:5>3.1.4 <EOH>\n<QSO_DATE:8>20251206 <MODE:3>FT4 <EOR>\n";
        std::fs::write(&path, old).unwrap();
        assert!(!upgrade(&path).unwrap());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), old);
        assert!(!upgrade(&temp_log("upgrade-none")).unwrap(), "no log yet");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn import_skips_contacts_already_logged_and_keeps_unknown_fields() {
        let path = temp_log("import");
        append(&path, &contact()).unwrap();
        // same contact 20 s later in the minute, plus a new one with a comment
        let other = "<EOH>\n<CALL:5>K1ABC <QSO_DATE:8>20251206 <TIME_ON:6>054655 <BAND:3>20m <MODE:3>FT8 <EOR>\n\
                     <CALL:5>PT7PT <QSO_DATE:8>20251205 <TIME_ON:4>1803 <BAND:3>40m <MODE:3>FT8 <COMMENT:7>tnx Zé! <EOR>";
        let r = import(&path, other).unwrap();
        assert_eq!((r.added.len(), r.duplicates), (1, 1));
        assert_eq!(r.added[0].call, "PT7PT");
        let log = read(&path).unwrap();
        assert_eq!(
            log.iter().map(|c| c.call.as_str()).collect::<Vec<_>>(),
            ["PT7PT", "K1ABC"]
        );
        assert_eq!(
            log[0].extra,
            [("COMMENT".to_string(), "tnx Zé!".to_string())]
        );
        assert!(to_adif(&log[0]).contains("<COMMENT:7>tnx Zé!"));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn import_counts_broken_records_and_duplicates_inside_the_file() {
        let path = temp_log("broken");
        let text = "<EOH>\n<QSO_DATE:8>20251205 <TIME_ON:4>1803 <EOR>\n\
                    <CALL:5>PT7PT <EOR>\n\
                    <CALL:5>PT7PT <QSO_DATE:8>2025XX05 <EOR>\n\
                    <CALL:5>PT7PT <QSO_DATE:8>20251205 <TIME_ON:4>1803 <BAND:3>40m <MODE:3>FT8 <EOR>\n\
                    <CALL:5>pt7pt <QSO_DATE:8>20251205 <TIME_ON:6>180330 <BAND:3>40m <MODE:3>ft8 <EOR>";
        let r = import(&path, text).unwrap();
        assert_eq!(
            (
                r.added.len(),
                r.duplicates,
                r.repeated,
                r.no_call,
                r.no_date
            ),
            (1, 0, 1, 1, 2)
        );
        // importing it again: now it is in the log
        let again = import(&path, text).unwrap();
        assert_eq!(
            (again.added.len(), again.duplicates, again.repeated),
            (0, 2, 0)
        );
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn import_of_thousands_is_quick() {
        let path = temp_log("many");
        let many: String = (0..30_000)
            .map(|i| {
                to_adif(&Contact {
                    start_ms: contact().start_ms + i * 120_000,
                    ..contact()
                })
            })
            .collect();
        let t = std::time::Instant::now();
        assert_eq!(import(&path, &many).unwrap().added.len(), 30_000);
        assert_eq!(import(&path, &many).unwrap().duplicates, 30_000);
        assert!(t.elapsed().as_secs() < 10, "{:?}", t.elapsed());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn export_writes_just_the_given_contacts() {
        let path = temp_log("export");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        export(&path, &[contact()]).unwrap();
        assert_eq!(read(&path).unwrap(), [contact()]);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn clearing_keeps_a_dated_copy() {
        let path = temp_log("clear");
        assert_eq!(clear(&path, 0).unwrap(), None);
        append(&path, &contact()).unwrap();
        let copy = clear(&path, 1_765_000_005_000).unwrap().unwrap();
        assert!(copy.ends_with("log-20251206-054645.adi"), "{copy:?}");
        assert!(read(&path).unwrap().is_empty());
        assert_eq!(read(&copy).unwrap(), [contact()]);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn rewrite_keeps_a_backup() {
        let path = temp_log("rewrite");
        append(&path, &contact()).unwrap();
        let edited = with_country(Contact {
            call: "ja1xyz".into(),
            ..contact()
        });
        write_all(&path, &[edited]).unwrap();
        let log = read(&path).unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].call, "JA1XYZ");
        assert_eq!(log[0].flag.as_deref(), Some("jp"));
        assert_eq!(
            read(&path.with_extension("adi.bak")).unwrap()[0].call,
            "K1ABC"
        );
        write_all(&path, &[]).unwrap();
        assert!(read(&path).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn writes_standard_fields() {
        let r = to_adif(&contact());
        for f in [
            "<CALL:5>K1ABC",
            "<GRIDSQUARE:4>FN42",
            "<MODE:3>FT8",
            "<RST_SENT:3>-07",
            "<RST_RCVD:3>+02",
            "<QSO_DATE:8>20251206",
            "<TIME_ON:6>054645",
            "<TIME_OFF:6>054745",
            "<BAND:3>20m",
            "<FREQ:9>14.075512",
            "<STATION_CALLSIGN:5>PY4KS",
            "<MY_GRIDSQUARE:6>GH80AC",
        ] {
            assert!(r.contains(f), "{f} missing in {r}");
        }
        assert!(r.ends_with("<EOR>\n"));
    }

    #[test]
    fn reads_back_what_it_writes() {
        let dir = std::env::temp_dir().join(format!("openft-log-{}", std::process::id()));
        let path = dir.join("log.adi");
        let _ = std::fs::remove_file(&path);
        assert!(read(&path).unwrap().is_empty());
        append(&path, &contact()).unwrap();
        let mut second = contact();
        second.call = "JA1XYZ".into();
        second.grid = None;
        second.country = None;
        append(&path, &second).unwrap();
        let log = read(&path).unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(log[0], contact());
        assert_eq!(log[1].call, "JA1XYZ");
        assert_eq!(log[1].country.as_deref(), Some("Japan"));
        assert_eq!(log[1].grid, None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn reads_other_loggers_files() {
        let text = "header text\n<adif_ver:5>3.1.0 <eoh>\n<call:5>pt7pt <qso_date:8>20261205\n<time_on:4>1803 <band:3>40M <mode:3>FT8 <eor>\n<call:4>XXXX <eor>";
        let log = parse(text);
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].call, "PT7PT");
        assert_eq!(log[0].band, "40m");
        assert_eq!(log[0].flag.as_deref(), Some("br"));
        assert_eq!(
            date_time(log[0].start_ms),
            ("20261205".into(), "180300".into())
        );
    }

    #[test]
    fn change_removes_and_adds_only_what_changed() {
        let dir = std::env::temp_dir().join(format!("openft-change-{}", std::process::id()));
        let path = dir.join("log.adi");
        let _ = std::fs::remove_file(&path);
        let mut a = contact();
        a.start_ms = 1_000_000_000_000;
        let mut b = contact();
        b.call = "JA1XYZ".into();
        b.start_ms = 1_000_000_600_000;
        write_all(&path, &[a.clone(), b.clone()]).unwrap();
        // edit: the old one out, the new one in, country filled
        let mut edited = a.clone();
        edited.call = "dl5zz".into();
        edited.country = None;
        let added = change(&path, &[a.clone()], vec![edited]).unwrap();
        assert_eq!(added[0].call, "DL5ZZ");
        assert!(added[0].country.is_some());
        let log = read(&path).unwrap();
        assert_eq!(
            log.iter().map(|c| c.call.as_str()).collect::<Vec<_>>(),
            ["DL5ZZ", "JA1XYZ"]
        );
        // delete, then undo by adding it back
        change(&path, &[b.clone()], vec![]).unwrap();
        assert_eq!(read(&path).unwrap().len(), 1);
        change(&path, &[], vec![b]).unwrap();
        assert_eq!(read(&path).unwrap().len(), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
