//! Fixed-rate tick interrupt on TIMER alarm 1 and the USB frame counter.
//!
//! Alarm 0 belongs to the embassy time driver. Each binary defines the
//! `TIMER_IRQ_1` handler and calls [`acknowledge`] first thing.

use core::sync::atomic::{AtomicU32, Ordering};

use embassy_rp::interrupt::{self, InterruptExt, Priority};
use embassy_rp::pac;

const ALARM: usize = 1;

static PERIOD_US: AtomicU32 = AtomicU32::new(50);

/// Microsecond timer, low 32 bits.
#[inline(always)]
pub fn now_us() -> u32 {
    pac::TIMER.timerawl().read()
}

/// The 11-bit frame number of the last USB start-of-frame packet.
#[inline(always)]
pub fn usb_frame() -> u16 {
    pac::USB.sof_rd().read().count()
}

/// Start calling `TIMER_IRQ_1` every `period_us`.
pub fn start(period_us: u32) {
    PERIOD_US.store(period_us, Ordering::Relaxed);
    pac::TIMER.alarm(ALARM).write_value(now_us().wrapping_add(period_us));
    pac::TIMER.inte().modify(|w| w.set_alarm(ALARM, true));
    interrupt::TIMER_IRQ_1.set_priority(Priority::P0);
    unsafe { interrupt::TIMER_IRQ_1.enable() };
}

/// Clear the interrupt and schedule the next one without accumulating drift.
#[inline(always)]
pub fn acknowledge() {
    pac::TIMER.intr().write(|w| w.set_alarm(ALARM, true));
    let period = PERIOD_US.load(Ordering::Relaxed);
    let mut next = pac::TIMER.alarm(ALARM).read().wrapping_add(period);
    if (next.wrapping_sub(now_us()) as i32) <= 0 {
        // Fell behind; skip ahead rather than wait for the timer to wrap.
        next = now_us().wrapping_add(period);
    }
    pac::TIMER.alarm(ALARM).write_value(next);
}
