//! Packet framing: `COBS(payload ++ crc16_le(payload)) ++ 0x00`.
//!
//! COBS removes every zero byte from the encoded packet, so a zero always
//! marks the end of a packet and a receiver can resynchronise after noise or
//! a dropped byte by waiting for the next zero.

/// CRC-16/CCITT-FALSE: polynomial 0x1021, initial value 0xFFFF.
pub fn crc16(data: &[u8]) -> u16 {
    let mut crc: u16 = 0xFFFF;
    for &byte in data {
        crc ^= u16::from(byte) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 {
                (crc << 1) ^ 0x1021
            } else {
                crc << 1
            };
        }
    }
    crc
}

/// Worst-case encoded size of a payload, including CRC and delimiter.
pub const fn max_frame_len(payload_len: usize) -> usize {
    let raw = payload_len + 2;
    raw + raw / 254 + 2
}

/// Encode `payload` into `out` as one complete frame. Returns the frame
/// length, or `None` if `out` is too small.
pub fn encode_frame(payload: &[u8], out: &mut [u8]) -> Option<usize> {
    if out.len() < max_frame_len(payload.len()) {
        return None;
    }
    let crc = crc16(payload).to_le_bytes();
    let mut code_index = 0;
    let mut write = 1;
    let mut code: u8 = 1;
    for &byte in payload.iter().chain(crc.iter()) {
        if byte == 0 {
            out[code_index] = code;
            code_index = write;
            write += 1;
            code = 1;
        } else {
            out[write] = byte;
            write += 1;
            code += 1;
            if code == 0xFF {
                out[code_index] = code;
                code_index = write;
                write += 1;
                code = 1;
            }
        }
    }
    out[code_index] = code;
    out[write] = 0;
    Some(write + 1)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FrameError {
    /// The frame did not fit in the receive buffer.
    TooLong,
    /// Invalid COBS encoding or a frame shorter than its CRC.
    Malformed,
    BadCrc,
}

/// Decode a COBS block (without the trailing zero) in place. Returns the
/// decoded length.
fn cobs_decode_in_place(buf: &mut [u8]) -> Result<usize, FrameError> {
    let mut read = 0;
    let mut write = 0;
    while read < buf.len() {
        let code = buf[read];
        if code == 0 || read + code as usize > buf.len() {
            return Err(FrameError::Malformed);
        }
        read += 1;
        for _ in 1..code {
            buf[write] = buf[read];
            write += 1;
            read += 1;
        }
        if code != 0xFF && read < buf.len() {
            buf[write] = 0;
            write += 1;
        }
    }
    Ok(write)
}

/// Accumulates bytes from a stream and yields verified payloads.
pub struct FrameReader<const N: usize> {
    buf: [u8; N],
    len: usize,
    overflow: bool,
}

impl<const N: usize> FrameReader<N> {
    pub const fn new() -> Self {
        Self {
            buf: [0; N],
            len: 0,
            overflow: false,
        }
    }

    /// Feed one byte. Returns a result whenever a frame delimiter arrives.
    pub fn push(&mut self, byte: u8) -> Option<Result<&[u8], FrameError>> {
        if byte != 0 {
            if self.len < N {
                self.buf[self.len] = byte;
                self.len += 1;
            } else {
                self.overflow = true;
            }
            return None;
        }
        let len = core::mem::take(&mut self.len);
        if core::mem::take(&mut self.overflow) {
            return Some(Err(FrameError::TooLong));
        }
        if len == 0 {
            return None;
        }
        Some(self.finish(len))
    }

    fn finish(&mut self, len: usize) -> Result<&[u8], FrameError> {
        let decoded = cobs_decode_in_place(&mut self.buf[..len])?;
        if decoded < 2 {
            return Err(FrameError::Malformed);
        }
        let (payload, crc) = self.buf[..decoded].split_at(decoded - 2);
        if crc16(payload).to_le_bytes() != [crc[0], crc[1]] {
            return Err(FrameError::BadCrc);
        }
        Ok(payload)
    }
}

impl<const N: usize> Default for FrameReader<N> {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roundtrip(payload: &[u8]) {
        let mut frame = [0u8; 600];
        let n = encode_frame(payload, &mut frame).unwrap();
        assert_eq!(frame[n - 1], 0);
        assert!(frame[..n - 1].iter().all(|b| *b != 0));
        let mut reader = FrameReader::<600>::new();
        for &byte in &frame[..n - 1] {
            assert!(reader.push(byte).is_none());
        }
        assert_eq!(reader.push(0).unwrap().unwrap(), payload);
    }

    #[test]
    fn crc_matches_the_standard_check_value() {
        assert_eq!(crc16(b"123456789"), 0x29B1);
    }

    #[test]
    fn frames_roundtrip() {
        roundtrip(&[]);
        roundtrip(&[0]);
        roundtrip(&[1, 0, 2, 0, 0, 3]);
        let long: [u8; 520] = core::array::from_fn(|i| (i % 7) as u8);
        roundtrip(&long);
        let no_zeros: [u8; 300] = core::array::from_fn(|i| (i % 255 + 1) as u8);
        roundtrip(&no_zeros);
    }

    #[test]
    fn corrupt_frames_are_rejected_and_the_reader_resynchronises() {
        let mut frame = [0u8; 32];
        let n = encode_frame(&[1, 2, 3], &mut frame).unwrap();
        frame[2] ^= 0x40;
        let mut reader = FrameReader::<32>::new();
        let mut results = frame[..n].iter().filter_map(|b| reader.push(*b).map(|r| r.map(|_| ())));
        assert_eq!(results.next(), Some(Err(FrameError::BadCrc)));

        let n = encode_frame(&[9], &mut frame).unwrap();
        let result = frame[..n].iter().find_map(|b| reader.push(*b).map(|r| r.map(|p| p.to_vec())));
        assert_eq!(result, Some(Ok(vec![9])));
    }

    #[test]
    fn oversized_frames_report_too_long() {
        let mut reader = FrameReader::<4>::new();
        for byte in 1..=10 {
            assert!(reader.push(byte).is_none());
        }
        assert_eq!(reader.push(0).map(|r| r.map(|_| ())), Some(Err(FrameError::TooLong)));
    }
}
