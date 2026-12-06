use std::fmt;
use std::str::FromStr;

/// Digital mode handled by openft.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Mode {
    #[default]
    Ft8,
    Ft4,
}

impl Mode {
    /// Length of one transmit/receive slot, in seconds.
    pub fn slot_seconds(self) -> f32 {
        match self {
            Mode::Ft8 => 15.0,
            Mode::Ft4 => 7.5,
        }
    }

    /// Minimum audio length that can hold a full transmission, in seconds.
    pub fn min_signal_seconds(self) -> f32 {
        // symbols per transmission × symbol period
        match self {
            Mode::Ft8 => 79.0 * 0.160,
            Mode::Ft4 => 105.0 * 0.048,
        }
    }
}

/// Returned when a string does not name a known mode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseModeError(pub String);

impl fmt::Display for ParseModeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "unknown mode '{}' (expected ft8 or ft4)", self.0)
    }
}

impl std::error::Error for ParseModeError {}

impl FromStr for Mode {
    type Err = ParseModeError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.to_ascii_lowercase().as_str() {
            "ft8" => Ok(Mode::Ft8),
            "ft4" => Ok(Mode::Ft4),
            _ => Err(ParseModeError(s.to_string())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mode_slot_seconds() {
        assert_eq!(Mode::Ft8.slot_seconds(), 15.0);
        assert_eq!(Mode::Ft4.slot_seconds(), 7.5);
    }

    #[test]
    fn mode_min_signal_seconds() {
        assert!((Mode::Ft8.min_signal_seconds() - 12.64).abs() < 1e-4);
        assert!((Mode::Ft4.min_signal_seconds() - 5.04).abs() < 1e-4);
    }

    #[test]
    fn mode_parse() {
        assert_eq!("FT8".parse::<Mode>(), Ok(Mode::Ft8));
        assert_eq!("ft4".parse::<Mode>(), Ok(Mode::Ft4));
        assert!("x".parse::<Mode>().is_err());
    }
}
