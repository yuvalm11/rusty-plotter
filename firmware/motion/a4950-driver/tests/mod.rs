use a4950_driver::{to_a4950_signals, A4950Signals, IdleMode};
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

    let signals = to_a4950_signals(Some(outputs), IdleMode::Coast);
    assert_eq!(
        signals,
        A4950Signals {
            pwm_a: PWM_PERIOD,
            pwm_b: 200,
            dir_a: true,
            dir_b: false,
        }
    );
}

#[test]
fn off_direction_clears_dir_flag() {
    let outputs = PhaseOutput {
        a: CoilDrive {
            duty: 0,
            direction: CoilDirection::Off,
        },
        b: CoilDrive {
            duty: 512,
            direction: CoilDirection::Off,
        },
    };

    let signals = to_a4950_signals(Some(outputs), IdleMode::Coast);
    assert!(!signals.dir_a);
    assert!(!signals.dir_b);
    assert_eq!(signals.pwm_b, 512);
}

#[test]
fn idle_modes_produce_distinct_signals() {
    assert_eq!(
        to_a4950_signals(None, IdleMode::Coast),
        A4950Signals {
            pwm_a: 0,
            pwm_b: 0,
            dir_a: false,
            dir_b: false,
        }
    );
    assert_eq!(
        to_a4950_signals(None, IdleMode::Brake),
        A4950Signals {
            pwm_a: 0,
            pwm_b: 0,
            dir_a: true,
            dir_b: true,
        }
    );
    assert_eq!(
        to_a4950_signals(None, IdleMode::HoldCurrent),
        A4950Signals {
            pwm_a: PWM_PERIOD,
            pwm_b: PWM_PERIOD,
            dir_a: false,
            dir_b: false,
        }
    );
}

#[test]
fn dual_coil_pins_match_a4950_truth_table() {
    use a4950_driver::{to_dual_coil_pins, CoilPins, DualCoilPins, PinLevel};

    let active = PhaseOutput {
        a: CoilDrive {
            duty: PWM_PERIOD + 100,
            direction: CoilDirection::Up,
        },
        b: CoilDrive {
            duty: 400,
            direction: CoilDirection::Down,
        },
    };
    assert_eq!(
        to_dual_coil_pins(Some(active), IdleMode::Coast),
        DualCoilPins {
            coil_a: CoilPins {
                in1: PinLevel::Pwm(PWM_PERIOD),
                in2: PinLevel::Low,
            },
            coil_b: CoilPins {
                in1: PinLevel::Low,
                in2: PinLevel::Pwm(400),
            },
        }
    );

    assert_eq!(
        to_dual_coil_pins(None, IdleMode::Coast).coil_a,
        CoilPins {
            in1: PinLevel::Low,
            in2: PinLevel::Low,
        }
    );
    assert_eq!(
        to_dual_coil_pins(None, IdleMode::Brake).coil_a,
        CoilPins {
            in1: PinLevel::High,
            in2: PinLevel::High,
        }
    );
}
