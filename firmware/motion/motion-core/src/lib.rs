#![no_std]

use core::convert::From;

//! Stepper coil math for one H-bridge board.
//!
//! Positions are absolute phase counts. One motor revolution is
//! [`COUNTS_PER_REV`] counts, and the electrical cycle the coils repeat on
//! is [`ELECTRICAL_PERIOD`] counts. The duty table and direction rules
//! match the existing `stepper_point` driver.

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
pub struct Phase {
    pub coil1: CoilDrive,
    pub coil2: CoilDrive,
}

// ... [rest of the code including functions and tests]
