#![cfg_attr(not(test), no_std)]

//! Wire protocol between the plotter app and its boards.
//!
//! Every message is one frame (see [`framing`]) whose payload starts with a
//! one-byte message id followed by little-endian fields. `docs/protocol.md`
//! describes the same format for the app side.

pub mod framing;

pub use framing::{crc16, encode_frame, max_frame_len, FrameError, FrameReader};

pub const PROTOCOL_VERSION: u8 = 1;

/// Largest number of samples in one [`Command::Samples`] message.
pub const MAX_SAMPLES_PER_MESSAGE: usize = 64;

/// Largest payload of any message.
pub const MAX_PAYLOAD: usize = 6 + 4 * MAX_SAMPLES_PER_MESSAGE;

/// Which part of the machine a board drives. Fixed at build time.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Role {
    MotorA = 1,
    MotorB = 2,
    Pen = 3,
}

impl Role {
    pub fn from_u8(value: u8) -> Option<Self> {
        match value {
            1 => Some(Role::MotorA),
            2 => Some(Role::MotorB),
            3 => Some(Role::Pen),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Role::MotorA => "motor_a",
            Role::MotorB => "motor_b",
            Role::Pen => "pen",
        }
    }
}

mod id {
    pub const HELLO: u8 = 0x01;
    pub const GET_STATUS: u8 = 0x02;
    pub const SAMPLES: u8 = 0x10;
    pub const START: u8 = 0x11;
    pub const FINISH: u8 = 0x12;
    pub const HALT: u8 = 0x13;
    pub const SET_POSITION: u8 = 0x20;
    pub const SET_CURRENT: u8 = 0x21;
    pub const SET_LIMIT_HALT: u8 = 0x22;
    pub const SET_PEN: u8 = 0x30;
    pub const PEN_CONFIG: u8 = 0x31;
    pub const BOOTLOADER: u8 = 0x7F;

    pub const INFO: u8 = 0x81;
    pub const STATUS: u8 = 0x82;
    pub const NACK: u8 = 0x83;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DecodeError {
    Empty,
    UnknownMessage(u8),
    /// The payload length does not match the message.
    BadLength(u8),
}

/// Messages from the app to a board.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Command<'a> {
    /// Ask for [`Report::Info`].
    Hello,
    /// Ask for an immediate [`Report::Status`].
    GetStatus,
    /// Positions for consecutive frames, starting at stream index `first`.
    Samples { first: u32, data: Samples<'a> },
    /// Start playing the buffered stream when the host frame number equals
    /// `frame` (11 bits).
    Start { frame: u16 },
    /// No more samples follow in this stream.
    Finish,
    /// Stop now, hold position, drop the stream, clear faults.
    Halt,
    /// Redefine the current position without moving.
    SetPosition { position: i32 },
    /// Coil current, 0 (motor off) to 1024 (full scale).
    SetCurrent { amplitude: u16 },
    /// Fault with [`motion_fault::LIMIT`] when the limit switch trips during
    /// playback.
    SetLimitHalt { enabled: bool },
    /// Move the pen right away. Only while no stream is playing.
    SetPen { down: bool },
    PenConfig(PenTiming),
    /// Reboot into the RP2040 USB bootloader for flashing.
    Bootloader,
}

/// Servo pulse widths and timings, mirrored by `motion_core::PenConfig`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PenTiming {
    pub stop_us: u16,
    pub raise_us: u16,
    pub lower_us: u16,
    pub lower_ms: u16,
    pub raise_timeout_ms: u16,
}

/// Little-endian `i32` samples borrowed from a payload.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Samples<'a>(&'a [u8]);

impl<'a> Samples<'a> {
    pub fn len(&self) -> usize {
        self.0.len() / 4
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn iter(&self) -> impl Iterator<Item = i32> + 'a {
        self.0.as_chunks::<4>().0.iter().map(|c| i32::from_le_bytes(*c))
    }

    /// Copy into `out`, returning the filled prefix.
    pub fn copy_to<'b>(&self, out: &'b mut [i32; MAX_SAMPLES_PER_MESSAGE]) -> &'b [i32] {
        let mut n = 0;
        for (slot, value) in out.iter_mut().zip(self.iter()) {
            *slot = value;
            n += 1;
        }
        &out[..n]
    }
}

/// Machine state codes used in [`Status::state`].
pub mod state {
    pub const IDLE: u8 = 0;
    pub const ARMED: u8 = 1;
    pub const RUNNING: u8 = 2;
    pub const FAULTED: u8 = 3;
}

/// Fault codes used in [`Status::fault`]; mirrors `motion_core::Fault`.
pub mod motion_fault {
    pub const NONE: u8 = 0;
    pub const UNDERRUN: u8 = 1;
    pub const OUT_OF_ORDER: u8 = 2;
    pub const OVERFLOW: u8 = 3;
    pub const JUMP: u8 = 4;
    pub const LATE_START: u8 = 5;
    pub const LIMIT: u8 = 6;
    pub const PEN_TIMEOUT: u8 = 7;
}

/// Bits of [`Status::flags`].
pub mod flags {
    /// Limit switch (motor boards) or pen-up switch (pen board) is active.
    pub const SWITCH: u8 = 1 << 0;
    pub const LIMIT_HALT: u8 = 1 << 1;
    /// The pen servo is moving.
    pub const PEN_MOVING: u8 = 1 << 2;
    /// Coils are energised.
    pub const ENABLED: u8 = 1 << 3;
}

/// Reasons in [`Report::Nack`].
pub mod nack {
    pub const BUSY: u8 = 1;
    pub const MALFORMED: u8 = 2;
    pub const UNSUPPORTED: u8 = 3;
    pub const LATE_START: u8 = 4;
    pub const BAD_CRC: u8 = 5;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Status {
    pub state: u8,
    pub fault: u8,
    /// Host frame number (11 bits) when the status was taken.
    pub frame: u16,
    /// Stream index being played.
    pub cursor: u32,
    /// Next stream index the board expects.
    pub received: u32,
    /// Motor position in phase counts, or 0/1 for the pen.
    pub position: i32,
    /// Samples that still fit in the buffer.
    pub free: u16,
    pub flags: u8,
}

/// Messages from a board to the app.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Report {
    Info {
        protocol: u8,
        role: u8,
        firmware: [u8; 2],
        capacity: u16,
    },
    Status(Status),
    /// A command was rejected.
    Nack { command: u8, reason: u8 },
}

struct Writer<'a> {
    out: &'a mut [u8],
    len: usize,
}

impl<'a> Writer<'a> {
    fn new(out: &'a mut [u8]) -> Self {
        Self { out, len: 0 }
    }
    fn bytes(&mut self, bytes: &[u8]) -> &mut Self {
        self.out[self.len..self.len + bytes.len()].copy_from_slice(bytes);
        self.len += bytes.len();
        self
    }
    fn u8(&mut self, v: u8) -> &mut Self {
        self.bytes(&[v])
    }
    fn u16(&mut self, v: u16) -> &mut Self {
        self.bytes(&v.to_le_bytes())
    }
    fn u32(&mut self, v: u32) -> &mut Self {
        self.bytes(&v.to_le_bytes())
    }
    fn i32(&mut self, v: i32) -> &mut Self {
        self.bytes(&v.to_le_bytes())
    }
}

struct Reader<'a> {
    data: &'a [u8],
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> &'a [u8] {
        let (head, tail) = self.data.split_at(n);
        self.data = tail;
        head
    }
    fn u8(&mut self) -> u8 {
        self.take(1)[0]
    }
    fn u16(&mut self) -> u16 {
        let b = self.take(2);
        u16::from_le_bytes([b[0], b[1]])
    }
    fn u32(&mut self) -> u32 {
        let b = self.take(4);
        u32::from_le_bytes([b[0], b[1], b[2], b[3]])
    }
    fn i32(&mut self) -> i32 {
        self.u32() as i32
    }
}

fn expect_len(id: u8, body: &[u8], len: usize) -> Result<Reader<'_>, DecodeError> {
    if body.len() == len {
        Ok(Reader { data: body })
    } else {
        Err(DecodeError::BadLength(id))
    }
}

impl<'a> Command<'a> {
    pub fn decode(payload: &'a [u8]) -> Result<Self, DecodeError> {
        let (&message, body) = payload.split_first().ok_or(DecodeError::Empty)?;
        Ok(match message {
            id::HELLO => {
                expect_len(message, body, 0)?;
                Command::Hello
            }
            id::GET_STATUS => {
                expect_len(message, body, 0)?;
                Command::GetStatus
            }
            id::SAMPLES => {
                let count = *body.get(4).ok_or(DecodeError::BadLength(message))? as usize;
                if count > MAX_SAMPLES_PER_MESSAGE {
                    return Err(DecodeError::BadLength(message));
                }
                let mut r = expect_len(message, body, 5 + 4 * count)?;
                let first = r.u32();
                r.u8();
                Command::Samples {
                    first,
                    data: Samples(r.data),
                }
            }
            id::START => Command::Start {
                frame: expect_len(message, body, 2)?.u16(),
            },
            id::FINISH => {
                expect_len(message, body, 0)?;
                Command::Finish
            }
            id::HALT => {
                expect_len(message, body, 0)?;
                Command::Halt
            }
            id::SET_POSITION => Command::SetPosition {
                position: expect_len(message, body, 4)?.i32(),
            },
            id::SET_CURRENT => Command::SetCurrent {
                amplitude: expect_len(message, body, 2)?.u16(),
            },
            id::SET_LIMIT_HALT => Command::SetLimitHalt {
                enabled: expect_len(message, body, 1)?.u8() != 0,
            },
            id::SET_PEN => Command::SetPen {
                down: expect_len(message, body, 1)?.u8() != 0,
            },
            id::PEN_CONFIG => {
                let mut r = expect_len(message, body, 10)?;
                Command::PenConfig(PenTiming {
                    stop_us: r.u16(),
                    raise_us: r.u16(),
                    lower_us: r.u16(),
                    lower_ms: r.u16(),
                    raise_timeout_ms: r.u16(),
                })
            }
            id::BOOTLOADER => {
                expect_len(message, body, 0)?;
                Command::Bootloader
            }
            other => return Err(DecodeError::UnknownMessage(other)),
        })
    }

    /// Message id, for [`Report::Nack`].
    pub fn id(&self) -> u8 {
        match self {
            Command::Hello => id::HELLO,
            Command::GetStatus => id::GET_STATUS,
            Command::Samples { .. } => id::SAMPLES,
            Command::Start { .. } => id::START,
            Command::Finish => id::FINISH,
            Command::Halt => id::HALT,
            Command::SetPosition { .. } => id::SET_POSITION,
            Command::SetCurrent { .. } => id::SET_CURRENT,
            Command::SetLimitHalt { .. } => id::SET_LIMIT_HALT,
            Command::SetPen { .. } => id::SET_PEN,
            Command::PenConfig(_) => id::PEN_CONFIG,
            Command::Bootloader => id::BOOTLOADER,
        }
    }

    /// Encode into `out` (at least [`MAX_PAYLOAD`] bytes). Returns the length.
    pub fn encode(&self, out: &mut [u8]) -> usize {
        let mut w = Writer::new(out);
        w.u8(self.id());
        match *self {
            Command::Samples { first, data } => {
                w.u32(first).u8(data.len() as u8).bytes(data.0);
            }
            Command::Start { frame } => {
                w.u16(frame);
            }
            Command::SetPosition { position } => {
                w.i32(position);
            }
            Command::SetCurrent { amplitude } => {
                w.u16(amplitude);
            }
            Command::SetLimitHalt { enabled } => {
                w.u8(enabled as u8);
            }
            Command::SetPen { down } => {
                w.u8(down as u8);
            }
            Command::PenConfig(t) => {
                w.u16(t.stop_us)
                    .u16(t.raise_us)
                    .u16(t.lower_us)
                    .u16(t.lower_ms)
                    .u16(t.raise_timeout_ms);
            }
            Command::Hello
            | Command::GetStatus
            | Command::Finish
            | Command::Halt
            | Command::Bootloader => {}
        }
        w.len
    }
}

impl<'a> Samples<'a> {
    /// Wrap raw little-endian sample bytes (length must be a multiple of 4).
    pub fn from_bytes(bytes: &'a [u8]) -> Self {
        Samples(&bytes[..bytes.len() / 4 * 4])
    }
}

impl Report {
    pub fn decode(payload: &[u8]) -> Result<Self, DecodeError> {
        let (&message, body) = payload.split_first().ok_or(DecodeError::Empty)?;
        Ok(match message {
            id::INFO => {
                let mut r = expect_len(message, body, 6)?;
                Report::Info {
                    protocol: r.u8(),
                    role: r.u8(),
                    firmware: [r.u8(), r.u8()],
                    capacity: r.u16(),
                }
            }
            id::STATUS => {
                let mut r = expect_len(message, body, 20)?;
                Report::Status(Status {
                    state: r.u8(),
                    fault: r.u8(),
                    frame: r.u16(),
                    cursor: r.u32(),
                    received: r.u32(),
                    position: r.i32(),
                    free: r.u16(),
                    flags: r.u8(),
                })
            }
            id::NACK => {
                let mut r = expect_len(message, body, 2)?;
                Report::Nack {
                    command: r.u8(),
                    reason: r.u8(),
                }
            }
            other => return Err(DecodeError::UnknownMessage(other)),
        })
    }

    /// Encode into `out` (at least 32 bytes). Returns the length.
    pub fn encode(&self, out: &mut [u8]) -> usize {
        let mut w = Writer::new(out);
        match *self {
            Report::Info {
                protocol,
                role,
                firmware,
                capacity,
            } => {
                w.u8(id::INFO)
                    .u8(protocol)
                    .u8(role)
                    .bytes(&firmware)
                    .u16(capacity);
            }
            Report::Status(s) => {
                w.u8(id::STATUS)
                    .u8(s.state)
                    .u8(s.fault)
                    .u16(s.frame)
                    .u32(s.cursor)
                    .u32(s.received)
                    .i32(s.position)
                    .u16(s.free)
                    .u8(s.flags)
                    .u8(0);
            }
            Report::Nack { command, reason } => {
                w.u8(id::NACK).u8(command).u8(reason);
            }
        }
        w.len
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn frame_hex(payload: &[u8]) -> String {
        let mut out = [0u8; 400];
        let n = encode_frame(payload, &mut out).unwrap();
        hex(&out[..n])
    }

    /// The vectors file is shared with the app's protocol tests.
    #[test]
    fn encodings_match_the_shared_test_vectors() {
        let sample_bytes: Vec<u8> = [0i32, 1, -1, 1_000_000]
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .collect();
        let commands = [
            ("hello", Command::Hello),
            ("get_status", Command::GetStatus),
            (
                "samples",
                Command::Samples {
                    first: 300,
                    data: Samples::from_bytes(&sample_bytes),
                },
            ),
            ("start", Command::Start { frame: 2047 }),
            ("finish", Command::Finish),
            ("halt", Command::Halt),
            ("set_position", Command::SetPosition { position: -102_400 }),
            ("set_current", Command::SetCurrent { amplitude: 512 }),
            ("set_limit_halt", Command::SetLimitHalt { enabled: true }),
            ("set_pen", Command::SetPen { down: true }),
            (
                "pen_config",
                Command::PenConfig(PenTiming {
                    stop_us: 1472,
                    raise_us: 1368,
                    lower_us: 1523,
                    lower_ms: 400,
                    raise_timeout_ms: 1500,
                }),
            ),
            ("bootloader", Command::Bootloader),
        ];
        let reports = [
            (
                "info",
                Report::Info {
                    protocol: PROTOCOL_VERSION,
                    role: Role::MotorB as u8,
                    firmware: [0, 1],
                    capacity: 1024,
                },
            ),
            (
                "status",
                Report::Status(Status {
                    state: state::RUNNING,
                    fault: motion_fault::NONE,
                    frame: 1234,
                    cursor: 70_000,
                    received: 70_250,
                    position: -5000,
                    free: 774,
                    flags: flags::ENABLED | flags::SWITCH,
                }),
            ),
            (
                "nack",
                Report::Nack {
                    command: 0x11,
                    reason: nack::LATE_START,
                },
            ),
        ];

        let mut actual = String::new();
        let mut payload = [0u8; MAX_PAYLOAD];
        for (name, command) in commands {
            let n = command.encode(&mut payload);
            assert_eq!(Command::decode(&payload[..n]), Ok(command));
            actual += &format!("{name} {}\n", frame_hex(&payload[..n]));
        }
        for (name, report) in reports {
            let n = report.encode(&mut payload);
            assert_eq!(Report::decode(&payload[..n]), Ok(report));
            actual += &format!("{name} {}\n", frame_hex(&payload[..n]));
        }

        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../docs/protocol-vectors.txt");
        if std::env::var_os("UPDATE_VECTORS").is_some() {
            std::fs::write(path, &actual).unwrap();
        }
        let expected = std::fs::read_to_string(path).unwrap();
        assert_eq!(actual, expected, "rerun with UPDATE_VECTORS=1 if the change is intended");
    }

    #[test]
    fn malformed_payloads_are_rejected() {
        assert_eq!(Command::decode(&[]), Err(DecodeError::Empty));
        assert_eq!(Command::decode(&[0x55]), Err(DecodeError::UnknownMessage(0x55)));
        assert_eq!(Command::decode(&[0x11, 1]), Err(DecodeError::BadLength(0x11)));
        assert_eq!(
            Command::decode(&[0x10, 0, 0, 0, 0, 2, 1, 2, 3, 4]),
            Err(DecodeError::BadLength(0x10))
        );
        assert_eq!(
            Command::decode(&[0x10, 0, 0, 0, 0, 65]),
            Err(DecodeError::BadLength(0x10))
        );
    }

    #[test]
    fn samples_decode_in_order() {
        let mut payload = [0u8; MAX_PAYLOAD];
        let bytes: Vec<u8> = [7i32, -8].iter().flat_map(|v| v.to_le_bytes()).collect();
        let n = Command::Samples {
            first: 1,
            data: Samples::from_bytes(&bytes),
        }
        .encode(&mut payload);
        let Ok(Command::Samples { first, data }) = Command::decode(&payload[..n]) else {
            panic!()
        };
        assert_eq!(first, 1);
        let mut out = [0; MAX_SAMPLES_PER_MESSAGE];
        assert_eq!(data.copy_to(&mut out), &[7, -8]);
    }
}
