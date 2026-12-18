use std::env;
use std::fs;
use std::path::Path;

/// Half-wave sine used by the H-bridge PWM.
///
/// Matches `lutgen.js`: 1024 samples of `round(2048 * sin(pi * i / 1023))`.
fn main() {
    let mut entries = String::new();
    for i in 0..1024 {
        let angle = std::f64::consts::PI * (i as f64) / 1023.0;
        let value = (2048.0 * angle.sin() + 0.5).floor() as u16;
        entries.push_str(&format!("{value}, "));
        if i % 16 == 15 {
            entries.push('\n');
        }
    }

    let dest = Path::new(&env::var("OUT_DIR").unwrap()).join("sine_lut.rs");
    fs::write(
        dest,
        format!("pub static SINE_LUT: [u16; 1024] = [\n{entries}];\n"),
    )
    .unwrap();

    println!("cargo:rerun-if-changed=build.rs");
}
