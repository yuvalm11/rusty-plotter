# rusty-plotter

Rust firmware and a browser app for a V-plotter with two steppers and a pen servo,
each driven by its own Seeed XIAO RP2040 board.

The app does all the thinking: it parses drawings, plans the motion with
look-ahead, and streams motor positions at 1 kHz. The firmware is deliberately
small. It buffers the stream, starts on an agreed USB frame number, interpolates
between samples, and drives the coils or the servo. The three boards stay in step
because they all read the same USB start-of-frame counter from the host.

```
app/                 Browser app (Vite + React + TypeScript, Web Serial)
crates/protocol      Wire format shared with the app (no_std)
crates/motion-core   Stream playback, frame clock, pen state machine, sine LUT (no_std)
firmware/            Embassy firmware: stepper (motor-a, motor-b) and pen binaries
docs/protocol.md     Protocol description; protocol-vectors.txt is shared by both test suites
```

## App

Needs Node 22 or newer and a Chromium-based browser (Chrome or Edge) for Web Serial.

```sh
cd app
npm install
npm run dev      # http://localhost:5173
npm test
npm run build    # static site in app/dist
```

- **Connect board…** asks for one serial port at a time; do it three times.
  Ports you've already granted reconnect automatically on reload.
- **Simulator** runs the whole app against simulated boards, so you can try
  it with no hardware.
- **Home** seeks both limit switches and sets the absolute position. Without
  switches, jog the pen to the home position and use "mark as homed".
- **Drawing:** open an SVG or image (raster images are traced), load the
  calibration pattern, or generate an image from a text prompt. Prompts use
  the OpenAI API; the key is kept in this browser's localStorage. Size,
  margin and rotation update the preview, the statistics and the time
  estimate live.
- **Plot:** Space pauses (the pen decelerates along its path), Escape stops
  and lifts the pen, and the speed slider takes effect within about a second.
- **Jog:** arrow keys jog (Shift multiplies the step by 5), and
  double-clicking the preview moves the pen there.
- **Settings** (⚙) holds speeds, accelerations, pen timings and servo pulses,
  machine geometry, paper size, axis flips and motor reversal. Settings are
  saved in localStorage.

## Firmware

```sh
rustup target add thumbv6m-none-eabi
cargo install elf2uf2-rs

cd firmware
cargo build --release
```

To flash a board, hold BOOT while plugging it in. It shows up as a USB drive.
Then run one of:

```sh
cargo run --release --bin motor-a
cargo run --release --bin motor-b
cargo run --release --bin pen
```

Boards already running this firmware don't need the BOOT button: Settings →
**Update firmware…** in the app reboots every connected board into the
bootloader.

### Wiring (unchanged from prompter-plotter)

| Board  | Signal                     | XIAO pin         |
| ------ | -------------------------- | ---------------- |
| Motors | A4950 AIN1 / AIN2          | GPIO6 / GPIO7    |
|        | A4950 BIN1 / BIN2          | GPIO28 / GPIO4   |
|        | VREF PWM coil A / coil B   | GPIO27 / GPIO29  |
|        | Limit switch (high = hit)  | GPIO26, pull-up  |
| Pen    | Continuous servo signal    | GPIO3 (D10)      |
|        | Pen-up switch (low = up)   | GPIO26, pull-up  |

## Tests

```sh
cargo test && cargo clippy --all-targets      # host crates
(cd firmware && cargo clippy --release)       # firmware
(cd app && npm test)
```

If you change the wire format on purpose, regenerate the shared vectors with
`UPDATE_VECTORS=1 cargo test -p protocol` and commit the updated file.

## Things to check on the real machine

- **Frame alignment.** Start a long straight move and confirm that both
  motors (and the pen) start together. They should, because they share the
  host's SOF counter, but this has not been measured on hardware.
- **Servo pulses.** The pulse widths (1472 µs stop, 1368 µs raise, 1523 µs
  lower) were taken from the old firmware. Tune them under Settings.
- **V-arm geometry.** The kinematics use `sin(25°)` for the vertical scale,
  as the old Python code did, but its homing used `tan(25°)`. Plot the
  calibration square and adjust the V-arm angle until it measures
  100 × 100 mm.
- **Orientation.** On the calibration pattern the "F" must read correctly
  and the arrow must point to the top of the page. If either is mirrored,
  toggle Flip X or Flip Y. If a motor runs the wrong way, use Reverse motor.
