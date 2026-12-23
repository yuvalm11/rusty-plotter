# Board protocol

The app talks to each of the three boards over its own USB CDC-ACM serial port
(VID `0x1209`, PID `0x0001`). The firmware is built for one role — motor A,
motor B or pen — and reports it in `Info`. The Rust implementation is
`crates/protocol`; the app mirrors it in `app/src/protocol`. Both are tested
against the same vectors in [`protocol-vectors.txt`](protocol-vectors.txt).

## Framing

```
frame = COBS(payload ++ crc16_le(payload)) ++ 0x00
```

- CRC is CRC-16/CCITT-FALSE (poly `0x1021`, init `0xFFFF`), little-endian.
- A frame with a bad CRC is answered with `Nack(command=0, reason=BAD_CRC)`.
- `payload[0]` is the message id; all fields are little-endian.

## Timeline

Every board reads the 11-bit USB start-of-frame number. The host sends SOF to
all devices on the bus once per millisecond, so the frame number is a clock
shared by all three boards without any synchronisation traffic.

A motion is a stream of samples, one per frame. Sample `k` is the position at
the start of frame `start + k`, and the firmware interpolates linearly to
sample `k + 1` during the frame (every 50 µs on the motor boards, 250 µs on
the pen board). All three boards receive `Start` with the same frame number,
so they follow one timeline.

The host plans everything: acceleration, cornering, pen timing and speed
changes are all baked into the samples. The boards only buffer, interpolate
and drive outputs.

## Commands (app → board)

| id     | name           | body                                                                     |
| ------ | -------------- | ------------------------------------------------------------------------ |
| `0x01` | Hello          | —                                                                        |
| `0x02` | GetStatus      | —                                                                        |
| `0x10` | Samples        | `first: u32`, `count: u8` (≤ 64), `count × i32`                          |
| `0x11` | Start          | `frame: u16` (11-bit frame number to play sample 0 at)                   |
| `0x12` | Finish         | — (no more samples; stop cleanly after the last one)                     |
| `0x13` | Halt           | — (stop now, hold position, drop the stream, clear faults)               |
| `0x20` | SetPosition    | `position: i32` (redefine current position; idle only)                   |
| `0x21` | SetCurrent     | `amplitude: u16` (0 = coils off … 1024 = full scale; motor boards)       |
| `0x22` | SetLimitHalt   | `enabled: u8` (fault with `Limit` if the switch trips while running)     |
| `0x30` | SetPen         | `down: u8` (move the pen now; not while armed/running; pen board)        |
| `0x31` | PenConfig      | `stop_us, raise_us, lower_us, lower_ms, raise_timeout_ms: u16`           |
| `0x7F` | Bootloader     | — (reboot into the RP2040 USB mass-storage bootloader)                   |

Sample values are absolute motor positions in phase counts (102 400 per
revolution) on the motor boards, and 0 (up) or 1 (down) on the pen board.

A stream starts with `Samples { first: 0 }` while the board is idle. Further
samples must continue at exactly `received` and fit in `free`; consecutive
samples (and the first sample relative to the current position) may differ
by at most 4096 counts. A violation faults the board instead of moving.

## Reports (board → app)

| id     | name   | body                                                                                          |
| ------ | ------ | --------------------------------------------------------------------------------------------- |
| `0x81` | Info   | `protocol: u8` (1), `role: u8` (1 A, 2 B, 3 pen), `firmware: [u8; 2]`, `capacity: u16`        |
| `0x82` | Status | `state: u8`, `fault: u8`, `frame: u16`, `cursor: u32`, `received: u32`, `position: i32`, `free: u16`, `flags: u8`, pad `u8` |
| `0x83` | Nack   | `command: u8`, `reason: u8`                                                                   |

Boards send `Status` every 20 ms without being asked, plus in reply to
`GetStatus`. Commands that succeed are not acknowledged individually; the
next status shows their effect. `Hello` is answered with `Info`.

- **state:** 0 idle, 1 armed (waiting for the start frame), 2 running,
  3 faulted.
- **fault:** 1 underrun (playback caught up with the stream), 2 out of order,
  3 overflow, 4 jump, 5 late start (start frame already passed), 6 limit
  switch, 7 pen raise timeout.
- **flags:** bit 0 switch active (limit switch or pen-up switch), bit 1
  limit-halt armed, bit 2 pen moving, bit 3 coils energised.
- **Nack reasons:** 1 busy (wrong state), 2 malformed, 3 unsupported on this
  board, 4 late start, 5 bad CRC.

## Streaming

The app's `StreamRunner` does this for every motion, including jogs and
homing:

1. `Halt` all boards and wait until they are idle.
2. Preload 300 samples to each board.
3. Read the current frame from motor A and send `Start` with frame + 120 to
   all three boards.
4. On every status, top each board up to 400 samples ahead of the slowest
   board's cursor, and send `Finish` once the plan is exhausted.
5. Treat any fault as the end of the run. If a board is silent for 600 ms,
   halt everything.

Pausing and speed changes happen on the host by warping trajectory time, so
the pen slows down along its path rather than stopping abruptly.
