//! The host's 11-bit USB start-of-frame number, extended to 32 bits. Every
//! board on the bus sees the same number once a millisecond.

/// Frame numbers wrap at this value.
pub const FRAME_MODULO: u16 = 2048;

pub const FRAME_US: u32 = 1000;

const FRAME_MASK: u16 = FRAME_MODULO - 1;

#[derive(Clone, Copy, Debug)]
pub struct FrameClock {
    raw: u16,
    extended: u32,
    frame_start_us: u32,
    started: bool,
}

impl FrameClock {
    pub const fn new() -> Self {
        Self {
            raw: 0,
            extended: 0,
            frame_start_us: 0,
            started: false,
        }
    }

    /// Call faster than once a frame. Missed frames below [`FRAME_MODULO`] still count.
    pub fn update(&mut self, raw: u16, now_us: u32) {
        let raw = raw & FRAME_MASK;
        if !self.started {
            self.started = true;
            self.raw = raw;
            self.frame_start_us = now_us;
            return;
        }
        if raw != self.raw {
            self.extended = self
                .extended
                .wrapping_add(u32::from(raw.wrapping_sub(self.raw) & FRAME_MASK));
            self.raw = raw;
            self.frame_start_us = now_us;
        }
    }

    pub fn raw(&self) -> u16 {
        self.raw
    }

    pub fn extended(&self) -> u32 {
        self.extended
    }

    /// 0..=65535 through the current frame. Saturates, so a stalled bus holds position.
    pub fn fraction(&self, now_us: u32) -> u16 {
        let elapsed = now_us.wrapping_sub(self.frame_start_us).min(FRAME_US - 1);
        ((elapsed << 16) / FRAME_US) as u16
    }

    /// `None` when `target` is more than half a wrap away: that frame has already passed.
    pub fn extend(&self, target: u16) -> Option<u32> {
        let ahead = (target & FRAME_MASK).wrapping_sub(self.raw) & FRAME_MASK;
        if ahead > FRAME_MODULO / 2 {
            None
        } else {
            Some(self.extended.wrapping_add(u32::from(ahead)))
        }
    }
}

impl Default for FrameClock {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_frames_across_the_wrap() {
        let mut clock = FrameClock::new();
        clock.update(2046, 0);
        clock.update(2047, 1000);
        clock.update(0, 2000);
        clock.update(3, 5000);
        assert_eq!(clock.extended(), 5);
        assert_eq!(clock.raw(), 3);
    }

    #[test]
    fn fraction_tracks_time_since_the_frame_began_and_saturates() {
        let mut clock = FrameClock::new();
        clock.update(10, 1_000_000);
        assert_eq!(clock.fraction(1_000_000), 0);
        assert_eq!(clock.fraction(1_000_500), 32768);
        assert_eq!(clock.fraction(1_005_000), ((999u32 << 16) / 1000) as u16);
    }

    #[test]
    fn fraction_survives_timer_wrap() {
        let mut clock = FrameClock::new();
        clock.update(1, u32::MAX - 99);
        assert_eq!(clock.fraction(150), ((250u32 << 16) / 1000) as u16);
    }

    #[test]
    fn extend_maps_future_frames_and_rejects_past_ones() {
        let mut clock = FrameClock::new();
        clock.update(2000, 0);
        clock.update(2040, 40_000);
        assert_eq!(clock.extend(2040), Some(40));
        assert_eq!(clock.extend(100), Some(40 + 108));
        assert_eq!(clock.extend(2039), None);
    }
}
