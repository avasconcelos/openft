//! Country (DXCC entity) of a callsign, from AD1C's cty.dat (MIT, see
//! data/CTY-LICENSE.txt), plus the flag to show for it.

use std::collections::HashMap;
use std::sync::OnceLock;

const CTY_DAT: &str = include_str!("../data/cty.dat");

/// Flag code (as used by the flag-icons set) per primary prefix. Entities
/// without a flag of their own use their country's; "-" means none.
const FLAGS: &str = "1A:- 1S:- 3A:mc 3B6:mu 3B8:mu 3B9:mu 3C:gq 3C0:gq 3D2:fj 3D2/c:fj 3D2/r:fj 3DA:sz \
3V:tn 3W:vn 3X:gn 3Y/b:bv 3Y/p:no 4J:az 4L:ge 4O:me 4S:lk 4U1I:un 4U1U:un 4W:tl 4X:il 5A:ly 5B:cy 5H:tz \
5N:ng 5R:mg 5T:mr 5U:ne 5V:tg 5W:ws 5X:ug 5Z:ke 6W:sn 6Y:jm 7O:ye 7P:ls 7Q:mw 7X:dz 8P:bb 8Q:mv 8R:gy \
9A:hr 9G:gh 9H:mt 9J:zm 9K:kw 9L:sl 9M2:my 9M6:my 9N:np 9Q:cd 9U:bi 9V:sg 9X:rw 9Y:tt A2:bw A3:to A4:om \
A5:bt A6:ae A7:qa A9:bh AP:pk BS7:- BV:tw BV9P:tw BY:cn C2:nr C3:ad C5:gm C6:bs C9:mz CE:cl CE0X:cl \
CE0Y:cl CE0Z:cl CE9:aq CM:cu CN:ma CP:bo CT:pt CT3:pt CU:pt CX:uy CY0:ca CY9:ca D2:ao D4:cv D6:km DL:de \
DU:ph E3:er E4:ps E5/n:ck E5/s:ck E6:nu E7:ba EA:es EA6:es EA8:es EA9:es EI:ie EK:am EL:lr EP:ir ER:md \
ES:ee ET:et EU:by EX:kg EY:tj EZ:tm F:fr FG:gp FH:yt FJ:bl FK:nc FK/c:nc FM:mq FO:pf FO/a:pf FO/c:fr \
FO/m:pf FP:pm FR:re FS:mf FT/g:tf FT/j:tf FT/t:tf FT/w:tf FT/x:tf FT/z:tf FW:wf FY:gf G:gb-eng GD:im \
GI:gb-nir GJ:je GM:gb-sct GU:gg GW:gb-wls H4:sb H40:sb HA:hu HB:ch HB0:li HC:ec HC8:ec HH:ht HI:do HK:co \
HK0/a:co HK0/m:co HL:kr HP:pa HR:hn HS:th HV:va HZ:sa I:it IS:it J2:dj J3:gd J5:gw J6:lc J7:dm J8:vc \
JA:jp JD/m:jp JD/o:jp JT:mn JW:sj JX:sj JY:jo K:us KG4:us KH0:mp KH1:um KH2:gu KH3:um KH4:um KH5:um \
KH6:us KH7K:us KH8:as KH8/s:as KH9:um KL:us KP1:um KP2:vi KP4:pr KP5:pr LA:no LU:ar LX:lu LY:lt LZ:bg \
OA:pe OD:lb OE:at OH:fi OH0:ax OJ0:fi OK:cz OM:sk ON:be OX:gl OY:fo OZ:dk P2:pg P4:aw P5:kp PA:nl \
PJ2:cw PJ4:bq PJ5:bq PJ7:sx PY:br PY0F:br PY0S:br PY0T:br PZ:sr R1FJ:ru S0:eh S2:bd S5:si S7:sc S9:st \
SM:se SP:pl ST:sd SU:eg SV:gr SV/a:gr SV5:gr SV9:gr T2:tv T30:ki T31:ki T32:ki T33:ki T5:so T7:sm T8:pw \
TA:tr TF:is TG:gt TI:cr TI9:cr TJ:cm TK:fr TL:cf TN:cg TR:ga TT:td TU:ci TY:bj TZ:ml UA:ru UA2:ru UA9:ru \
UK:uz UN:kz UR:ua V2:ag V3:bz V4:kn V5:na V6:fm V7:mh V8:bn VE:ca VK:au VK0H:hm VK0M:au VK9C:cc VK9L:au \
VK9M:au VK9N:nf VK9W:au VK9X:cx VP2E:ai VP2M:ms VP2V:vg VP5:tc VP6:pn VP6/d:pn VP8:fk VP8/g:gs VP8/h:aq \
VP8/o:aq VP8/s:gs VP9:bm VQ9:io VR:hk VU:in VU4:in VU7:in XE:mx XF4:mx XT:bf XU:kh XW:la XX9:mo XZ:mm \
YA:af YB:id YI:iq YJ:vu YK:sy YL:lv YN:ni YO:ro YS:sv YU:rs YV:ve YV0:ve Z2:zw Z3:mk Z6:xk Z8:ss ZA:al \
ZB:gi ZC4:gb ZD7:sh ZD8:sh ZD9:sh ZF:ky ZK3:tk ZL:nz ZL7:nz ZL8:nz ZL9:nz ZP:py ZS:za ZS8:za";

/// A DXCC entity.
#[derive(Debug, Clone, PartialEq)]
pub struct Country {
    /// Entity name as in cty.dat (English), e.g. "Brazil", "Hawaii".
    pub name: String,
    /// Primary prefix, e.g. "PY", "KH6". Identifies the entity.
    pub prefix: String,
    /// Continent: AF, AN, AS, EU, NA, OC or SA.
    pub continent: String,
    /// Flag code (flag-icons), e.g. "br", "gb-sct"; None when there is no flag.
    pub flag: Option<String>,
}

struct Table {
    countries: Vec<Country>,
    /// Exact callsigns (the `=CALL` entries).
    exact: HashMap<String, usize>,
    /// Prefixes, matched longest first.
    prefixes: HashMap<String, usize>,
    longest: usize,
}

fn table() -> &'static Table {
    static TABLE: OnceLock<Table> = OnceLock::new();
    TABLE.get_or_init(|| parse(CTY_DAT))
}

fn parse(text: &str) -> Table {
    let flags: HashMap<&str, &str> = FLAGS
        .split_whitespace()
        .filter_map(|p| p.split_once(':'))
        .collect();
    let mut t = Table {
        countries: Vec::new(),
        exact: HashMap::new(),
        prefixes: HashMap::new(),
        longest: 0,
    };
    for record in text.split(';') {
        let mut fields = record.splitn(9, ':');
        let mut next = || fields.next().map(str::trim);
        let (
            Some(name),
            Some(_cq),
            Some(_itu),
            Some(cont),
            Some(_lat),
            Some(_lon),
            Some(_utc),
            Some(prefix),
            Some(aliases),
        ) = (
            next(),
            next(),
            next(),
            next(),
            next(),
            next(),
            next(),
            next(),
            next(),
        )
        else {
            continue;
        };
        // '*' entities are only on the DARC WAE list, not DXCC
        if prefix.starts_with('*') {
            continue;
        }
        let idx = t.countries.len();
        let flag = flags
            .get(prefix)
            .filter(|f| **f != "-")
            .map(|f| f.to_string());
        t.countries.push(Country {
            name: name.to_string(),
            prefix: prefix.to_string(),
            continent: cont.to_string(),
            flag,
        });
        for alias in aliases.split(',') {
            // drop zone/continent overrides: (cq) [itu] <lat/lon> {cont} ~utc~
            let alias: String = alias
                .trim()
                .chars()
                .take_while(|c| !"([<{~".contains(*c))
                .collect();
            if let Some(call) = alias.strip_prefix('=') {
                t.exact.insert(call.to_string(), idx);
            } else if !alias.is_empty() {
                t.longest = t.longest.max(alias.len());
                t.prefixes.insert(alias, idx);
            }
        }
    }
    t
}

/// Suffixes that say how someone operates, not where.
const NOT_A_PLACE: [&str; 8] = ["P", "M", "MM", "AM", "QRP", "A", "LH", "B"];

/// The country of `call`, or None for hashed or unknown calls.
pub fn country_of(call: &str) -> Option<&'static Country> {
    let call = call.trim().to_uppercase();
    if call.is_empty() || call.starts_with('<') {
        return None;
    }
    let t = table();
    if let Some(&i) = t.exact.get(&call) {
        return Some(&t.countries[i]);
    }
    // W1/PY4KS or PY4KS/W1: the shorter part names the place
    let parts: Vec<&str> = call
        .split('/')
        .filter(|p| !p.is_empty() && !NOT_A_PLACE.contains(p))
        .collect();
    let key = match parts.as_slice() {
        [] => return None,
        [one] => one.to_string(),
        [a, b, ..] => {
            if a.len() <= b.len() {
                a.to_string()
            } else {
                b.to_string()
            }
        }
    };
    (1..=key.len().min(t.longest))
        .rev()
        .find_map(|n| t.prefixes.get(&key[..n]))
        .map(|&i| &t.countries[i])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn name(call: &str) -> Option<&'static str> {
        country_of(call).map(|c| c.name.as_str())
    }

    #[test]
    fn common_calls() {
        assert_eq!(name("PY4KS"), Some("Brazil"));
        assert_eq!(country_of("PY4KS").unwrap().flag.as_deref(), Some("br"));
        assert_eq!(name("K1ABC"), Some("United States"));
        assert_eq!(name("JA1XYZ"), Some("Japan"));
        assert_eq!(name("LU1BCP"), Some("Argentina"));
        assert_eq!(name("KH6ABC"), Some("Hawaii"));
        assert_eq!(country_of("KH6ABC").unwrap().flag.as_deref(), Some("us"));
        assert_eq!(
            country_of("GM4ABC").unwrap().flag.as_deref(),
            Some("gb-sct")
        );
        assert_eq!(country_of("EA8BYO").unwrap().continent, "AF");
    }

    #[test]
    fn portable_and_odd_calls() {
        assert_eq!(name("PY4KS/P"), Some("Brazil"));
        assert_eq!(name("W1/PY4KS"), Some("United States"));
        assert_eq!(name("PY4KS/W1"), Some("United States"));
        assert_eq!(name("<PY4KS>"), None);
        assert_eq!(name(""), None);
    }

    #[test]
    fn every_entity_has_a_known_flag_entry() {
        let flags: HashMap<&str, &str> = FLAGS
            .split_whitespace()
            .filter_map(|p| p.split_once(':'))
            .collect();
        for c in &table().countries {
            assert!(
                flags.contains_key(c.prefix.as_str()),
                "no flag entry for {} ({})",
                c.prefix,
                c.name
            );
        }
        assert!(table().countries.len() > 330);
    }
}
