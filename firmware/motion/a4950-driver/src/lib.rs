#![no_std]

use motion_core::{CoilDirection, PhaseOutput, PWM_PERIOD};

/// Idle behavior for the motor when there is no active segment.
///
/// Exact A4950 `IN1`/`IN2` truth-table behavior depends on how the RP2040 HAL
/// wires PWM and direction pins; confirm against your schematic before flashing.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum IdleMode {
    HoldCurrent,
    Brake,
    Coast,
}

/// Named A4950 control outputs for coils A and B.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct A4950Signals {
    pub pwm_a: u16,
    pub pwm_b: u16,
    pub dir_a: bool,
    pub dir_b: bool,
}

/// Converts an optional [`PhaseOutput`] to A4950 PWM duties and direction flags.
pub fn to_a4950_signals(phase_output: Option<PhaseOutput>, idle_mode: IdleMode) -> A4950Signals {
    match phase_output {
        Some(outputs) => {
            let duty_a = outputs.a.duty.min(PWM_PERIOD);
            let duty_b = outputs.b.duty.min(PWM_PERIOD);
            let dir_a = match outputs.a.direction {
                CoilDirection::Up => true,
                CoilDirection::Down | CoilDirection::Off => false,
            };
            let dir_b = match outputs.b.direction {
                CoilDirection::Up => true,
                CoilDirection::Down | CoilDirection::Off => false,
            };
            A4950Signals {
                pwm_a: duty_a,
                pwm_b: duty_b,
                dir_a,
                dir_b,
            }
        }
        None => match idle_mode {
            IdleMode::HoldCurrent => A4950Signals {
                pwm_a: PWM_PERIOD,
                pwm_b: PWM_PERIOD,
                dir_a: false,
                dir_b: false,
            },
            IdleMode::Brake => A4950Signals {
                pwm_a: 0,
                pwm_b: 0,
                dir_a: true,
                dir_b: true,
            },
            IdleMode::Coast => A4950Signals {
                pwm_a: 0,
                pwm_b: 0,
                dir_a: false,
                dir_b: false,
            },
        },
    }
}

/// Explicit pin-level state for an A4950 input (`IN1` or `IN2`).
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum PinLevel {
    Low,
    High,
    Pwm(u16),
}

/// Hardware `IN1`/`IN2` drive pair for a single A4950 coil.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct CoilPins {
    pub in1: PinLevel,
    pub in2: PinLevel,
}

/// Dual-coil A4950 `IN1`/`IN2` outputs for coils A and B.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct DualCoilPins {
    pub coil_a: CoilPins,
    pub coil_b: CoilPins,
}

fn coil_to_pins(drive: motion_core::CoilDrive) -> CoilPins {
    let duty = drive.duty.min(PWM_PERIOD);
    match drive.direction {
        CoilDirection::Up => CoilPins {
            in1: PinLevel::Pwm(duty),
            in2: PinLevel::Low,
        },
        CoilDirection::Down => CoilPins {
            in1: PinLevel::Low,
            in2: PinLevel::Pwm(duty),
        },
        CoilDirection::Off => CoilPins {
            in1: PinLevel::Low,
            in2: PinLevel::Low,
        },
    }
}

/// Translates optional [`PhaseOutput`] and [`IdleMode`] into explicit A4950 `IN1`/`IN2` pin states.
///
/// - Active `Up`: `IN1 = Pwm(duty)`, `IN2 = Low`
/// - Active `Down`: `IN1 = Low`, `IN2 = Pwm(duty)`
/// - Active `Off`: `IN1 = Low`, `IN2 = Low`
/// - Idle `Coast`: both coils `Low`/`Low`
/// - Idle `Brake`: both coils `High`/`High`
/// - Idle `HoldCurrent`: both coils `Pwm(PWM_PERIOD)`/`Low` (verify against `VREF` current limit on bench)
pub fn to_dual_coil_pins(phase_output: Option<PhaseOutput>, idle_mode: IdleMode) -> DualCoilPins {
    match phase_output {
        Some(outputs) => DualCoilPins {
            coil_a: coil_to_pins(outputs.a),
            coil_b: coil_to_pins(outputs.b),
        },
        None => {
            let idle = match idle_mode {
                IdleMode::Coast => CoilPins {
                    in1: PinLevel::Low,
                    in2: PinLevel::Low,
                },
                IdleMode::Brake => CoilPins {
                    in1: PinLevel::High,
                    in2: PinLevel::High,
                },
                IdleMode::HoldCurrent => CoilPins {
                    in1: PinLevel::Pwm(PWM_PERIOD),
                    in2: PinLevel::Low,
                },
            };
            DualCoilPins {
                coil_a: idle,
                coil_b: idle,
            }
        }
    }
}
