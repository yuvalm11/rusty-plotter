use a4950_driver::{to_a4950_signals, IdleMode};
use motion_core::{CoilDirection, CoilDrive, PhaseOutput, PWM_PERIOD};

#[test]
fn maps_phase_output_and_clamps_duty() {
    let outputs = PhaseOutput {
        a: CoilDrive {
            duty: PWM_PERIOD + 500,
            direction: CoilDirection::Up,
        },
        b: CoilDrive {
            duty: 200,
            direction: CoilDirection::Down,
        },
    };

    let (a, b, dir_a, dir_b) = to_a4950_signals(Some(outputs), IdleMode::Coast);
    assert_eq!(a, PWM_PERIOD);
    assert_eq!(b, 200);
    assert!(dir_a);
    assert!(!dir_b);
}

#[test]
fn idle_modes_produce_distinct_signals() {
    assert_eq!(
        to_a4950_signals(None, IdleMode::Coast),
        (0, 0, false, false)
    );
    assert_eq!(to_a4950_signals(None, IdleMode::Brake), (0, 0, true, true));
    assert_eq!(
        to_a4950_signals(None, IdleMode::HoldCurrent),
        (PWM_PERIOD, PWM_PERIOD, false, false)
    );
}
