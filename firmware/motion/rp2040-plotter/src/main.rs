#![no_std]
#![no_main]

use a4950_driver::{to_dual_coil_pins, CoilPins, IdleMode, PinLevel};
use cortex_m_rt::entry;
use hal::clocks::init_clocks_and_plls;
use hal::gpio::Pins;
use hal::pac;
use hal::pwm::Slices;
use hal::sio::Sio;
use hal::timer::Timer;
use hal::watchdog::Watchdog;
use motion_core::{phase_output, SegmentQueue};
use panic_halt as _;
use rp2040_hal as hal;

const XTAL_FREQ_HZ: u32 = 12_000_000;
const TICK_US: u64 = 1_000;

// Provisional XIAO RP2040 GPIO/PWM slice notes (verify against schematic).
const _AIN1_GPIO: u8 = 13;
const _AIN2_GPIO: u8 = 14;
const _BIN1_GPIO: u8 = 15;
const _BIN2_GPIO: u8 = 16;

trait CoilOutput {
    fn set_level(&mut self, level: PinLevel);
}

struct NoopCoilOutput;

impl CoilOutput for NoopCoilOutput {
    fn set_level(&mut self, _level: PinLevel) {}
}

fn apply_coil_pins<A: CoilOutput, B: CoilOutput>(pins: CoilPins, in1: &mut A, in2: &mut B) {
    in1.set_level(pins.in1);
    in2.set_level(pins.in2);
}

#[entry]
fn main() -> ! {
    let mut pac = pac::Peripherals::take().unwrap();
    let mut watchdog = Watchdog::new(pac.WATCHDOG);
    let clocks = init_clocks_and_plls(
        XTAL_FREQ_HZ,
        pac.XOSC,
        pac.CLOCKS,
        pac.PLL_SYS,
        pac.PLL_USB,
        &mut pac.RESETS,
        &mut watchdog,
    )
    .ok()
    .unwrap();

    let sio = Sio::new(pac.SIO);
    let _pins = Pins::new(
        pac.IO_BANK0,
        pac.PADS_BANK0,
        sio.gpio_bank0,
        &mut pac.RESETS,
    );
    let timer = Timer::new(pac.TIMER, &mut pac.RESETS, &clocks);
    let pwm_slices = Slices::new(pac.PWM, &mut pac.RESETS);

    // Keep slice handles alive during bring-up before binding specific channels.
    let _pwm0 = pwm_slices.pwm0.into_mode::<hal::pwm::FreeRunning>();
    let _pwm1 = pwm_slices.pwm1.into_mode::<hal::pwm::FreeRunning>();
    let _pwm2 = pwm_slices.pwm2.into_mode::<hal::pwm::FreeRunning>();
    let _pwm3 = pwm_slices.pwm3.into_mode::<hal::pwm::FreeRunning>();

    let mut queue: SegmentQueue<32> = SegmentQueue::new();
    let mut last_tick_us = timer.get_counter().ticks();
    let mut coil_a_in1 = NoopCoilOutput;
    let mut coil_a_in2 = NoopCoilOutput;
    let mut coil_b_in1 = NoopCoilOutput;
    let mut coil_b_in2 = NoopCoilOutput;

    loop {
        let now_us = timer.get_counter().ticks();
        if now_us.wrapping_sub(last_tick_us) >= TICK_US {
            last_tick_us = now_us;

            let phase = queue
                .pop()
                .map(|seg| phase_output(seg.target_phase, seg.amplitude));
            let dual_pins = to_dual_coil_pins(phase, IdleMode::Coast);

            apply_coil_pins(dual_pins.coil_a, &mut coil_a_in1, &mut coil_a_in2);
            apply_coil_pins(dual_pins.coil_b, &mut coil_b_in1, &mut coil_b_in2);
        }
        cortex_m::asm::nop();
    }
}
