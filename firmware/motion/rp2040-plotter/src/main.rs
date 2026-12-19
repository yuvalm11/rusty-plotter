#![no_std]
#![no_main]

use a4950_driver::{to_dual_coil_pins, IdleMode};
use cortex_m_rt::entry;
use motion_core::{phase_output, SegmentQueue};
use panic_halt as _;

#[entry]
fn main() -> ! {
    let queue: SegmentQueue<32> = SegmentQueue::new();
    let mut current_counts: i32 = 0;

    // TODO: Initialize rp2040-hal clocks, SIO pins, PWM slices for AIN1/AIN2 & BIN1/BIN2,
    // and the periodic timer/alarm for the motion tick loop.
    loop {
        let pins = match queue.peek() {
            Some(seg) => {
                current_counts = seg.target_phase;
                to_dual_coil_pins(
                    Some(phase_output(current_counts, seg.amplitude)),
                    IdleMode::Coast,
                )
            }
            None => {
                let _ = current_counts;
                to_dual_coil_pins(None, IdleMode::Coast)
            }
        };

        // TODO: Apply `pins.coil_a` and `pins.coil_b` to RP2040 PWM channels / GPIO levels.
        let _ = pins;
        cortex_m::asm::nop();
    }
}
