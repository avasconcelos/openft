//! Which physical USB socket a device is on. Sound cards and serial ports of
//! the same radio name it in different ways; this turns both into one key.

/// A USB socket: the controller and the chain of hub ports to it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct UsbPort {
    /// Everything up to the root port, e.g. "pci-0000:00:14.0-usb-0:".
    pub controller: String,
    /// Hub ports from the root, e.g. "8.2" (socket 2 of the hub on socket 8).
    pub chain: String,
}

impl UsbPort {
    /// The same for every device on this socket, e.g. "pci-0000:00:14.0-usb-0:8.2".
    pub fn key(&self) -> String {
        format!("{}{}", self.controller, self.chain)
    }

    fn parent(&self) -> Option<&str> {
        self.chain.rsplit_once('.').map(|(p, _)| p)
    }
}

/// From PulseAudio's `device.bus_path` ("pci-0000:00:14.0-usb-0:4:1.0") or a
/// `/dev/serial/by-path` name ("pci-0000:00:14.0-usb-0:8.2:1.0-port0").
/// None for anything not on USB, and for the "-usbv2-" duplicate names.
pub fn parse(path: &str) -> Option<UsbPort> {
    let at = path.find("-usb-")?;
    let rest = &path[at + "-usb-".len()..];
    let (bus, rest) = rest.split_once(':')?;
    if bus.is_empty() || !bus.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let chain = rest.split(':').next()?;
    if chain.is_empty()
        || !chain
            .split('.')
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    Some(UsbPort {
        controller: path[..at + "-usb-".len() + bus.len() + 1].to_string(),
        chain: chain.to_string(),
    })
}

/// True when both hang off the same hub (a radio with its own USB hub shows
/// its sound card and serial port this way). Never true at the computer's
/// own sockets: unrelated devices sit there side by side.
pub fn same_hub(a: &UsbPort, b: &UsbPort) -> bool {
    a.controller == b.controller && a.parent().is_some() && a.parent() == b.parent()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_and_serial_paths_give_the_same_kind_of_key() {
        let a = parse("pci-0000:00:14.0-usb-0:4:1.0").unwrap();
        assert_eq!(a.key(), "pci-0000:00:14.0-usb-0:4");
        let s = parse("pci-0000:00:14.0-usb-0:8.2:1.0-port0").unwrap();
        assert_eq!(
            (s.controller.as_str(), s.chain.as_str()),
            ("pci-0000:00:14.0-usb-0:", "8.2")
        );
        assert_eq!(parse("pci-0000:00:14.0-usbv2-0:8.2:1.0-port0"), None);
        assert_eq!(parse("pci-0000:00:1f.3"), None);
    }

    #[test]
    fn a_radio_with_its_own_hub_pairs_and_the_root_never_does() {
        let p = |s| parse(s).unwrap();
        assert!(same_hub(
            &p("pci-0000:00:14.0-usb-0:3.1:1.0"),
            &p("pci-0000:00:14.0-usb-0:3.2:1.0-port0")
        ));
        assert!(same_hub(
            &p("pci-0000:00:14.0-usb-0:2.3.1:1.0"),
            &p("pci-0000:00:14.0-usb-0:2.3.2:1.0-port0")
        ));
        assert!(!same_hub(
            &p("pci-0000:00:14.0-usb-0:4:1.0"),
            &p("pci-0000:00:14.0-usb-0:8:1.0-port0")
        ));
        assert!(!same_hub(
            &p("pci-0000:00:14.0-usb-0:3.1:1.0"),
            &p("pci-0000:00:14.0-usb-0:4.2:1.0-port0")
        ));
        assert!(!same_hub(
            &p("pci-0000:00:14.0-usb-0:3.1:1.0"),
            &p("pci-0000:00:15.0-usb-0:3.2:1.0-port0")
        ));
    }
}
