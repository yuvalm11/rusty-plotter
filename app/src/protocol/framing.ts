// Packet framing, identical to crates/protocol/src/framing.rs:
// COBS(payload ++ crc16_le(payload)) ++ 0x00.

/** CRC-16/CCITT-FALSE: polynomial 0x1021, initial value 0xFFFF. */
export function crc16(data: Uint8Array): number {
  let crc = 0xffff;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

export function encodeFrame(payload: Uint8Array): Uint8Array {
  const crc = crc16(payload);
  const raw = new Uint8Array(payload.length + 2);
  raw.set(payload);
  raw[payload.length] = crc & 0xff;
  raw[payload.length + 1] = crc >> 8;

  const out = new Uint8Array(raw.length + Math.floor(raw.length / 254) + 2);
  let codeIndex = 0;
  let write = 1;
  let code = 1;
  for (const byte of raw) {
    if (byte === 0) {
      out[codeIndex] = code;
      codeIndex = write++;
      code = 1;
    } else {
      out[write++] = byte;
      code++;
      if (code === 0xff) {
        out[codeIndex] = code;
        codeIndex = write++;
        code = 1;
      }
    }
  }
  out[codeIndex] = code;
  out[write++] = 0;
  return out.subarray(0, write);
}

function cobsDecode(block: Uint8Array): Uint8Array | null {
  const out = new Uint8Array(block.length);
  let read = 0;
  let write = 0;
  while (read < block.length) {
    const code = block[read];
    if (code === 0 || read + code > block.length) return null;
    read++;
    for (let i = 1; i < code; i++) out[write++] = block[read++];
    if (code !== 0xff && read < block.length) out[write++] = 0;
  }
  return out.subarray(0, write);
}

/** Splits a byte stream into verified payloads. Corrupt frames are counted and skipped. */
export class FrameReader {
  private buffer = new Uint8Array(1024);
  private length = 0;
  errors = 0;

  push(chunk: Uint8Array): Uint8Array[] {
    const payloads: Uint8Array[] = [];
    for (const byte of chunk) {
      if (byte !== 0) {
        if (this.length < this.buffer.length) this.buffer[this.length] = byte;
        this.length++;
        continue;
      }
      const length = this.length;
      this.length = 0;
      if (length === 0) continue;
      if (length > this.buffer.length) {
        this.errors++;
        continue;
      }
      const decoded = cobsDecode(this.buffer.subarray(0, length));
      if (!decoded || decoded.length < 2) {
        this.errors++;
        continue;
      }
      const payload = decoded.slice(0, decoded.length - 2);
      const crc = decoded[decoded.length - 2] | (decoded[decoded.length - 1] << 8);
      if (crc16(payload) !== crc) {
        this.errors++;
        continue;
      }
      payloads.push(payload);
    }
    return payloads;
  }
}
