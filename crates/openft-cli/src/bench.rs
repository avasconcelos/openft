//! Compares decoder output against reference decodes (WSJT-X/jt9 text files).

use std::ops::AddAssign;

/// Messages from a reference file: the text after `~` on each decode line.
pub fn parse_reference(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|line| line.split_once('~'))
        .map(|(_, message)| normalize_message(message))
        .filter(|m| !m.is_empty())
        .collect()
}

/// Trims, collapses whitespace and strips trailing WSJT-X markers (`a1`, `?`).
pub fn normalize_message(s: &str) -> String {
    let mut tokens: Vec<&str> = s.split_whitespace().collect();
    while let Some(last) = tokens.last() {
        if is_marker(last) {
            tokens.pop();
        } else {
            break;
        }
    }
    tokens.join(" ")
}

/// WSJT-X decode markers: `?` (low confidence) and `a1`..`a7` (AP decodes).
fn is_marker(token: &str) -> bool {
    token == "?"
        || token
            .strip_prefix('a')
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// How a decoder did against the reference decodes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Score {
    pub reference: usize,
    pub matched: usize,
    pub missed: usize,
    pub extra: usize,
}

impl Score {
    /// Share of reference messages the decoder found (0 when there are none).
    pub fn recall(&self) -> f32 {
        if self.reference == 0 {
            0.0
        } else {
            self.matched as f32 / self.reference as f32
        }
    }
}

impl AddAssign for Score {
    fn add_assign(&mut self, other: Self) {
        self.reference += other.reference;
        self.matched += other.matched;
        self.missed += other.missed;
        self.extra += other.extra;
    }
}

/// Matches decoded messages against reference messages as multisets.
pub fn score(reference: &[String], decoded: &[String]) -> Score {
    let mut remaining: Vec<&String> = decoded.iter().collect();
    let mut matched = 0;
    for r in reference {
        if let Some(i) = remaining.iter().position(|d| *d == r) {
            remaining.swap_remove(i);
            matched += 1;
        }
    }
    Score {
        reference: reference.len(),
        matched,
        missed: reference.len() - matched,
        extra: remaining.len(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn parse_reference_basic() {
        let text = "000000  -7  0.6  955 ~  CQ IU8DMZ JN70\n<DecodeFinished>\n\n";
        assert_eq!(parse_reference(text), strings(&["CQ IU8DMZ JN70"]));
    }

    #[test]
    fn normalize_strips_ap_markers() {
        assert_eq!(normalize_message("CQ K1ABC FN42   a1"), "CQ K1ABC FN42");
        assert_eq!(normalize_message("K1ABC W9XYZ -12 ?"), "K1ABC W9XYZ -12");
        assert_eq!(normalize_message("  CQ  K1ABC  FN42 "), "CQ K1ABC FN42");
    }

    #[test]
    fn normalize_keeps_real_tokens() {
        // A grid or report must not be mistaken for an AP marker.
        assert_eq!(normalize_message("CQ AA1A FN42"), "CQ AA1A FN42");
        assert_eq!(normalize_message("K1ABC W9XYZ RR73"), "K1ABC W9XYZ RR73");
    }

    #[test]
    fn score_counts() {
        let s = score(&strings(&["A", "B", "C"]), &strings(&["A", "C", "D"]));
        assert_eq!(
            s,
            Score {
                reference: 3,
                matched: 2,
                missed: 1,
                extra: 1
            }
        );
        assert!((s.recall() - 2.0 / 3.0).abs() < 1e-4);
    }

    #[test]
    fn score_counts_duplicates_once_each() {
        let s = score(&strings(&["A"]), &strings(&["A", "A"]));
        assert_eq!(
            s,
            Score {
                reference: 1,
                matched: 1,
                missed: 0,
                extra: 1
            }
        );
    }

    #[test]
    fn recall_empty_reference_is_zero() {
        assert_eq!(Score::default().recall(), 0.0);
    }

    #[test]
    fn scores_add_up() {
        let mut total = Score {
            reference: 1,
            matched: 1,
            missed: 0,
            extra: 0,
        };
        total += Score {
            reference: 2,
            matched: 0,
            missed: 2,
            extra: 3,
        };
        assert_eq!(
            total,
            Score {
                reference: 3,
                matched: 1,
                missed: 2,
                extra: 3
            }
        );
    }
}
