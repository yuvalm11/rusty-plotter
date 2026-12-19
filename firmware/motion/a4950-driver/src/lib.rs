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
