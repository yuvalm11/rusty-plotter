#![no_std]

//! One carriage motor: plays the host's sample stream on a two-coil stepper
//! through two A4950 H-bridges (Jake Read's dual H-bridge board, XIAO RP2040).

use core::cell::RefCell;

use board::tick;
use critical_section::Mutex;
use embassy_futures::join::join;
use embassy_rp::gpio::{Input, Level, Output, Pull};
use embassy_rp::pwm::{self, Pwm, SetDutyCycle};
use embassy_rp::{interrupt, Peripherals};
use embassy_time::Timer;
use motion_core::{phase_output, Channel, CoilDirection, Fault, FrameClock, State, AMPLITUDE_MAX, PWM_PERIOD};
use protocol::{flags, nack, Command, Report, Role, Status, MAX_SAMPLES_PER_MESSAGE, PROTOCOL_VERSION};

/// One second of samples at 1 kHz.
const BUFFER: usize = 1024;

/// Largest believable change between consecutive samples: 4096 counts per
/// millisecond is 2.4 rev/s, well beyond what the carriages can do.
const MAX_STEP: u32 = 4096;

const TICK_US: u32 = 50;

struct Coil {
    in1: Output<'static>,
    in2: Output<'static>,
    vref: Pwm<'static>,
}

impl Coil {
    fn drive(&mut self, direction: CoilDirection, duty: u16) {
        match direction {
            CoilDirection::Up => {
                self.in2.set_low();
                self.in1.set_high();
            }
            CoilDirection::Down => {
                self.in1.set_low();
                self.in2.set_high();
            }
            CoilDirection::Off => {
                self.in1.set_low();
                self.in2.set_low();
            }
        }
        let _ = self.vref.set_duty_cycle(duty);
    }
}

struct Stepper {
    clock: FrameClock,
    channel: Channel<BUFFER>,
    amplitude: u16,
    limit_halt: bool,
    limit: Input<'static>,
    coil_a: Coil,
    coil_b: Coil,
}

impl Stepper {
    /// The limit switch input reads high while the switch is hit.
    fn limit_hit(&self) -> bool {
        self.limit.is_high()
    }

    fn tick(&mut self) {
        let now = tick::now_us();
        self.clock.update(tick::usb_frame(), now);
        if self.limit_halt && self.channel.state() == State::Running && self.limit_hit() {
            self.channel.fault(Fault::Limit);
        }
        let position = self.channel.tick(self.clock.extended(), self.clock.fraction(now));
        let output = phase_output(position, self.amplitude);
        self.coil_a.drive(output.a.direction, output.a.duty);
        self.coil_b.drive(output.b.direction, output.b.duty);
    }

    fn status(&self) -> Status {
        let state = self.channel.state();
        let mut bits = 0;
        if self.limit_hit() {
            bits |= flags::SWITCH;
        }
        if self.limit_halt {
            bits |= flags::LIMIT_HALT;
        }
        if self.amplitude > 0 {
            bits |= flags::ENABLED;
        }
        Status {
            state: state.code(),
            fault: state.fault().map_or(0, |fault| fault as u8),
            frame: self.clock.raw(),
            cursor: self.channel.cursor(),
            received: self.channel.received(),
            position: self.channel.position(),
            free: self.channel.free() as u16,
            flags: bits,
        }
    }

    fn command(&mut self, role: Role, command: Command<'_>) -> Option<Report> {
        let busy = Report::Nack {
            command: command.id(),
            reason: nack::BUSY,
        };
        match command {
            Command::Hello => {
                return Some(Report::Info {
                    protocol: PROTOCOL_VERSION,
                    role: role as u8,
                    firmware: board::FIRMWARE_VERSION,
                    capacity: BUFFER as u16,
                })
            }
            Command::GetStatus => {}
            Command::Samples { first, data } => {
                let mut samples = [0; MAX_SAMPLES_PER_MESSAGE];
                if self.channel.push(first, data.copy_to(&mut samples)).is_ok() {
                    return None;
                }
            }
            Command::Start { frame } => match self.clock.extend(frame) {
                None => {
                    return Some(Report::Nack {
                        command: command.id(),
                        reason: nack::LATE_START,
                    })
                }
                Some(start) => {
                    if self.channel.start(start).is_err() {
                        return Some(busy);
                    }
                }
            },
            Command::Finish => self.channel.finish(),
            Command::Halt => self.channel.halt(),
            Command::SetPosition { position } => {
                if self.channel.set_position(position).is_err() {
                    return Some(busy);
                }
            }
            Command::SetCurrent { amplitude } => self.amplitude = amplitude.min(AMPLITUDE_MAX),
            Command::SetLimitHalt { enabled } => self.limit_halt = enabled,
            Command::Bootloader => {
                self.amplitude = 0;
                self.coil_a.drive(CoilDirection::Off, 0);
                self.coil_b.drive(CoilDirection::Off, 0);
                board::reboot_to_bootloader();
            }
            Command::SetPen { .. } | Command::PenConfig(_) => {
                return Some(Report::Nack {
                    command: command.id(),
                    reason: nack::UNSUPPORTED,
                })
            }
        }
        Some(Report::Status(self.status()))
    }
}

static STEPPER: Mutex<RefCell<Option<Stepper>>> = Mutex::new(RefCell::new(None));

#[interrupt]
fn TIMER_IRQ_1() {
    tick::acknowledge();
    critical_section::with(|cs| {
        if let Some(stepper) = STEPPER.borrow_ref_mut(cs).as_mut() {
            stepper.tick();
        }
    });
}

struct Link(Role);

impl board::Handler for Link {
    fn command(&self, command: Command<'_>) -> Option<Report> {
        critical_section::with(|cs| {
            STEPPER
                .borrow_ref_mut(cs)
                .as_mut()
                .and_then(|stepper| stepper.command(self.0, command))
        })
    }

    fn status(&self) -> Status {
        critical_section::with(|cs| STEPPER.borrow_ref(cs).as_ref().map(Stepper::status))
            .expect("stepper initialised before the link starts")
    }
}

fn vref_config() -> pwm::Config {
    let mut config = pwm::Config::default();
    config.top = PWM_PERIOD;
    config.compare_b = 0;
    config
}

/// Pin map from `stepperDriver.cpp` on the XIAO RP2040.
pub async fn run(p: Peripherals, role: Role) -> ! {
    let coil_a = Coil {
        in1: Output::new(p.PIN_6, Level::Low),  // D4
        in2: Output::new(p.PIN_7, Level::Low),  // D5
        vref: Pwm::new_output_b(p.PWM_SLICE5, p.PIN_27, vref_config()), // D1
    };
    let coil_b = Coil {
        in1: Output::new(p.PIN_28, Level::Low), // D2
        in2: Output::new(p.PIN_4, Level::Low),  // D9
        vref: Pwm::new_output_b(p.PWM_SLICE6, p.PIN_29, vref_config()), // D3
    };
    let limit = Input::new(p.PIN_26, Pull::Up); // D0
    let mut led = Output::new(p.PIN_16, Level::High); // green, active low

    critical_section::with(|cs| {
        STEPPER.borrow_ref_mut(cs).replace(Stepper {
            clock: FrameClock::new(),
            channel: Channel::new(MAX_STEP),
            amplitude: 0,
            limit_halt: false,
            limit,
            coil_a,
            coil_b,
        });
    });
    tick::start(TICK_US);

    let heartbeat = async {
        loop {
            let state = critical_section::with(|cs| {
                STEPPER.borrow_ref(cs).as_ref().map(|s| s.channel.state())
            });
            led.toggle();
            Timer::after_millis(match state {
                Some(State::Running) => 50,
                Some(State::Faulted(_)) => 1000,
                _ => 250,
            })
            .await;
        }
    };
    join(board::serve(p.USB, role, &Link(role)), heartbeat).await;
    unreachable!()
}
