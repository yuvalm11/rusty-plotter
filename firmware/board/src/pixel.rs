//! Underside NeoPixel on the XIAO RP2040. GPIO11 turns its power on, GPIO12 is the data pin.

use embassy_rp::bind_interrupts;
use embassy_rp::dma::InterruptHandler as DmaIrq;
use embassy_rp::gpio::{Level, Output};
use embassy_rp::peripherals::{DMA_CH0, PIO0, PIN_11, PIN_12};
use embassy_rp::pio::InterruptHandler as PioIrq;
use embassy_rp::pio::Pio;
use embassy_rp::pio_programs::ws2812::{Grb, PioWs2812, PioWs2812Program};
use embassy_rp::Peri;
use embassy_time::Timer;
use smart_leds::RGB8;

bind_interrupts!(struct Irqs {
    PIO0_IRQ_0 => PioIrq<PIO0>;
    DMA_IRQ_0 => DmaIrq<DMA_CH0>;
});

const GREEN: RGB8 = RGB8 { r: 0, g: 100, b: 0 };
const OFF: RGB8 = RGB8 { r: 0, g: 0, b: 0 };

/// Toggle the pixel green and off. `half_ms` is how long each half of the blink lasts.
pub async fn blink(
    pio: Peri<'static, PIO0>,
    dma: Peri<'static, DMA_CH0>,
    data: Peri<'static, PIN_12>,
    power: Peri<'static, PIN_11>,
    mut half_ms: impl FnMut() -> u64,
) -> ! {
    let _power = Output::new(power, Level::High);
    let mut pio = Pio::new(pio, Irqs);
    let program = PioWs2812Program::new(&mut pio.common);
    let mut led = PioWs2812::<PIO0, 0, 1, Grb>::new(&mut pio.common, pio.sm0, dma, Irqs, data, &program);
    let mut on = false;
    loop {
        on = !on;
        led.write(&[if on { GREEN } else { OFF }]).await;
        Timer::after_millis(half_ms()).await;
    }
}
