# openft

A modern, easy FT8/FT4 client for amateur radio. openft aims to make weak-signal operating friendly: readable decodes, a guided contact flow, and setup in plain words, without giving up what experienced operators need.

![openft: the waterfall with RX and TX, the stations heard on the band, and the contacts of the day](assets/screenshot.png)

> **Status:** early development. There is a package for Debian, Ubuntu and their relatives; on other systems you build it from source. It is used on the air with a Xiegu G90 and a Yaesu FT-897D.

## What it does

- **FT8 and FT4:** it receives, decodes and transmits in both modes, with a waterfall you can tune (speed, contrast, brightness, span). On the waterfall, a click moves TX, a right click moves RX and Shift+click moves both; the RX and TX tags can be dragged.
- **Readable decodes:**
  - each station shows its country and flag;
  - whoever called you, who is calling CQ and new countries stand out;
  - stations you already worked are marked, per band or on any band;
  - the band list keeps the latest messages (100, 200 or 500), and the pane for your frequency starts fresh when you pick one.
- **Guided contacts:** click a station to listen to it, double-click it to call it, and openft sends each message of the exchange in turn. A Stop button is always on screen, and a watchdog stops transmitting after 6 minutes without input.
- **Radio setup in plain words:** "New radio" opens a step-by-step assistant.
  - It finds the radio's CAT port and sound card without unplugging anything.
  - Live meters show which card hears the radio.
  - It runs a guided 10-second test transmission that stops by itself on high SWR, too much power or no power.
  - It never changes the radio's own settings: it asks you to.
  - Every step has "Copy report", to send to whoever helps you.
- **Radio control:** CAT through [Hamlib](https://hamlib.github.io/) (`rigctld`), and PTT by VOX/audio (e.g. SignaLink) or by CAT.
  - You can keep several radio profiles and switch between them in one click; each keeps its own TX level and input volume.
  - If another program still holds the radio (a leftover `rigctld`, MSHV…), openft offers to close it and free the radio.
  - When the radio is off, openft says so and waits for it, or opens anyway and connects once it comes on. If another of your radios is on instead, it uses that one and tells you.
- **Sound levels:** set the sound card's input volume and the TX level from openft, next to their meters.
- **Clock check:** openft compares your clock with an NTP server and warns before a bad clock spoils your transmissions.
- **Log:**
  - contacts are kept in ADIF, so you can edit, filter, import and export them;
  - you can import your settings and log from WSJT-X.
- **Works with other programs:** openft speaks the WSJT-X UDP protocol to GridTracker, CQRLOG, JTAlert and loggers, each on its own port, so they no longer fight over 2237.
- **PSK Reporter:** openft reports the stations you hear, so you can see where the band is open.
- **om-logger:** optionally, openft sends your contacts and live decodes to your [om-logger](https://omlogger.qsl.br/), and can take its address and key over from om-ingestion. Contacts that cannot go out wait on disk until the connection is back.
- **Interface:** in Portuguese, English and Spanish, with 31 themes, dark and light. Times on screen are local; the log and everything sent stay in UTC.

## Installing

On Ubuntu 22.04 or newer, Debian 12 or newer, Zorin OS 17, Linux Mint 21 and their relatives: download the `.deb` from the [latest release](https://github.com/avasconcelos/openft/releases/latest) and open it, or run:

```sh
sudo apt install ./openft_*_amd64.deb
```

It brings Hamlib's `rigctld` along. openft tells you when a new version is out and updates itself when you click **Update**. You can also check by hand from the ☰ menu, which shows the version you have.

## Building

You need:
- a stable [Rust](https://www.rust-lang.org/tools/install) toolchain and a C compiler (it builds ft8_lib);
- [Node.js](https://nodejs.org/) 20 or newer;
- Hamlib's `rigctld`, for radio control (optional: without it openft works with VOX only).

On Debian or Ubuntu:

```sh
sudo apt install build-essential libwebkit2gtk-4.1-dev libssl-dev libayatana-appindicator3-dev \
  librsvg2-dev libxdo-dev libasound2-dev libpulse-dev libhamlib-utils
```

On Windows use `clang-cl` (set `CC=clang-cl`): MSVC's `cl.exe` cannot build ft8_lib. For other systems, see [Tauri's prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
git clone --recursive https://github.com/avasconcelos/openft.git
cd openft
cargo test                      # the Rust side
cd app/ui && npm install && npm test
cd ../src-tauri && ../ui/node_modules/.bin/tauri dev   # runs the app
```

If you cloned without `--recursive`, run `git submodule update --init`.

There is also a command-line tool for development. `openft-cli decode` decodes WAV recordings, `openft-cli encode` writes a transmission to a WAV, and `openft-cli devices` lists audio inputs:

```sh
cargo run -p openft-cli -- --help
```

> **Careful when testing:** with VOX, any sound sent to the radio's audio output puts it on the air. Test transmissions into a dummy load, or with the radio's output disconnected.

## Thanks

openft stands on the work of many people. Thank you.

**The modes and the protocols**
- **FT8 and FT4:** designed by Joe Taylor K1JT, Steve Franke K9AN and Bill Somerville G4WJS, with the [WSJT-X](https://wsjt.sourceforge.io/) team. Their paper ["The FT4 and FT8 Communication Protocols"](https://wsjt.sourceforge.io/FT4_FT8_QEX.pdf) (QEX, 2020) describes them. openft copies no WSJT-X code.
- **The WSJT-X UDP protocol:** documented in WSJT-X's `NetworkMessage.hpp`. openft uses it to talk to other programs.
- **[PSK Reporter](https://pskreporter.info/):** by Philip Gladstone N1DQ.

**Code and data shipped with openft**
- [ft8_lib](https://github.com/kgoba/ft8_lib), by Kārlis Goba YL3JG: openft's FT8/FT4 decoder and encoder. MIT, see [vendor/ft8_lib/LICENSE](vendor/ft8_lib/LICENSE).
- [Country files (cty.dat)](https://www.country-files.com/), by Jim Reisert AD1C: maps a callsign to its country. MIT-style, see [crates/openft-core/data/CTY-LICENSE.txt](crates/openft-core/data/CTY-LICENSE.txt).
- [flag-icons](https://github.com/lipis/flag-icons), by Panayiotis Lipiridis: the flags. MIT.
- [Atkinson Hyperlegible](https://www.brailleinstitute.org/freefont/), by the Braille Institute, and [JetBrains Mono](https://www.jetbrains.com/lp/mono/): the fonts. SIL Open Font License 1.1, via [Fontsource](https://fontsource.org/).

**Programs openft runs but does not include**
- [Hamlib](https://hamlib.github.io/) (`rigctld`): radio control. LGPL/GPL. It runs as a separate program and is not linked into openft.

**Libraries**
- App and interface:
  - [Tauri](https://tauri.app/) (MIT/Apache-2.0)
  - [React](https://react.dev/) (MIT)
  - [Vite](https://vite.dev/) and [Vitest](https://vitest.dev/) (MIT)
  - [TypeScript](https://www.typescriptlang.org/) (Apache-2.0)
- Audio:
  - [cpal](https://github.com/RustAudio/cpal) (Apache-2.0)
  - [RealFFT](https://github.com/HEnquist/realfft) (MIT)
  - [hound](https://github.com/ruuda/hound) (Apache-2.0)
- Serial ports: [serialport-rs](https://github.com/serialport/serialport-rs) (MPL-2.0)
- Network: [ureq](https://github.com/algesten/ureq) and [tungstenite](https://github.com/snapview/tungstenite-rs) (MIT/Apache-2.0)
- Rust basics, all MIT/Apache-2.0:
  - [serde](https://serde.rs/)
  - [clap](https://github.com/clap-rs/clap)
  - [thiserror](https://github.com/dtolnay/thiserror)
  - [ctrlc](https://github.com/Detegr/rust-ctrlc)
  - [cc](https://github.com/rust-lang/cc-rs)
  - [tempfile](https://github.com/Stebalien/tempfile)

## License

openft is released under the [MIT License](LICENSE). The parts listed above keep their own licenses.

73!
