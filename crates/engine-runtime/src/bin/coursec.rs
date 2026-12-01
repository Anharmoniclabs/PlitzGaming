//! Offline asset cooker. Input and output filenames are explicit.
use engine_runtime::Course;
use std::{env, fs, path::PathBuf};
fn run() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args_os().skip(1).map(PathBuf::from).collect();
    if args.len() != 2 {
        return Err("usage: coursec SOURCE.course OUTPUT.pack".into());
    }
    let bytes = Course::from_source(&fs::read_to_string(&args[0])?)?.encode()?;
    let verified = Course::decode(&bytes)?;
    let mut output = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&args[1])?;
    use std::io::Write;
    if let Err(error) = output.write_all(&bytes).and_then(|_| output.sync_all()) {
        drop(output);
        let _ = fs::remove_file(&args[1]);
        return Err(error.into());
    }
    println!(
        "Cooked {} pads in {} bytes.",
        verified.pads.len(),
        bytes.len()
    );
    Ok(())
}
fn main() {
    if let Err(error) = run() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
