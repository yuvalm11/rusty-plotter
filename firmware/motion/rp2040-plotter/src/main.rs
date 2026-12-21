#![no_std]
#![no_main]

use a4950_driver::{to_dual_coil_pins, IdleMode};
use cortex_m_rt::entry;
use motion_core::{SegmentQueue};
use panic_halt as _;
use rp2040_hal as hal;
use hal::pac;
use hal::prelude::*;
use hal::sio::Sio;
use hal::timer::Timer;
use hal::clocks::init_clocks_and_plls;

// XIAO RP2040 GPIO/PWM slice assignments (provisional)
const AIN1_PIN: u8 = 13; // PWM0
const AIN2_PIN: u8 = 14; // PWM1
const BIN1_PIN: u8 = 15; // PWM2
const BIN2_PIN: u8 = 16; // PWM3

#[entry]
fn main() -> ! {
    let mut pac = pac::Peripherals::take().unwrap();
    let mut watchdog = pac::WATCHDOG;
    let clocks = init_clocks_and_plls(12_000_000, &pac::SYST, &mut watchdog);
    let sio = Sio::new(pac.SIO);
    let mut timer = Timer::new(pac.TIMER, &sio, &clocks);

    // Initialize PWM channels
    let mut pwm0 = hal::pwm::Pwm0::new(pac.PWM0, &sio, &clocks);
    let mut pwm1 = hal::pwm::Pwm1::new(pac.PWM1, &sio, &clocks);
    let mut pwm2 = hal::pwm::Pwm2::new(pac.PWM2, &sio, &clocks);
    let mut pwm3 = hal::pwm::Pwm3::new(pac.PWM3, &sio, &clocks);

    // Initialize the queue
    let mut queue = SegmentQueue::new();

    loop {
        // Check timer for 1ms intervals
        if timer.tick() {
            // Process segments every 1ms
            if timer.elapsed_us() >= 1_000 {
                // Get next segment from queue
                let pins = to_dual_coil_pins(queue.pop());
                // Apply to hardware
                pwm0.set(pins.in1);
                pwm1.set(pins.in2);
                pwm2.set(pins.in3);
                pwm3.set(pins.in4);
            }
        }
    }
}
