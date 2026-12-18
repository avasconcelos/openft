//! The official ADIF MODE/SUBMODE table, and the rule that turns any mode a
//! program wrote into the pair ADIF expects (FT4 -> MFSK + FT4).
//!
//! The CSVs in `adif/` are byte-for-byte copies from
//! `https://adif.org.uk/<code>/resources`, kept current by
//! `scripts/adif-update.sh`. Never edit them by hand: om-logger carries the
//! same files, and both sides must normalize the same way.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

const MODES_CSV: &str = include_str!("../adif/enumerations_mode.csv");
const SUBMODES_CSV: &str = include_str!("../adif/enumerations_submode.csv");
const VERSION_FILE: &str = include_str!("../adif/VERSION");

struct Table {
    version: String,
    /// Every official mode, Import-only ones included, upper case.
    modes: HashSet<String>,
    import_only: HashSet<String>,
    /// Submode -> its parent mode, upper case.
    parents: HashMap<String, String>,
}

fn table() -> &'static Table {
    static TABLE: OnceLock<Table> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut modes = HashSet::new();
        let mut import_only = HashSet::new();
        for row in csv_rows(MODES_CSV) {
            let Some(mode) = upper(row.get("Mode").map(String::as_str)) else {
                continue;
            };
            if row
                .get("Import-only")
                .is_some_and(|v| v.trim().eq_ignore_ascii_case("Import-only"))
            {
                import_only.insert(mode.clone());
            }
            modes.insert(mode);
        }
        let mut parents = HashMap::new();
        for row in csv_rows(SUBMODES_CSV) {
            let sub = upper(row.get("Submode").map(String::as_str));
            let parent = upper(row.get("Mode").map(String::as_str));
            if let (Some(sub), Some(parent)) = (sub, parent) {
                parents.insert(sub, parent);
            }
        }
        let version = VERSION_FILE
            .lines()
            .find_map(|l| l.strip_prefix("version="))
            .map(|v| v.trim().to_string())
            .unwrap_or_default();
        Table {
            version,
            modes,
            import_only,
            parents,
        }
    })
}

/// The ADIF version the table comes from, e.g. "3.1.8".
pub fn adif_version() -> &'static str {
    &table().version
}

/// A mode as ADIF stores it: `mode` and, when it has one, `submode`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdifMode {
    /// Empty when there was no mode at all.
    pub mode: String,
    pub submode: Option<String>,
    /// False when the table does not know the value; it is kept as it came.
    pub known: bool,
}

/// The pair ADIF expects for what a program wrote. Never fails: an unknown
/// value is kept (trimmed, upper case) so no contact is ever lost.
///
/// Same rule as om-logger's `AdifModeTable.normalize`:
/// 1. known submode: (its parent, submode)
/// 2. unknown submode: both kept
/// 3. official mode that is not Import-only: kept
/// 4. Import-only mode, or a mode that is really a submode: (parent, value)
/// 5. unknown mode: kept
/// 6. nothing: empty
pub fn normalize(mode: &str, submode: Option<&str>) -> AdifMode {
    let t = table();
    let m = upper(Some(mode));
    let s = upper(submode);
    let pair = |mode: Option<String>, submode, known| AdifMode {
        mode: mode.unwrap_or_default(),
        submode,
        known,
    };
    if let Some(s) = s {
        return match t.parents.get(&s) {
            Some(parent) => pair(Some(parent.clone()), Some(s), true),
            None => pair(m, Some(s), false),
        };
    }
    let Some(m) = m else {
        return pair(None, None, true);
    };
    if t.modes.contains(&m) && !t.import_only.contains(&m) {
        return pair(Some(m), None, true);
    }
    match t.parents.get(&m) {
        Some(parent) => pair(Some(parent.clone()), Some(m), true),
        None => pair(Some(m), None, false),
    }
}

/// The mode people know a contact by: the submode when there is one,
/// otherwise the mode, upper case. Every comparison uses this, so FT4 and
/// MFSK + FT4 are the same contact.
pub fn effective_mode(mode: &str, submode: Option<&str>) -> String {
    upper(submode)
        .or_else(|| upper(Some(mode)))
        .unwrap_or_default()
}

fn upper(v: Option<&str>) -> Option<String> {
    let t = v?.trim();
    (!t.is_empty()).then(|| t.to_uppercase())
}

/// Rows of a CSV with a header line: double quotes, commas inside quotes,
/// `""` for a quote, an optional BOM.
fn csv_rows(text: &str) -> Vec<HashMap<String, String>> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut rows: Vec<Vec<String>> = Vec::new();
    let (mut row, mut field) = (Vec::new(), String::new());
    let (mut quoted, mut any) = (false, false);
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if quoted {
            match ch {
                '"' if chars.peek() == Some(&'"') => {
                    field.push('"');
                    chars.next();
                }
                '"' => quoted = false,
                _ => field.push(ch),
            }
            continue;
        }
        match ch {
            '"' => (quoted, any) = (true, true),
            ',' => {
                row.push(std::mem::take(&mut field));
                any = true;
            }
            '\r' => {}
            '\n' => {
                if any || !field.is_empty() {
                    row.push(std::mem::take(&mut field));
                    rows.push(std::mem::take(&mut row));
                }
                row.clear();
                field.clear();
                any = false;
            }
            _ => {
                field.push(ch);
                any = true;
            }
        }
    }
    if any || !field.is_empty() {
        row.push(field);
        rows.push(row);
    }
    let mut rows = rows.into_iter();
    let Some(header) = rows.next() else {
        return Vec::new();
    };
    rows.map(|r| header.iter().cloned().zip(r).collect())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    fn n(mode: &str, submode: Option<&str>) -> (String, Option<String>) {
        let a = normalize(mode, submode);
        (a.mode, a.submode)
    }

    #[test]
    fn the_csvs_are_the_ones_version_names() {
        // a hand edit fails here: only scripts/adif-update.sh may change them
        for (name, text) in [
            ("enumerations_mode.csv", MODES_CSV),
            ("enumerations_submode.csv", SUBMODES_CSV),
        ] {
            let want = VERSION_FILE
                .lines()
                .find_map(|l| match l.split_whitespace().collect::<Vec<_>>()[..] {
                    ["sha256", hash, file] if file == name => Some(hash.to_string()),
                    _ => None,
                })
                .unwrap_or_else(|| panic!("VERSION has no sha256 for {name}"));
            let got: String = Sha256::digest(text.as_bytes())
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect();
            assert_eq!(got, want, "{name} differs from VERSION");
        }
        let v: Vec<_> = adif_version().split('.').collect();
        assert!(
            v.len() == 3 && v.iter().all(|p| p.parse::<u32>().is_ok()),
            "{v:?}"
        );
    }

    #[test]
    fn the_table_is_read_whole() {
        // every data line is a row: a parse slip would drop some
        let t = table();
        let lines = |csv: &str| csv.lines().filter(|l| !l.trim().is_empty()).count() - 1;
        assert_eq!(t.modes.len(), lines(MODES_CSV));
        assert_eq!(t.parents.len(), lines(SUBMODES_CSV));
        assert!(t.import_only.contains("PSK31"));
        assert!(!t.import_only.contains("FT8"));
    }

    #[test]
    fn ft4_becomes_mfsk_with_submode() {
        assert_eq!(n("FT4", None), ("MFSK".into(), Some("FT4".into())));
        assert_eq!(n(" ft4 ", None), ("MFSK".into(), Some("FT4".into())));
        assert_eq!(n("MFSK", Some("FT4")), ("MFSK".into(), Some("FT4".into())));
        // the submode wins over a wrong parent
        assert_eq!(n("PSK", Some("FT4")), ("MFSK".into(), Some("FT4".into())));
        assert_eq!(n("", Some("FT4")), ("MFSK".into(), Some("FT4".into())));
    }

    #[test]
    fn official_modes_stay() {
        assert_eq!(n("FT8", None), ("FT8".into(), None));
        assert_eq!(n("cw", None), ("CW".into(), None));
        assert_eq!(n("SSB", None), ("SSB".into(), None));
    }

    #[test]
    fn import_only_modes_move_under_their_parent() {
        assert_eq!(n("PSK31", None), ("PSK".into(), Some("PSK31".into())));
        assert_eq!(n("JT65B", None), ("JT65".into(), Some("JT65B".into())));
        assert_eq!(
            n("C4FM", None),
            ("DIGITALVOICE".into(), Some("C4FM".into()))
        );
    }

    #[test]
    fn every_import_only_mode_is_a_submode_of_the_same_name() {
        let t = table();
        for m in &t.import_only {
            let a = normalize(m, None);
            assert_eq!(a.submode.as_deref(), Some(m.as_str()), "{m}");
            assert!(a.known, "{m}");
        }
    }

    #[test]
    fn unknown_values_are_kept() {
        let a = normalize("NEWMODE", None);
        assert_eq!(
            (a.mode.as_str(), a.submode, a.known),
            ("NEWMODE", None, false)
        );
        let a = normalize("MFSK", Some("NEWSUB"));
        assert_eq!(
            (a.mode.as_str(), a.submode.as_deref(), a.known),
            ("MFSK", Some("NEWSUB"), false)
        );
        assert_eq!(n("", None), (String::new(), None));
        assert_eq!(n("  ", Some(" ")), (String::new(), None));
    }

    #[test]
    fn effective_mode_is_the_submode_or_the_mode() {
        assert_eq!(effective_mode("MFSK", Some("FT4")), "FT4");
        assert_eq!(effective_mode("ft4", None), "FT4");
        assert_eq!(effective_mode("FT8", Some(" ")), "FT8");
        assert_eq!(effective_mode("", None), "");
    }
}
