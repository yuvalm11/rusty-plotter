#![no_std]

pub mod link;
pub mod pixel;
pub mod tick;

pub use link::{serve, Handler};

pub const FIRMWARE_VERSION: [u8; 2] = [0, 1];

/// pid.codes test VID/PID, shared by all three boards; the app tells them
/// apart with the `Hello` command.
pub const USB_VID: u16 = 0x1209;
pub const USB_PID: u16 = 0x0001;

pub fn reboot_to_bootloader() -> ! {
    embassy_rp::rom_data::reset_to_usb_boot(0, 0);
    #[allow(clippy::empty_loop)]
    loop {}
}
