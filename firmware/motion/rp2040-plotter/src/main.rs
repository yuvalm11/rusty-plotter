#![no_std]
#![no_main]

use a4950_driver::{to_dual_coil_pins, CoilPins, IdleMode, PinLevel};
use cortex_m_rt::entry;
use embedded_hal::digital::InputPin;
use embedded_hal::pwm::SetDutyCycle;
use hal::clocks::init_clocks_and_plls;
use hal::gpio::{FunctionPwm, Pins};
use hal::pac;
use hal::pwm::{Channel, FreeRunning, Slice, SliceId, Slices};
use hal::sio::Sio;
use hal::timer::Timer;
use hal::watchdog::Watchdog;
use motion_core::{phase_output, SegmentQueue, PWM_PERIOD};
use panic_halt as _;
use rp2040_hal as hal;

const XTAL_FREQ_HZ: u32 = 12_000_000;
const TICK_US: u64 = 1_000;
const PWM_TOP: u16 = 1_024;

// Confirmed maxl-stepper XIAO RP2040 pin mapping:
// AIN1 = GPIO 6 (D4, pwm3 A), AIN2 = GPIO 7 (D5, pwm3 B)
// BIN1 = GPIO 28 (D2, pwm6 A), BIN2 = GPIO 4 (D9, pwm2 A)
// LIMIT = GPIO 26 (D0, active-low with pull-up)
trait CoilOutput {
    fn set_level(&mut self, level: PinLevel);
}

struct PwmCoilOutput<I: SliceId, C: hal::pwm::ChannelId> {
    channel: Channel<Slice<I, FreeRunning>, C>,
    top: u16,
}

impl<I: SliceId, C: hal::pwm::ChannelId> CoilOutput for PwmCoilOutput<I, C>
where
    Channel<Slice<I, FreeRunning>, C>: SetDutyCycle,
{
    fn set_level(&mut self, level: PinLevel) {
        let duty = match level {
            PinLevel::Low => 0,
            PinLevel::High => self.top,
            PinLevel::Pwm(duty) => {
                let clamped = duty.min(PWM_PERIOD);
                ((u32::from(clamped) * u32::from(self.top)) / u32::from(PWM_PERIOD)) as u16
            }
        };
        let _ = self.channel.set_duty_cycle(duty);
    }
}

fn apply_coil_pins<A: CoilOutput, B: CoilOutput>(pins: CoilPins, in1: &mut A, in2: &mut B) {
    in1.set_level(pins.in1);
    in2.set_level(pins.in2);
}

fn configure_slice<I: SliceId>(slice: Slice<I, FreeRunning>, top: u16) -> Slice<I, FreeRunning> {
    let mut running = slice.into_mode::<FreeRunning>();
    running.set_ph_correct();
    running.set_top(top);
    running.enable();
    running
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
    let pins = Pins::new(
        pac.IO_BANK0,
        pac.PADS_BANK0,
        sio.gpio_bank0,
        &mut pac.RESETS,
    );
    let timer = Timer::new(pac.TIMER, &mut pac.RESETS, &clocks);
    let pwm_slices = Slices::new(pac.PWM, &mut pac.RESETS);

    let mut limit_pin = pins.gpio26.into_pull_up_input();

    let ain1_pin = pins.gpio6.into_function::<FunctionPwm>();
    let ain2_pin = pins.gpio7.into_function::<FunctionPwm>();
    let bin1_pin = pins.gpio28.into_function::<FunctionPwm>();
    let bin2_pin = pins.gpio4.into_function::<FunctionPwm>();

    let pwm2 = configure_slice(pwm_slices.pwm2, PWM_TOP);
    let pwm3 = configure_slice(pwm_slices.pwm3, PWM_TOP);
    let pwm6 = configure_slice(pwm_slices.pwm6, PWM_TOP);

    let mut ch_bin2 = pwm2.channel_a;
    ch_bin2.output_to(bin2_pin);

    let mut ch_ain1 = pwm3.channel_a;
    ch_ain1.output_to(ain1_pin);
    let mut ch_ain2 = pwm3.channel_b;
    ch_ain2.output_to(ain2_pin);

    let mut ch_bin1 = pwm6.channel_a;
    ch_bin1.output_to(bin1_pin);

    let mut coil_a_in1 = PwmCoilOutput {
        channel: ch_ain1,
        top: PWM_TOP,
    };
    let mut coil_a_in2 = PwmCoilOutput {
        channel: ch_ain2,
        top: PWM_TOP,
    };
    let mut coil_b_in1 = PwmCoilOutput {
        channel: ch_bin1,
        top: PWM_TOP,
    };
    let mut coil_b_in2 = PwmCoilOutput {
        channel: ch_bin2,
        top: PWM_TOP,
    };

    let mut queue: SegmentQueue<32> = SegmentQueue::new();
    let mut last_tick_us = timer.get_counter().ticks();

    loop {
        let now_us = timer.get_counter().ticks();
        if now_us.wrapping_sub(last_tick_us) >= TICK_US {
            last_tick_us = now_us;

            let limit_triggered = limit_pin.is_low().unwrap_or(true);
            if limit_triggered {
                queue.clear();
                let idle = to_dual_coil_pins(None, IdleMode::Brake);
                apply_coil_pins(idle.coil_a, &mut coil_a_in1, &mut coil_a_in2);
                apply_coil_pins(idle.coil_b, &mut coil_b_in1, &mut coil_b_in2);
                continue;
            }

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
