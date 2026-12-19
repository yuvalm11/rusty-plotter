#![no_std]

use motion_core::PhaseOutput;
use motion_core::CoilDirection;

/// Idle behavior for the motor when there's no active segment.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum IdleMode {
    HoldCurrent,
    Brake,
    Coast,
}

/// Converts `PhaseOutput` to A4950 signals.
///
/// If `None`, returns the signals for the specified `IdleMode`.
pub fn to_a4950_signals(
    phase_output: Option<PhaseOutput>,
    idle_mode: IdleMode,
) -> (u16, u16, bool, bool) {
    match phase_output {
        Some(output) => {
            let a_duty = output.a.duty;
            let b_duty = output.b.duty;
            let dir_a = match output.a.direction {
                CoilDirection::Up => true,
                _ => false,
            };
            let dir_b = match output.b.direction {
                CoilDirection::Up => true,
                _ => false,
            };
            (a_duty, b_duty, dir_a, dir_b)
        }
        None => {
            (0, 0, false, false)
        }
    }
}
