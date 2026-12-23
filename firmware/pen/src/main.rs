#![no_std]
#![no_main]

//! Pen lift: plays the pen up/down stream in lockstep with the motor boards
//! and runs the continuous-rotation servo against the pen-up switch.

use core::cell::RefCell;

use board::tick;
use critical_section::Mutex;
use embassy_futures::join::join;
use embassy_rp::gpio::{Input, Level, Output, Pull};
use embassy_rp::interrupt;
use embassy_rp::pwm::{self, Pwm, SetDutyCycle};
use embassy_time::{Instant, Timer};
use motion_core::{Channel, FrameClock, Pen, PenConfig, State};
use panic_reset as _;
use protocol::{flags, nack, Command, Report, Role, Status, MAX_SAMPLES_PER_MESSAGE, PROTOCOL_VERSION};

const BUFFER: usize = 1024;
const TICK_US: u32 = 250;

struct PenBoard {
    clock: FrameClock,
    channel: Channel<BUFFER>,
    /// Last stream value applied to the pen, so a stream only moves the pen
    /// when its value changes and direct commands are not overridden.
    applied: i32,
    pen: Pen,
    up_switch: Input<'static>,
    servo: Pwm<'static>,
}

fn now_ms() -> u32 {
    Instant::now().as_millis() as u32
}

impl PenBoard {
    /// The switch pulls the input low when the pen is fully up.
    fn is_up(&self) -> bool {
        self.up_switch.is_low()
    }

    fn tick(&mut self) {
        let now = tick::now_us();
        self.clock.update(tick::usb_frame(), now);
        let value = self.channel.tick(self.clock.extended(), 0);
        let ms = now_ms();
        if value != self.applied {
            self.applied = value;
            self.pen.set(value != 0, ms);
        }
        let pulse = match self.pen.update(ms, self.is_up()) {
            Ok(pulse) => pulse,
            Err(fault) => {
                self.channel.fault(fault);
                self.pen.update(ms, self.is_up()).unwrap_or(PenConfig::DEFAULT.stop_us)
            }
        };
        let _ = self.servo.set_duty_cycle(pulse);
    }

    fn status(&self) -> Status {
        let state = self.channel.state();
        let mut bits = 0;
        if self.is_up() {
            bits |= flags::SWITCH;
        }
        if self.pen.is_moving() {
            bits |= flags::PEN_MOVING;
        }
        Status {
            state: state.code(),
            fault: state.fault().map_or(0, |fault| fault as u8),
            frame: self.clock.raw(),
            cursor: self.channel.cursor(),
            received: self.channel.received(),
            position: i32::from(self.pen.is_down()),
            free: self.channel.free() as u16,
            flags: bits,
        }
    }

    fn command(&mut self, command: Command<'_>) -> Option<Report> {
        let busy = Report::Nack {
            command: command.id(),
            reason: nack::BUSY,
        };
        match command {
            Command::Hello => {
                return Some(Report::Info {
                    protocol: PROTOCOL_VERSION,
                    role: Role::Pen as u8,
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
                if self.channel.set_position(position.clamp(0, 1)).is_err() {
                    return Some(busy);
                }
                self.applied = self.channel.position();
            }
            Command::SetPen { down } => {
                if matches!(self.channel.state(), State::Armed | State::Running) {
                    return Some(busy);
                }
                self.pen.set(down, now_ms());
                let _ = self.channel.set_position(i32::from(down));
                self.applied = self.channel.position();
            }
            Command::PenConfig(t) => self.pen.configure(PenConfig {
                stop_us: t.stop_us,
                raise_us: t.raise_us,
                lower_us: t.lower_us,
                lower_ms: t.lower_ms,
                raise_timeout_ms: t.raise_timeout_ms,
            }),
            Command::Bootloader => board::reboot_to_bootloader(),
            Command::SetCurrent { .. } | Command::SetLimitHalt { .. } => {
                return Some(Report::Nack {
                    command: command.id(),
                    reason: nack::UNSUPPORTED,
                })
            }
        }
        Some(Report::Status(self.status()))
    }
}

static PEN: Mutex<RefCell<Option<PenBoard>>> = Mutex::new(RefCell::new(None));

#[interrupt]
fn TIMER_IRQ_1() {
    tick::acknowledge();
    critical_section::with(|cs| {
        if let Some(pen) = PEN.borrow_ref_mut(cs).as_mut() {
            pen.tick();
        }
    });
}

struct Link;

impl board::Handler for Link {
    fn command(&self, command: Command<'_>) -> Option<Report> {
        critical_section::with(|cs| PEN.borrow_ref_mut(cs).as_mut().and_then(|pen| pen.command(command)))
    }

    fn status(&self) -> Status {
        critical_section::with(|cs| PEN.borrow_ref(cs).as_ref().map(PenBoard::status))
            .expect("pen initialised before the link starts")
    }
}

#[embassy_executor::main]
async fn main(_spawner: embassy_executor::Spawner) {
    let p = embassy_rp::init(Default::default());

    // 1 MHz PWM clock, 20 ms period: the compare value is the pulse width in us.
    let mut servo_config = pwm::Config::default();
    servo_config.divider = fixed::FixedU16::from_num(125);
    servo_config.top = 19_999;
    servo_config.compare_b = PenConfig::DEFAULT.stop_us;
    let servo = Pwm::new_output_b(p.PWM_SLICE1, p.PIN_3, servo_config); // D10
    let up_switch = Input::new(p.PIN_26, Pull::Up); // D0
    let mut led = Output::new(p.PIN_16, Level::High); // green, active low

    critical_section::with(|cs| {
        PEN.borrow_ref_mut(cs).replace(PenBoard {
            clock: FrameClock::new(),
            channel: Channel::new(1),
            applied: 0,
            pen: Pen::new(PenConfig::DEFAULT, now_ms()),
            up_switch,
            servo,
        });
    });
    tick::start(TICK_US);

    let heartbeat = async {
        loop {
            let state = critical_section::with(|cs| PEN.borrow_ref(cs).as_ref().map(|p| p.channel.state()));
            led.toggle();
            Timer::after_millis(match state {
                Some(State::Running) => 50,
                Some(State::Faulted(_)) => 1000,
                _ => 250,
            })
            .await;
        }
    };
    join(board::serve(p.USB, Role::Pen, &Link), heartbeat).await;
}
