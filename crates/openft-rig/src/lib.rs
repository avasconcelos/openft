//! Radio control (CAT) through Hamlib's `rigctld`, spoken to over TCP.
//!
//! openft never links Hamlib: it starts `rigctld` for the chosen radio (or
//! uses one already running) and sends text commands. Only frequency and
//! mode are used; transmitting stays with VOX.

use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

mod ports;
pub use ports::{ports, Port};

/// Hamlib's model number for "a rigctld that is already running".
pub const NET_RIGCTL: u32 = 2;

#[derive(Debug, thiserror::Error)]
pub enum RigError {
    #[error("Hamlib (rigctld) is not installed")]
    NotInstalled,
    #[error("the radio did not answer: {0}")]
    NoAnswer(String),
    #[error("the radio refused the command (Hamlib {0})")]
    Refused(i32),
    #[error("{0}")]
    Io(#[from] std::io::Error),
}

static HAMLIB_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Where an installer put Hamlib's programs (the Windows installer carries
/// its own). Without it, or when a program is missing there, the system's
/// Hamlib on the PATH is used.
pub fn use_hamlib_dir(dir: PathBuf) {
    let _ = HAMLIB_DIR.set(dir);
}

/// A Hamlib program (`rigctld`, `rigctl`), ready to get its arguments.
pub fn hamlib(name: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program(HAMLIB_DIR.get().map(PathBuf::as_path), name));
    #[cfg(windows)]
    {
        // openft is a window app: without this every rigctld opens a console window
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// The program to run: the one in `dir` when it is there, else `name` from the PATH.
fn program(dir: Option<&Path>, name: &str) -> PathBuf {
    dir.map(|d| d.join(name).with_extension(std::env::consts::EXE_EXTENSION))
        .filter(|p| p.is_file())
        .unwrap_or_else(|| PathBuf::from(name))
}

/// A radio model Hamlib knows.
#[derive(Debug, Clone, PartialEq)]
pub struct Model {
    pub id: u32,
    pub maker: String,
    pub name: String,
}

/// Models listed by `rigctl -l`.
pub fn models() -> Result<Vec<Model>, RigError> {
    let out = hamlib("rigctl").arg("-l").output().map_err(not_installed)?;
    Ok(parse_models(&String::from_utf8_lossy(&out.stdout)))
}

fn not_installed(e: std::io::Error) -> RigError {
    if e.kind() == std::io::ErrorKind::NotFound {
        RigError::NotInstalled
    } else {
        RigError::Io(e)
    }
}

/// Parses `rigctl -l`: a header, then `id  maker  model  version  status  macro`
/// in fixed columns (makers and models may contain spaces).
pub fn parse_models(text: &str) -> Vec<Model> {
    let mut lines = text.lines();
    let Some(header) = lines.next() else {
        return Vec::new();
    };
    let col = |name: &str| header.find(name);
    let (Some(mfg), Some(model), Some(version)) = (col("Mfg"), col("Model"), col("Version")) else {
        return Vec::new();
    };
    lines
        .filter_map(|l| {
            let id = l.get(..mfg)?.trim().parse().ok()?;
            let maker = l.get(mfg..model)?.trim().to_string();
            let name = l.get(model..version)?.trim().to_string();
            Some(Model { id, maker, name })
        })
        .collect()
}

/// What rigctld is started with. RTS and DTR are held off: opening a serial
/// port raises both, and many interfaces (the Xiegu DE-19, home-made ones)
/// key the transmitter with one of them. openft keys only by CAT or VOX, so
/// a raised line would be a transmission nobody asked for and Stop cannot end.
fn rigctld_args(model: u32, device: &str, baud: u32, port: u16) -> Vec<String> {
    [
        "-m",
        &model.to_string(),
        "-r",
        device,
        "-s",
        &baud.to_string(),
        "-C",
        "rts_state=OFF,dtr_state=OFF",
        "-T",
        "127.0.0.1",
        "-t",
        &port.to_string(),
    ]
    .map(String::from)
    .to_vec()
}

/// A `rigctld` started by openft; stopped when dropped.
pub struct Rigctld {
    child: Child,
    port: u16,
}

impl Rigctld {
    /// Starts rigctld for radio `model` on serial `device` at `baud`, and
    /// waits until it accepts connections.
    pub fn start(model: u32, device: &str, baud: u32) -> Result<Rigctld, RigError> {
        let port = TcpListener::bind("127.0.0.1:0")?.local_addr()?.port();
        let child = hamlib("rigctld")
            .args(rigctld_args(model, device, baud, port))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(not_installed)?;
        let mut d = Rigctld { child, port };
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if TcpStream::connect(("127.0.0.1", port)).is_ok() {
                return Ok(d);
            }
            if let Some(status) = d.child.try_wait()? {
                let mut err = String::new();
                if let Some(mut e) = d.child.stderr.take() {
                    let _ = std::io::Read::read_to_string(&mut e, &mut err);
                }
                let why = err
                    .lines()
                    .rfind(|l| !l.trim().is_empty())
                    .unwrap_or("")
                    .trim();
                return Err(RigError::NoAnswer(if why.is_empty() {
                    format!("rigctld saiu ({status})")
                } else {
                    why.to_string()
                }));
            }
            if Instant::now() > deadline {
                return Err(RigError::NoAnswer("rigctld did not start in time".into()));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    /// The process id, to find it again after a crash.
    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    /// The TCP port it listens on.
    pub fn port(&self) -> u16 {
        self.port
    }

    /// Address to give [`Rig::connect`].
    pub fn addr(&self) -> String {
        format!("127.0.0.1:{}", self.port)
    }
}

impl Drop for Rigctld {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// A connection to rigctld.
pub struct Rig {
    reader: BufReader<TcpStream>,
    writer: TcpStream,
}

/// Longest wait for one answer: serial CAT at 4800 baud plus rigctld retries.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(3);

impl Rig {
    /// Connects to rigctld at `addr` ("host:port").
    pub fn connect(addr: &str) -> Result<Rig, RigError> {
        let sock = addr
            .to_socket_addrs()?
            .next()
            .ok_or_else(|| RigError::NoAnswer(format!("invalid address: {addr}")))?;
        let writer = TcpStream::connect_timeout(&sock, ANSWER_TIMEOUT).map_err(|e| {
            if e.kind() == std::io::ErrorKind::ConnectionRefused {
                RigError::NoAnswer(format!("no rigctld running at {addr}"))
            } else {
                RigError::Io(e)
            }
        })?;
        writer.set_read_timeout(Some(ANSWER_TIMEOUT))?;
        writer.set_nodelay(true)?;
        Ok(Rig {
            reader: BufReader::new(writer.try_clone()?),
            writer,
        })
    }

    fn line(&mut self) -> Result<String, RigError> {
        let mut s = String::new();
        match self.reader.read_line(&mut s) {
            Ok(0) => Err(RigError::NoAnswer("connection closed".into())),
            Ok(_) => Ok(s.trim().to_string()),
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                Err(RigError::NoAnswer("timed out".into()))
            }
            Err(e) => Err(e.into()),
        }
    }

    /// Sends `cmd` and reads `n` answer lines; "RPRT x" with x != 0 is an error.
    fn ask(&mut self, cmd: &str, n: usize) -> Result<Vec<String>, RigError> {
        self.writer.write_all(format!("{cmd}\n").as_bytes())?;
        let mut out = Vec::with_capacity(n);
        loop {
            if n > 0 && out.len() == n {
                return Ok(out);
            }
            let l = self.line()?;
            if let Some(code) = l.strip_prefix("RPRT ") {
                return match code.trim().parse::<i32>().unwrap_or(-1) {
                    0 if out.len() == n => Ok(out),
                    0 => Err(RigError::NoAnswer(format!("incomplete answer to {cmd}"))),
                    c => Err(RigError::Refused(c)),
                };
            }
            out.push(l);
        }
    }

    /// Dial frequency, Hz.
    pub fn frequency(&mut self) -> Result<u64, RigError> {
        let l = self.ask("f", 1)?;
        l[0].parse::<f64>()
            .map(|f| f.round() as u64)
            .map_err(|_| RigError::NoAnswer(format!("unexpected answer: {}", l[0])))
    }

    /// Tunes the radio to `hz`. Does not transmit.
    pub fn set_frequency(&mut self, hz: u64) -> Result<(), RigError> {
        self.ask(&format!("F {hz}"), 0).map(|_| ())
    }

    /// Keys (`true`) or unkeys (`false`) the transmitter through CAT.
    /// Only the transmit engine calls this, on a user's request to transmit.
    pub fn set_ptt(&mut self, on: bool) -> Result<(), RigError> {
        self.ask(if on { "T 1" } else { "T 0" }, 0).map(|_| ())
    }

    /// Whether the transmitter is keyed, as the radio reports it; `None` when
    /// the radio can't tell.
    pub fn ptt(&mut self) -> Result<Option<bool>, RigError> {
        match self.ask("t", 1) {
            Ok(l) => Ok(Some(l[0].trim() != "0")),
            Err(RigError::Refused(_)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// A meter or level ("RFPOWER_METER_WATTS", "SWR", "ALC"...), as Hamlib
    /// reports it; `None` when the radio or Hamlib can't read it.
    pub fn level(&mut self, name: &str) -> Result<Option<f32>, RigError> {
        match self.ask(&format!("l {name}"), 1) {
            Ok(l) => Ok(l[0].trim().parse().ok()),
            Err(RigError::Refused(_)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Sets a level ("RFPOWER" is 0–1 of the radio's maximum). Does not transmit.
    pub fn set_level(&mut self, name: &str, value: f32) -> Result<(), RigError> {
        self.ask(&format!("L {name} {value:.3}"), 0).map(|_| ())
    }

    /// Mode, e.g. "USB" or "PKTUSB".
    pub fn mode(&mut self) -> Result<String, RigError> {
        Ok(self.ask("m", 2)?.swap_remove(0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn rigctld_never_raises_rts_or_dtr() {
        let a = rigctld_args(3088, "/dev/ttyUSB0", 19200, 4532);
        let at = a.iter().position(|x| x == "-C").expect("a -C option");
        assert_eq!(a[at + 1], "rts_state=OFF,dtr_state=OFF");
        assert_eq!(a[..6], ["-m", "3088", "-r", "/dev/ttyUSB0", "-s", "19200"]);
    }

    #[test]
    fn a_bundled_hamlib_program_wins_over_the_path() {
        let dir = std::env::temp_dir().join(format!("openft-hamlib-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir
            .join("rigctld")
            .with_extension(std::env::consts::EXE_EXTENSION);
        std::fs::write(&exe, b"").unwrap();
        assert_eq!(program(Some(&dir), "rigctld"), exe);
        // missing there, or no folder at all: the system's, from the PATH
        assert_eq!(program(Some(&dir), "rigctl"), PathBuf::from("rigctl"));
        assert_eq!(program(None, "rigctld"), PathBuf::from("rigctld"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A fake rigctld: answers like the real one and records what it was told.
    fn fake(freq: u64) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            let (s, _) = listener.accept().unwrap();
            let mut w = s.try_clone().unwrap();
            let mut freq = freq;
            for line in BufReader::new(s).lines() {
                let line = line.unwrap();
                log.lock().unwrap().push(line.clone());
                let answer = match line.split_whitespace().collect::<Vec<_>>().as_slice() {
                    ["f"] => format!("{freq}\n"),
                    ["F", hz] if hz.parse::<u64>().is_ok() => {
                        freq = hz.parse().unwrap();
                        "RPRT 0\n".into()
                    }
                    ["m"] => "PKTUSB\n3000\n".into(),
                    ["T", "0" | "1"] => "RPRT 0\n".into(),
                    _ => "RPRT -11\n".into(),
                };
                w.write_all(answer.as_bytes()).unwrap();
            }
        });
        (addr, seen)
    }

    #[test]
    fn reads_and_sets_frequency_and_mode() {
        let (addr, seen) = fake(21_074_000);
        let mut rig = Rig::connect(&addr).unwrap();
        assert_eq!(rig.frequency().unwrap(), 21_074_000);
        assert_eq!(rig.mode().unwrap(), "PKTUSB");
        rig.set_frequency(7_074_000).unwrap();
        assert_eq!(rig.frequency().unwrap(), 7_074_000);
        assert_eq!(*seen.lock().unwrap(), ["f", "m", "F 7074000", "f"]);
    }

    #[test]
    fn keys_and_unkeys_the_transmitter() {
        let (addr, seen) = fake(21_074_000);
        let mut rig = Rig::connect(&addr).unwrap();
        rig.set_ptt(true).unwrap();
        rig.set_ptt(false).unwrap();
        assert_eq!(*seen.lock().unwrap(), ["T 1", "T 0"]);
    }

    #[test]
    fn refused_command_is_an_error() {
        let (addr, _) = fake(14_074_000);
        let mut rig = Rig::connect(&addr).unwrap();
        assert!(matches!(
            rig.ask("\\no_such_command", 0),
            Err(RigError::Refused(-11))
        ));
        // the connection is still usable afterwards
        assert_eq!(rig.frequency().unwrap(), 14_074_000);
    }

    #[test]
    fn parses_rigctl_model_list() {
        let text = " Rig #  Mfg                    Model                   Version         Status      Macro\n\
                    \x20     1  Hamlib                 Dummy                   20240709.0      Stable      RIG_MODEL_DUMMY\n\
                    \x20  3088  Xiegu                  G90                     20250107.11     Stable      RIG_MODEL_G90\n\
                    \x20  1035  Yaesu                  FT-991                  20241224.28     Stable      RIG_MODEL_FT991\n";
        let m = parse_models(text);
        assert_eq!(m.len(), 3);
        assert_eq!(
            m[1],
            Model {
                id: 3088,
                maker: "Xiegu".into(),
                name: "G90".into()
            }
        );
        assert_eq!(m[2].name, "FT-991");
    }

    #[test]
    fn nothing_listening_says_so() {
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let err = Rig::connect(&format!("127.0.0.1:{port}")).err().unwrap();
        assert_eq!(
            err.to_string(),
            format!("the radio did not answer: no rigctld running at 127.0.0.1:{port}")
        );
    }

    #[test]
    fn missing_rigctld_is_reported_plainly() {
        assert!(matches!(
            not_installed(std::io::ErrorKind::NotFound.into()),
            RigError::NotInstalled
        ));
    }
}
