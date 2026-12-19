#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct MotionSegment {
    pub target_phase: i32,
    pub duration_ticks: u32,
    pub amplitude: u16,
}

impl MotionSegment {
    pub const fn new(target_phase: i32, duration_ticks: u32, amplitude: u16) -> Self {
        Self {
            target_phase,
            duration_ticks,
            amplitude,
        }
    }
}

pub struct SegmentQueue<const N: usize> {
    buffer: [Option<MotionSegment>; N],
    head: usize,
    tail: usize,
    len: usize,
}

impl<const N: usize> SegmentQueue<N> {
    pub const fn new() -> Self {
        Self {
            buffer: [None; N],
            head: 0,
            tail: 0,
            len: 0,
        }
    }

    pub fn push(&mut self, segment: MotionSegment) -> Result<(), MotionSegment> {
        if self.len == N {
            return Err(segment);
        }
        self.buffer[self.tail] = Some(segment);
        self.tail = (self.tail + 1) % N;
        self.len += 1;
        Ok(())
    }

    pub fn pop(&mut self) -> Option<MotionSegment> {
        if self.len == 0 {
            return None;
        }
        let segment = self.buffer[self.head].take();
        self.head = (self.head + 1) % N;
        self.len -= 1;
        segment
    }

    pub fn peek(&self) -> Option<&MotionSegment> {
        self.buffer[self.head].as_ref()
    }

    pub fn clear(&mut self) {
        self.buffer = [None; N];
        self.head = 0;
        self.tail = 0;
        self.len = 0;
    }

    pub const fn len(&self) -> usize {
        self.len
    }

    pub const fn is_empty(&self) -> bool {
        self.len == 0
    }

    pub const fn is_full(&self) -> bool {
        self.len == N
    }
}
impl<const N: usize> Default for SegmentQueue<N> {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_empty_pop() {
        let mut queue = SegmentQueue::<2>::new();
        assert_eq!(queue.pop(), None);
    }

    #[test]
    fn test_empty_peek() {
        let queue = SegmentQueue::<2>::new();
        assert_eq!(queue.peek(), None);
    }

    #[test]
    fn test_fifo_order() {
        let mut queue = SegmentQueue::<3>::new();
        let segment1 = MotionSegment {
            target_phase: 10,
            duration_ticks: 100,
            amplitude: 50,
        };
        let segment2 = MotionSegment {
            target_phase: 20,
            duration_ticks: 200,
            amplitude: 60,
        };
        let segment3 = MotionSegment {
            target_phase: 30,
            duration_ticks: 300,
            amplitude: 70,
        };

        queue.push(segment1).unwrap();
        queue.push(segment2).unwrap();
        queue.push(segment3).unwrap();

        assert_eq!(queue.pop(), Some(segment1));
        assert_eq!(queue.pop(), Some(segment2));
        assert_eq!(queue.pop(), Some(segment3));
    }

    #[test]
    fn test_full_push() {
        let mut queue = SegmentQueue::<2>::new();
        let segment1 = MotionSegment {
            target_phase: 10,
            duration_ticks: 100,
            amplitude: 50,
        };
        let segment2 = MotionSegment {
            target_phase: 20,
            duration_ticks: 200,
            amplitude: 60,
        };

        queue.push(segment1).unwrap();
        queue.push(segment2).unwrap();
        let result = queue.push(segment1);
        assert_eq!(result, Err(segment1));
        assert_eq!(queue.len(), 2);
    }

    #[test]
    fn test_clear() {
        let mut queue = SegmentQueue::<2>::new();
        queue
            .push(MotionSegment {
                target_phase: 10,
                duration_ticks: 100,
                amplitude: 50,
            })
            .unwrap();
        queue.clear();
        assert_eq!(queue.len(), 0);
    }
}
