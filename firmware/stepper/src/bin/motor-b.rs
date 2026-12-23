#![no_std]
#![no_main]

use panic_reset as _;

#[embassy_executor::main]
async fn main(_spawner: embassy_executor::Spawner) {
    stepper::run(embassy_rp::init(Default::default()), protocol::Role::MotorB).await
}
