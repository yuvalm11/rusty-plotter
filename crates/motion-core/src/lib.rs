#![no_std]

//! Hardware-independent motion logic shared by the plotter firmware.
//!
//! Positions are absolute phase counts. One motor revolution is
//! [`COUNTS_PER_REV`] counts, and the electrical cycle the coils repeat on
//! is [`ELECTRICAL_PERIOD`] counts. The duty table and the direction rules
//! match the existing `stepper_point` driver.
//!
//! - [`FrameClock`] turns the 11-bit USB frame number into a shared timebase.
//! - [`Channel`] plays a stream of one-sample-per-frame positions.
//! - [`Pen`] drives the continuous-rotation pen servo.

mod lut {
    include!(concat!(env!("OUT_DIR"), "/sine_lut.rs"));
}

pub use lut::SINE_LUT;

/// Phase counts in one mechanical revolution: 50 electrical cycles × 2048.
pub const COUNTS_PER_REV: i32 = 102_400;

/// Counts in one electrical cycle. Coil outputs repeat every cycle.
pub const ELECTRICAL_PERIOD: i32 = 2_048;

/// Samples in the half-wave PWM table.
pub const LUT_LEN: usize = 1024;

/// PWM compare period. A duty of this value is full on.
pub const PWM_PERIOD: u16 = 2048;

/// Full coil current. Duties are `(table * amplitude) >> 10`.
pub const AMPLITUDE_MAX: u16 = 1024;

/// Direction of one H-bridge coil.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CoilDirection {
    /// First input high, second input low.
    Up,
    /// First input low, second input high.
    Down,
    /// Both inputs low.
    Off,
}

/// PWM level and direction for one coil.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CoilDrive {
    pub duty: u16,
    pub direction: CoilDirection,
}

/// Both coils of the stepper at one phase and current.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PhaseOutput {
    pub a: CoilDrive,
    pub b: CoilDrive,
}

/// Electrical angle in `0..ELECTRICAL_PERIOD` for an absolute phase count.
pub fn electrical_angle(counts: i32) -> u16 {
    counts.rem_euclid(ELECTRICAL_PERIOD) as u16
}

/// Coil duties and directions for `counts` at `amplitude` in `0..=1024`.
///
/// Amplitude above [`AMPLITUDE_MAX`] is clamped. Zero amplitude forces both
/// duties to zero and still reports the directions for that angle.
pub fn phase_output(counts: i32, amplitude: u16) -> PhaseOutput {
    let amplitude = amplitude.min(AMPLITUDE_MAX);
    let angle = electrical_angle(counts);
    PhaseOutput {
        a: drive_coil(angle, amplitude),
        b: drive_coil(angle.wrapping_add(LUT_LEN as u16 / 2), amplitude),
    }
}

fn drive_coil(phase: u16, amplitude: u16) -> CoilDrive {
    let phase = phase & (ELECTRICAL_PERIOD as u16 - 1);
    let direction = if phase > LUT_LEN as u16 {
        CoilDirection::Down
    } else if phase < LUT_LEN as u16 {
        CoilDirection::Up
    } else {
        CoilDirection::Off
    };
    let index = (phase & (LUT_LEN as u16 - 1)) as usize;
    let duty = ((SINE_LUT[index] as u32 * u32::from(amplitude)) >> 10) as u16;
    CoilDrive { duty, direction }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_revolution_lands_on_electrical_zero() {
        assert_eq!(COUNTS_PER_REV, 50 * ELECTRICAL_PERIOD);
        assert_eq!(electrical_angle(0), 0);
        assert_eq!(electrical_angle(COUNTS_PER_REV), 0);
        assert_eq!(electrical_angle(-COUNTS_PER_REV), 0);
        assert_eq!(electrical_angle(COUNTS_PER_REV + 1), 1);
        assert_eq!(electrical_angle(-1), (ELECTRICAL_PERIOD - 1) as u16);
    }

    #[test]
    fn quadrant_boundaries_match_the_existing_driver() {
        let at_zero = phase_output(0, AMPLITUDE_MAX);
        assert_eq!(at_zero.a.direction, CoilDirection::Up);
        assert_eq!(at_zero.a.duty, 0);
        assert_eq!(at_zero.b.direction, CoilDirection::Up);

        let at_half = phase_output(LUT_LEN as i32, AMPLITUDE_MAX);
        assert_eq!(at_half.a.direction, CoilDirection::Off);
        assert_eq!(at_half.a.duty, 0);
        assert_eq!(at_half.b.direction, CoilDirection::Down);

        let at_period = phase_output(ELECTRICAL_PERIOD, AMPLITUDE_MAX);
        assert_eq!(at_period, at_zero);
    }

    #[test]
    fn coil_b_leads_coil_a_by_a_quarter_cycle() {
        let lead = LUT_LEN as i32 / 2;
        let at_zero = phase_output(0, AMPLITUDE_MAX);
        let at_lead = phase_output(lead, AMPLITUDE_MAX);
        assert_eq!(at_zero.b, at_lead.a);
    }

    #[test]
    fn amplitude_zero_is_off_and_full_scale_reaches_the_sine_peak() {
        let stopped = phase_output(LUT_LEN as i32 / 2, 0);
        assert_eq!(stopped.a.duty, 0);
        assert_eq!(stopped.b.duty, 0);

        let peak_index = LUT_LEN / 2;
        assert_eq!(SINE_LUT[peak_index], PWM_PERIOD);

        let full = phase_output(peak_index as i32, AMPLITUDE_MAX);
        assert_eq!(full.a.direction, CoilDirection::Up);
        assert_eq!(full.a.duty, SINE_LUT[peak_index]);

        let over = phase_output(peak_index as i32, AMPLITUDE_MAX + 50);
        assert_eq!(over.a.duty, full.a.duty);
    }

    #[test]
    fn sine_table_matches_the_existing_header_samples() {
        assert_eq!(SINE_LUT.len(), LUT_LEN);
        assert_eq!(&SINE_LUT[..4], &[0, 6, 13, 19]);
        assert_eq!(SINE_LUT[LUT_LEN - 1], 0);
        assert!(SINE_LUT.iter().all(|sample| *sample <= PWM_PERIOD));
    }
}

pub mod channel;
pub mod clock;
pub mod pen;

pub use channel::{Channel, Fault, State};
pub use clock::FrameClock;
pub use pen::{Pen, PenConfig};
