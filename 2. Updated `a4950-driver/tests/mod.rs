use super::*;
use motion_core::PhaseOutput;
use motion_core::CoilDrive;
use motion_core::CoilDirection;

#[test]
fn test_to_a4950_signals_with_phase_output() {
    let output = PhaseOutput {
        a: CoilDrive {
            duty: 100,
            direction: CoilDirection::Up,
        },
        b: CoilDrive {
            duty: 200,
            direction: CoilDirection::Down,
        },
    };
    let (a, b, dir_a, dir_b) = to_a4950_signals(Some(output), IdleMode::HoldCurrent);
    assert_eq!(a, 100);
    assert_eq!(b, 200);
    assert_eq!(dir_a, true);
    assert_eq!(dir_b, false);
}

#[test]
fn test_to_a4950_signals_with_idle_mode() {
    let (a, b, dir_a, dir_b) = to_a4950_signals(None, IdleMode::Brake);
    assert_eq!(a, 0);
    assert_eq!(b, 0);
    assert_eq!(dir_a, false);
    assert_eq!(dir_b, false);
}

#[test]
fn test_coil_direction_mapping() {
    let up = CoilDirection::Up;
    let down = CoilDirection::Down;
    let off = CoilDirection::Off;

    // Test Up maps to true
    let output_up = PhaseOutput {
        a: CoilDrive {
            duty: 0,
            direction: up,
        },
        b: CoilDrive {
            duty: 0,
            direction: down,
        },
    };
    let (a, b, dir_a, dir_b) = to_a4950_signals(Some(output_up), IdleMode::HoldCurrent);
    assert_eq!(dir_a, true);
    assert_eq!(dir_b, false);

    // Test Down maps to false
    let output_down = PhaseOutput {
        a: CoilDrive {
            duty: 0,
            direction: down,
        },
        b: CoilDrive {
            duty: 0,
            direction: down,
        },
    };
    let (a, b, dir_a, dir_b) = to_a4950_signals(Some(output_down), IdleMode::HoldCurrent);
    assert_eq!(dir_a, false);
    assert_eq!(dir_b, false);

    // Test Off maps to false
    let output_off = PhaseOutput {
        a: CoilDrive {
            duty: 0,
            direction: off,
        },
        b: CoilDrive {
            duty: 0,
            direction: off,
        },
    };
    let (a, b, dir_a, dir_b) = to_a4950_signals(Some(output_off), IdleMode::HoldCurrent);
    assert_eq!(dir_a, false);
    assert_eq!(dir_b, false);
}

#[test]
fn test_duty_clamping() {
    // `AMPLITUDE_MAX` is defined in motion-core (e.g., 255)
    let max_duty = 255;
    let output = PhaseOutput {
        a: CoilDrive {
            duty: max_duty,
            direction: CoilDirection::Up,
        },
        b: CoilDrive {
            duty: max_duty,
            direction: CoilDirection::Up,
        },
    };
    let (a, b, _, _) = to_a4950_signals(Some(output), IdleMode::HoldCurrent);
    assert_eq!(a, max_duty);
    assert_eq!(b, max_duty);
}
