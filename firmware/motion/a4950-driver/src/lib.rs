#![no_std]

use motion_core::{CoilDirection, PhaseOutput, PWM_PERIOD};

/// Idle behavior for the motor when there is no active segment.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum IdleMode {
    HoldCurrent,
    Brake,
    Coast,
}

/// A4950 control outputs: `(pwm_a, pwm_b, dir_a, dir_b)`.
pub type A4950Signals = (u16, u16, bool, bool);

/// Converts an optional [`PhaseOutput`] to A4950 PWM duties and direction flags.
pub fn to_a4950_signals(
    phase_output: Option<PhaseOutput>,
    idle_mode: IdleMode,
) -> A4950Signals {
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
            (duty_a, duty_b, dir_a, dir_b)
        }
        None => match idle_mode {
            IdleMode::HoldCurrent => (PWM_PERIOD, PWM_PERIOD, false, false),
            IdleMode::Brake => (0, 0, true, true),
            IdleMode::Coast => (0, 0, false, false),
        },
    }
}
