//! Output one native simulation save per input tick for the browser parity fixture.
use engine_core::Game;
use std::io::{self, Read, Write};

fn main() -> io::Result<()> {
    const FIXTURE_SIZE: usize = 10_000 * 4;
    let mut controls = Vec::new();
    io::stdin()
        .take((FIXTURE_SIZE + 1) as u64)
        .read_to_end(&mut controls)?;
    if controls.len() != FIXTURE_SIZE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "expected 10,000 four-byte controls",
        ));
    }
    let mut game = Game::new(237);
    let mut out = io::BufWriter::new(io::stdout().lock());
    for tick in controls.chunks_exact(4) {
        game.step(
            f32::from(tick[0]) / 8.0,
            f32::from(tick[1] as i8) / 8.0,
            f32::from(tick[2]) / 8.0,
            tick[3] != 0,
        );
        out.write_all(&game.save_session())?;
    }
    out.flush()
}
