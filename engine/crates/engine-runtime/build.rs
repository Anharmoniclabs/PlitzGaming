#[path = "src/format.rs"]
mod format;
use std::{env, fs, path::PathBuf};
fn main() {
    let source = "../../../games/slipstream/assets/course/meridian.course";
    println!("cargo:rerun-if-changed={source}");
    println!("cargo:rerun-if-changed=src/format.rs");
    let text = fs::read_to_string(source).expect("read default course");
    let bytes = format::Course::from_source(&text)
        .and_then(|c| c.encode())
        .expect("cook course");
    format::Course::decode(&bytes).expect("verify cooked course");
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("meridian.pack"),
        bytes,
    )
    .expect("write cooked course");
}
