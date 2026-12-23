//! Frame-locked playback of a host-planned sample stream.
//!
//! The host plans the whole trajectory and sends one sample per USB frame
//! (1 kHz). Sample `k` is the position at the start of frame `start + k`; the
//! tick interrupt interpolates linearly to sample `k + 1` within the frame.
//! Every board that is started on the same frame therefore follows the same
//! timeline without any clock exchange.

/// Why a channel stopped. A faulted channel holds its position until halted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Fault {
    /// Playback reached a sample the host had not sent yet.
    Underrun = 1,
    /// Samples arrived with an index other than the next expected one.
    OutOfOrder = 2,
    /// More samples were sent than fit in the buffer.
    Overflow = 3,
    /// Two consecutive samples (or the first sample and the current
    /// position) are further apart than the allowed step.
    Jump = 4,
    /// The requested start frame had already passed.
    LateStart = 5,
    /// The limit switch tripped while halt-on-limit was armed.
    Limit = 6,
    /// The pen did not reach its up switch in time.
    PenTimeout = 7,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    /// Holding position; may be buffering samples for the next stream.
    Idle,
    /// Waiting for the start frame.
    Armed,
    Running,
    Faulted(Fault),
}

impl State {
    pub fn code(self) -> u8 {
        match self {
            State::Idle => 0,
            State::Armed => 1,
            State::Running => 2,
            State::Faulted(_) => 3,
        }
    }

    pub fn fault(self) -> Option<Fault> {
        match self {
            State::Faulted(fault) => Some(fault),
            _ => None,
        }
    }
}

/// Command rejected because the channel is in the wrong state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Busy;

pub struct Channel<const N: usize> {
    buf: [i32; N],
    /// Index of the next sample the host should send.
    received: u32,
    /// Index of the sample currently being played.
    cursor: u32,
    finished: bool,
    start: u32,
    state: State,
    position: i32,
    max_step: u32,
}

impl<const N: usize> Channel<N> {
    /// `max_step` bounds the change between consecutive samples; anything
    /// larger is treated as corrupt data rather than a real move.
    pub const fn new(max_step: u32) -> Self {
        Self {
            buf: [0; N],
            received: 0,
            cursor: 0,
            finished: false,
            start: 0,
            state: State::Idle,
            position: 0,
            max_step,
        }
    }

    pub fn state(&self) -> State {
        self.state
    }

    pub fn position(&self) -> i32 {
        self.position
    }

    /// Index of the next sample the host should send.
    pub fn received(&self) -> u32 {
        self.received
    }

    /// Index of the sample being played (or the stream length once done).
    pub fn cursor(&self) -> u32 {
        self.cursor
    }

    /// Samples that can still be pushed without overflowing.
    pub fn free(&self) -> u32 {
        N as u32 - (self.received - self.cursor)
    }

    /// Redefine the current position without moving. Only while idle with
    /// nothing buffered for the next stream.
    pub fn set_position(&mut self, position: i32) -> Result<(), Busy> {
        if self.state != State::Idle || self.cursor != self.received {
            return Err(Busy);
        }
        self.position = position;
        Ok(())
    }

    /// Append samples. `first` must be the index of the first sample; a new
    /// stream starts at index 0 while idle.
    pub fn push(&mut self, first: u32, samples: &[i32]) -> Result<(), Fault> {
        match self.state {
            State::Faulted(fault) => return Err(fault),
            State::Idle if first == 0 => {
                self.received = 0;
                self.cursor = 0;
                self.finished = false;
            }
            _ => {}
        }
        if first != self.received || self.finished {
            return Err(self.fault(Fault::OutOfOrder));
        }
        if samples.len() as u32 > self.free() {
            return Err(self.fault(Fault::Overflow));
        }
        for &sample in samples {
            let previous = if self.received == 0 {
                self.position
            } else {
                self.buf[self.slot(self.received - 1)]
            };
            if sample.abs_diff(previous) > self.max_step {
                return Err(self.fault(Fault::Jump));
            }
            let slot = self.slot(self.received);
            self.buf[slot] = sample;
            self.received += 1;
        }
        Ok(())
    }

    /// Begin playback at extended frame `start_frame`.
    pub fn start(&mut self, start_frame: u32) -> Result<(), Busy> {
        if self.state != State::Idle || self.received == 0 {
            return Err(Busy);
        }
        self.start = start_frame;
        self.cursor = 0;
        self.state = State::Armed;
        Ok(())
    }

    /// No more samples follow; finish cleanly at the last one.
    pub fn finish(&mut self) {
        self.finished = true;
    }

    /// Stop immediately, hold the current position, drop buffered samples,
    /// and clear any fault.
    pub fn halt(&mut self) {
        self.state = State::Idle;
        self.received = 0;
        self.cursor = 0;
        self.finished = false;
    }

    /// Stop and hold the current position until halted.
    pub fn fault(&mut self, fault: Fault) -> Fault {
        self.state = State::Faulted(fault);
        fault
    }

    /// Advance to `frame` (extended) and `fraction` (0..=65535) through it.
    /// Returns the position to output.
    pub fn tick(&mut self, frame: u32, fraction: u16) -> i32 {
        if self.state == State::Armed {
            if (frame.wrapping_sub(self.start) as i32) < 0 {
                return self.position;
            }
            self.state = State::Running;
        }
        if self.state != State::Running {
            return self.position;
        }

        let k = frame.wrapping_sub(self.start);
        let last = self.received.wrapping_sub(1);
        if self.received != 0 && k < last {
            let a = self.buf[self.slot(k)];
            let b = self.buf[self.slot(k + 1)];
            self.cursor = k;
            self.position = a + ((i64::from(b - a) * i64::from(fraction)) >> 16) as i32;
        } else if self.finished {
            if self.received != 0 {
                self.position = self.buf[self.slot(last)];
            }
            self.cursor = self.received;
            self.state = State::Idle;
        } else {
            if self.received != 0 && k == last {
                self.position = self.buf[self.slot(last)];
            }
            self.cursor = k.min(self.received);
            self.fault(Fault::Underrun);
        }
        self.position
    }

    fn slot(&self, index: u32) -> usize {
        index as usize % N
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HALF: u16 = 32768;

    fn running(samples: &[i32]) -> Channel<8> {
        let mut channel = Channel::<8>::new(1000);
        channel.push(0, samples).unwrap();
        channel.start(100).unwrap();
        channel
    }

    #[test]
    fn holds_until_the_start_frame_then_interpolates() {
        let mut channel = running(&[0, 100, 300]);
        assert_eq!(channel.tick(99, HALF), 0);
        assert_eq!(channel.state(), State::Armed);
        assert_eq!(channel.tick(100, 0), 0);
        assert_eq!(channel.tick(100, HALF), 50);
        assert_eq!(channel.tick(101, HALF), 200);
        assert_eq!(channel.state(), State::Running);
    }

    #[test]
    fn finishes_exactly_on_the_last_sample() {
        let mut channel = running(&[0, 100, 300]);
        channel.finish();
        channel.tick(101, 65535);
        assert_eq!(channel.tick(102, 0), 300);
        assert_eq!(channel.state(), State::Idle);
        assert_eq!(channel.cursor(), 3);
        assert_eq!(channel.tick(110, HALF), 300);
    }

    #[test]
    fn running_out_of_samples_without_finish_is_an_underrun() {
        let mut channel = running(&[0, 100, 300]);
        channel.tick(101, HALF);
        assert_eq!(channel.tick(102, HALF), 300);
        assert_eq!(channel.state(), State::Faulted(Fault::Underrun));
        assert_eq!(channel.tick(103, HALF), 300);
    }

    #[test]
    fn negative_moves_interpolate_symmetrically() {
        let mut channel = running(&[0, -100, -300]);
        assert_eq!(channel.tick(100, HALF), -50);
        assert_eq!(channel.tick(101, HALF), -200);
    }

    #[test]
    fn ring_buffer_reuses_played_slots() {
        let mut channel = Channel::<4>::new(1000);
        channel.push(0, &[0, 1, 2, 3]).unwrap();
        assert_eq!(channel.free(), 0);
        channel.start(0).unwrap();
        channel.tick(2, 0);
        assert_eq!(channel.free(), 2);
        channel.push(4, &[4, 5]).unwrap();
        channel.finish();
        assert_eq!(channel.tick(4, HALF), 4);
        assert_eq!(channel.tick(5, 0), 5);
        assert_eq!(channel.state(), State::Idle);
    }

    #[test]
    fn overflow_out_of_order_and_jumps_fault() {
        let mut channel = Channel::<4>::new(1000);
        assert_eq!(channel.push(0, &[0, 1, 2, 3, 4]), Err(Fault::Overflow));

        let mut channel = Channel::<4>::new(1000);
        channel.push(0, &[0, 1]).unwrap();
        assert_eq!(channel.push(3, &[3]), Err(Fault::OutOfOrder));

        let mut channel = Channel::<4>::new(1000);
        assert_eq!(channel.push(0, &[0, 1001]), Err(Fault::Jump));

        let mut channel = Channel::<4>::new(1000);
        channel.set_position(5000).unwrap();
        assert_eq!(channel.push(0, &[0]), Err(Fault::Jump));
    }

    #[test]
    fn halt_clears_faults_and_keeps_position() {
        let mut channel = running(&[0, 100, 300]);
        channel.tick(101, HALF);
        channel.fault(Fault::Limit);
        assert_eq!(channel.push(3, &[300]), Err(Fault::Limit));
        channel.halt();
        assert_eq!(channel.state(), State::Idle);
        assert_eq!(channel.position(), 200);
        channel.push(0, &[200, 250]).unwrap();
    }

    #[test]
    fn set_position_only_when_nothing_is_buffered() {
        let mut channel = Channel::<4>::new(1000);
        channel.set_position(42).unwrap();
        channel.push(0, &[42]).unwrap();
        assert_eq!(channel.set_position(0), Err(Busy));
        channel.halt();
        channel.set_position(0).unwrap();

        let mut channel = running(&[0, 100]);
        channel.finish();
        channel.tick(101, 0);
        channel.set_position(7).unwrap();
    }

    #[test]
    fn a_new_stream_after_completion_starts_from_the_held_position() {
        let mut channel = running(&[0, 100]);
        channel.finish();
        channel.tick(101, 0);
        assert_eq!(channel.state(), State::Idle);
        channel.push(0, &[100, 150]).unwrap();
        channel.start(200).unwrap();
        assert_eq!(channel.tick(200, HALF), 125);
    }
}
