//! TIMER alarm 1. Alarm 0 belongs to the embassy time driver. The `TIMER_IRQ_1`
//! handler in each binary must call [`acknowledge`] first.

use core::sync::atomic::{AtomicU32, Ordering};

use embassy_rp::interrupt::{self, InterruptExt, Priority};
use embassy_rp::pac;

const ALARM: usize = 1;

static PERIOD_US: AtomicU32 = AtomicU32::new(50);

#[inline(always)]
pub fn now_us() -> u32 {
    pac::TIMER.timerawl().read()
}

#[inline(always)]
pub fn usb_frame() -> u16 {
    pac::USB.sof_rd().read().count()
}

pub fn start(period_us: u32) {
    PERIOD_US.store(period_us, Ordering::Relaxed);
    pac::TIMER.alarm(ALARM).write_value(now_us().wrapping_add(period_us));
    pac::TIMER.inte().modify(|w| w.set_alarm(ALARM, true));
    interrupt::TIMER_IRQ_1.set_priority(Priority::P0);
    unsafe { interrupt::TIMER_IRQ_1.enable() };
}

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
