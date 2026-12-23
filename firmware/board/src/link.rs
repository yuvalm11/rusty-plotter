//! USB CDC-ACM link to the app: framed commands in, replies and a periodic
//! status report out.

use embassy_futures::join::join;
use embassy_futures::select::{select, Either};
use embassy_rp::peripherals::USB;
use embassy_rp::usb::{Driver, InterruptHandler};
use embassy_rp::{bind_interrupts, Peri};
use embassy_sync::blocking_mutex::raw::NoopRawMutex;
use embassy_sync::channel::Channel;
use embassy_time::{Duration, Ticker};
use embassy_usb::class::cdc_acm::{CdcAcmClass, Receiver, Sender, State};
use embassy_usb::driver::EndpointError;
use embassy_usb::{Builder, Config};
use protocol::{
    encode_frame, max_frame_len, nack, Command, DecodeError, FrameReader, Report, Role, Status,
    MAX_PAYLOAD,
};

bind_interrupts!(struct Irqs {
    USBCTRL_IRQ => InterruptHandler<USB>;
});

const PACKET: u16 = 64;
const STATUS_PERIOD: Duration = Duration::from_millis(20);
const REPORT_MAX: usize = 32;

/// Board-specific behaviour behind the link.
pub trait Handler {
    /// Apply a command. Returns a reply to send, if any.
    fn command(&self, command: Command<'_>) -> Option<Report>;
    /// Current status, sent every 20 ms and on request.
    fn status(&self) -> Status;
}

/// Run the USB device and serve the app forever.
pub async fn serve(usb: Peri<'static, USB>, role: Role, handler: &impl Handler) -> ! {
    let mut config = Config::new(crate::USB_VID, crate::USB_PID);
    config.manufacturer = Some("rusty-plotter");
    config.product = Some(match role {
        Role::MotorA => "rusty-plotter motor A",
        Role::MotorB => "rusty-plotter motor B",
        Role::Pen => "rusty-plotter pen",
    });
    config.serial_number = Some(role.name());
    config.max_power = 100;
    config.max_packet_size_0 = 64;
    config.device_class = 0xEF;
    config.device_sub_class = 0x02;
    config.device_protocol = 0x01;
    config.composite_with_iads = true;

    let mut config_descriptor = [0; 256];
    let mut bos_descriptor = [0; 256];
    let mut msos_descriptor = [0; 256];
    let mut control_buf = [0; 64];
    let mut state = State::new();
    let mut builder = Builder::new(
        Driver::new(usb, Irqs),
        config,
        &mut config_descriptor,
        &mut bos_descriptor,
        &mut msos_descriptor,
        &mut control_buf,
    );
    let class = CdcAcmClass::new(&mut builder, &mut state, PACKET);
    let mut device = builder.build();
    let (mut tx, mut rx) = class.split();
    let replies = Channel::<NoopRawMutex, Report, 8>::new();

    let io = async {
        loop {
            rx.wait_connection().await;
            select(
                read_loop(&mut rx, handler, &replies),
                write_loop(&mut tx, handler, &replies),
            )
            .await;
        }
    };
    join(device.run(), io).await;
    unreachable!()
}

async fn read_loop<'d>(
    rx: &mut Receiver<'d, Driver<'d, USB>>,
    handler: &impl Handler,
    replies: &Channel<NoopRawMutex, Report, 8>,
) -> EndpointError {
    let mut reader = FrameReader::<{ max_frame_len(MAX_PAYLOAD) }>::new();
    let mut packet = [0u8; PACKET as usize];
    loop {
        let n = match rx.read_packet(&mut packet).await {
            Ok(n) => n,
            Err(error) => return error,
        };
        for &byte in &packet[..n] {
            let reply = match reader.push(byte) {
                None => continue,
                Some(Ok(payload)) => match Command::decode(payload) {
                    Ok(command) => handler.command(command),
                    Err(error) => Some(Report::Nack {
                        command: payload.first().copied().unwrap_or(0),
                        reason: match error {
                            DecodeError::UnknownMessage(_) => nack::UNSUPPORTED,
                            _ => nack::MALFORMED,
                        },
                    }),
                },
                Some(Err(_)) => Some(Report::Nack {
                    command: 0,
                    reason: nack::BAD_CRC,
                }),
            };
            if let Some(reply) = reply {
                // A host that stopped reading must not stall command handling.
                let _ = replies.try_send(reply);
            }
        }
    }
}

async fn write_loop<'d>(
    tx: &mut Sender<'d, Driver<'d, USB>>,
    handler: &impl Handler,
    replies: &Channel<NoopRawMutex, Report, 8>,
) -> EndpointError {
    let mut ticker = Ticker::every(STATUS_PERIOD);
    loop {
        let report = match select(replies.receive(), ticker.next()).await {
            Either::First(report) => report,
            Either::Second(()) => Report::Status(handler.status()),
        };
        if let Err(error) = send(tx, &report).await {
            return error;
        }
    }
}

async fn send<'d>(tx: &mut Sender<'d, Driver<'d, USB>>, report: &Report) -> Result<(), EndpointError> {
    let mut payload = [0u8; REPORT_MAX];
    let n = report.encode(&mut payload);
    let mut frame = [0u8; max_frame_len(REPORT_MAX)];
    let len = encode_frame(&payload[..n], &mut frame).unwrap_or(0);
    for chunk in frame[..len].chunks(PACKET as usize) {
        tx.write_packet(chunk).await?;
    }
    if len.is_multiple_of(PACKET as usize) {
        tx.write_packet(&[]).await?;
    }
    Ok(())
}
