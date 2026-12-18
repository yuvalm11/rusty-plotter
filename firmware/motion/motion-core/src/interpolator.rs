#![no_std]

use crate::MotionSegment;
use crate::PhaseOutput;
use crate::CoilDirection;
use crate::phase_output;
use crate::SegmentQueue;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct CoilOutputs {
    pub coil_a: u16,
    pub coil_b: u16,
    pub dir_a: bool,
    pub dir_b: bool,
}

pub struct InterpolatorState {
    phase: i32,
    active_segment: Option<MotionSegment>,
    elapsed_ticks: u32,
}

impl InterpolatorState {
    pub const fn new() -> Self {
        InterpolatorState {
            phase: 0,
            active_segment: None,
            elapsed_ticks: 0,
        }
    }

    pub fn is_idle(&self) -> bool {
        self.active_segment.is_none()
    }

    pub fn step_tick<const N: usize>(&mut self, queue: &mut SegmentQueue<N>) -> Option<CoilOutputs> {
        if self.active_segment.is_none() {
            self.active_segment = queue.pop();
            if self.active_segment.is_none() {
                return None;
            }
        }

        self.elapsed_ticks += 1;

        let segment = self.active_segment.as_mut().unwrap();
        let step = if segment.duration_ticks == 0 {
            0
        } else {
            (segment.target_phase - self.phase) / segment.duration_ticks
        };
        self.phase += step;

        let outputs = phase_output(self.phase, segment.amplitude);
        let coil_outputs = CoilOutputs {
            coil_a: outputs.a.duty,
            coil_b: outputs.b.duty,
            dir_a: outputs.a.direction != CoilDirection::Off,
            dir_b: outputs.b.direction != CoilDirection::Off,
        };

        Some(coil_outputs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_idle_queue_returns_none() {
        let mut queue = SegmentQueue::<2>::new();
        let mut state = InterpolatorState::new();
        assert_eq!(state.step_tick::<2>(&mut queue), None);
    }
}
