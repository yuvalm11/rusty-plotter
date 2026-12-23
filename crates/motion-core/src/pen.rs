//! Pen lift driven by a continuous-rotation servo.
//!
//! Lowering runs the servo for a fixed time and lets the pen fall onto the
//! paper. Raising runs the servo the other way until the up switch closes.
//! Both match the behaviour of the original `servo-patch` firmware.

use crate::Fault;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PenConfig {
    /// Pulse width that stops the servo.
    pub stop_us: u16,
    /// Pulse width while raising (`Servo.write(80)` on the old firmware).
    pub raise_us: u16,
    /// Pulse width while lowering (`Servo.write(95)` on the old firmware).
    pub lower_us: u16,
    /// How long to run the servo when lowering.
    pub lower_ms: u16,
    /// Give up raising after this long without reaching the up switch.
    pub raise_timeout_ms: u16,
}

impl PenConfig {
    /// Arduino `Servo` maps 0..180 degrees onto 544..2400 us.
    pub const DEFAULT: Self = Self {
        stop_us: 1472,
        raise_us: 1368,
        lower_us: 1523,
        lower_ms: 400,
        raise_timeout_ms: 1500,
    };
}

impl Default for PenConfig {
    fn default() -> Self {
        Self::DEFAULT
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Motion {
    Stopped,
    Raising { since_ms: u32 },
    Lowering { since_ms: u32 },
}

pub struct Pen {
    config: PenConfig,
    down: bool,
    motion: Motion,
}

impl Pen {
    /// Starts by raising the pen so the machine always begins pen-up.
    pub fn new(config: PenConfig, now_ms: u32) -> Self {
        Self {
            config,
            down: false,
            motion: Motion::Raising { since_ms: now_ms },
        }
    }

    pub fn configure(&mut self, config: PenConfig) {
        self.config = config;
    }

    pub fn is_down(&self) -> bool {
        self.down
    }

    pub fn is_moving(&self) -> bool {
        self.motion != Motion::Stopped
    }

    /// Request pen down (`true`) or up. Repeating the current request is a no-op.
    pub fn set(&mut self, down: bool, now_ms: u32) {
        if down == self.down {
            return;
        }
        self.down = down;
        self.motion = if down {
            Motion::Lowering { since_ms: now_ms }
        } else {
            Motion::Raising { since_ms: now_ms }
        };
    }

    /// Servo pulse width for this instant. `up_switch` is true while the pen
    /// is fully raised.
    pub fn update(&mut self, now_ms: u32, up_switch: bool) -> Result<u16, Fault> {
        match self.motion {
            Motion::Stopped => Ok(self.config.stop_us),
            Motion::Lowering { since_ms } => {
                if now_ms.wrapping_sub(since_ms) >= u32::from(self.config.lower_ms) {
                    self.motion = Motion::Stopped;
                    Ok(self.config.stop_us)
                } else {
                    Ok(self.config.lower_us)
                }
            }
            Motion::Raising { since_ms } => {
                if up_switch {
                    self.motion = Motion::Stopped;
                    Ok(self.config.stop_us)
                } else if now_ms.wrapping_sub(since_ms) >= u32::from(self.config.raise_timeout_ms) {
                    self.motion = Motion::Stopped;
                    Err(Fault::PenTimeout)
                } else {
                    Ok(self.config.raise_us)
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const C: PenConfig = PenConfig::DEFAULT;

    #[test]
    fn raises_on_start_until_the_switch_closes() {
        let mut pen = Pen::new(C, 0);
        assert_eq!(pen.update(10, false), Ok(C.raise_us));
        assert_eq!(pen.update(20, true), Ok(C.stop_us));
        assert!(!pen.is_moving());
    }

    #[test]
    fn lowers_for_the_configured_time() {
        let mut pen = Pen::new(C, 0);
        pen.update(1, true).unwrap();
        pen.set(true, 100);
        assert_eq!(pen.update(100 + u32::from(C.lower_ms) - 1, true), Ok(C.lower_us));
        assert_eq!(pen.update(100 + u32::from(C.lower_ms), false), Ok(C.stop_us));
        assert!(pen.is_down());
    }

    #[test]
    fn raising_times_out_without_the_switch() {
        let mut pen = Pen::new(C, 0);
        assert_eq!(pen.update(u32::from(C.raise_timeout_ms), false), Err(Fault::PenTimeout));
        assert_eq!(pen.update(u32::from(C.raise_timeout_ms) + 1, false), Ok(C.stop_us));
    }

    #[test]
    fn repeated_requests_do_not_restart_the_motion() {
        let mut pen = Pen::new(C, 0);
        pen.update(1, true).unwrap();
        pen.set(true, 100);
        pen.set(true, 300);
        assert_eq!(pen.update(100 + u32::from(C.lower_ms), false), Ok(C.stop_us));
    }
}
