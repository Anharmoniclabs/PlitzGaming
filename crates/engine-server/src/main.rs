use engine_core::{Game, HZ};
use engine_server::prediction::{Correction, Predictor};
use engine_server::protocol::{ClientPacket, Controls, ServerPacket, MAX_PACKET};
use engine_server::{drive, Session};
use std::error::Error;
use std::io;
use std::net::{SocketAddr, UdpSocket};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use std::{env, thread};

type Result<T> = std::result::Result<T, Box<dyn Error>>;
const DEFAULT_ADDR: &str = "127.0.0.1:41730";
const SEED: u32 = 42;

fn serve(addr: SocketAddr) -> Result<()> {
    let mut session = Session::bind(addr, SEED)?;
    println!(
        "PLITZ authority listening on {} at {HZ} Hz",
        session.addr()?
    );
    let mut deadline = Instant::now();
    let period = Duration::from_nanos(1_000_000_000 / u64::from(HZ));
    let mut late_streak = 0;
    loop {
        session.advance()?;
        deadline += period;
        let now = Instant::now();
        if let Some(delay) = deadline.checked_duration_since(now) {
            thread::sleep(delay);
            late_streak = 0;
        } else {
            late_streak += 1;
            if late_streak >= 4 {
                // Retain simulation tick ordering and shed excess wall-time debt.
                eprintln!(
                    "authority late by {:?}; resynchronizing clock",
                    now - deadline
                );
                deadline = now;
                late_streak = 0;
            }
        }
    }
}
fn probe(addr: SocketAddr, requested_ticks: u64) -> Result<()> {
    let bind = if addr.is_ipv4() {
        "0.0.0.0:0"
    } else {
        "[::]:0"
    };
    let socket = UdpSocket::bind(bind)?;
    socket.connect(addr)?;
    socket.set_read_timeout(Some(Duration::from_millis(4)))?;
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH)?.subsec_nanos();
    let mut buf = [0; MAX_PACKET];
    let start = Instant::now();
    let mut last_hello = None;
    let mut id = None;
    let mut predictor: Option<Predictor> = None;
    let mut corrections = 0u64;
    let mut first_tick = None;
    let mut last_tick = None;
    let mut next_input = Instant::now();
    let timeout = Duration::from_secs(4) + Duration::from_millis(requested_ticks * 25);
    while start.elapsed() < timeout {
        let now = Instant::now();
        if let Some(p) = &mut predictor {
            let period = Duration::from_nanos(1_000_000_000 / u64::from(HZ));
            for _ in 0..4 {
                if now < next_input {
                    break;
                }
                let input = p.input(Controls {
                    steer: 0,
                    buttons: 1,
                });
                socket.send(&input.encode())?;
                next_input += period;
            }
            if next_input < now {
                next_input = now + period;
            }
        } else if last_hello
            .is_none_or(|sent| now.duration_since(sent) >= Duration::from_millis(200))
        {
            socket.send(&ClientPacket::Hello { nonce }.encode())?;
            last_hello = Some(now);
        }
        let len = match socket.recv(&mut buf) {
            Ok(n) => n,
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::TimedOut
                        | io::ErrorKind::WouldBlock
                        | io::ErrorKind::Interrupted
                ) =>
            {
                continue
            }
            Err(e) => return Err(e.into()),
        };
        match ServerPacket::decode(&buf[..len]) {
            Some(ServerPacket::Welcome {
                nonce: reply,
                id: assigned,
                seed,
            }) if reply == nonce && id.is_none() => {
                id = Some(assigned);
                predictor = Some(Predictor::new(assigned, seed));
                next_input = Instant::now();
                println!("Joined race as {assigned}, track seed {seed}");
            }
            Some(message @ ServerPacket::Baseline { .. }) => {
                if let Some(p) = &mut predictor {
                    match p.reconcile(&message) {
                        Ok(Correction::Ignored) => {}
                        Ok(_) => corrections += 1,
                        Err(error) => {
                            return Err(format!("invalid authoritative baseline: {error:?}").into())
                        }
                    }
                }
            }
            Some(ServerPacket::Snapshot { tick, racers })
                if last_tick.is_none_or(|old| tick > old) =>
            {
                if let Some(me) = racers.iter().find(|r| Some(r.id) == id) {
                    let first = *first_tick.get_or_insert(tick);
                    let elapsed = tick - first;
                    if last_tick.is_none() || elapsed % 30 == 0 || elapsed >= requested_ticks {
                        println!(
                            "tick {tick}, {} racers, input {}, distance {:.2} m, speed {:.2} m/s",
                            racers.len(),
                            me.applied_input,
                            me.distance,
                            me.speed
                        );
                    }
                    last_tick = Some(tick);
                    if elapsed >= requested_ticks && me.applied_input > 0 && corrections > 0 {
                        let p = predictor.as_ref().expect("assigned client");
                        println!("Accepted {corrections} baselines, {} pending inputs, predicted {:.2} m",p.pending(),p.predicted().snapshot().distance);
                        socket.send(&ClientPacket::Leave { id: me.id }.encode())?;
                        return Ok(());
                    }
                }
            }
            _ => {}
        }
    }
    Err("timed out waiting for authoritative progress".into())
}
fn profile(ticks: u64) -> Result<()> {
    if !(1..=1_000_000).contains(&ticks) {
        return Err("profile ticks must be 1 through 1000000".into());
    }
    let mut game = Game::new(SEED);
    let mut samples = Vec::with_capacity(ticks as usize);
    let mut signature = 0u64;
    for i in 0..ticks {
        let input = Controls {
            steer: if (i / 90) % 2 == 0 { 12 } else { -12 },
            buttons: if i % 420 < 60 { 5 } else { 1 },
        };
        let start = Instant::now();
        drive(&mut game, input);
        let s = std::hint::black_box(game.snapshot());
        samples.push(start.elapsed().as_nanos() as u64);
        for bits in [
            s.distance.to_bits(),
            s.lateral.to_bits(),
            s.speed.to_bits(),
            s.events,
            s.ticks,
        ] {
            signature = signature.rotate_left(7) ^ u64::from(bits);
        }
        if s.finished {
            game.restart();
        }
    }
    samples.sort_unstable();
    let mean = samples.iter().map(|&n| u128::from(n)).sum::<u128>() / u128::from(ticks);
    let percentile = |p: usize| samples[(samples.len() * p).div_ceil(100) - 1];
    println!("Simulation + state extraction: {ticks} ticks, mean {mean} ns, p50 {} ns, p95 {} ns, p99 {} ns, state signature {signature:016x}",percentile(50),percentile(95),percentile(99));
    Ok(())
}
fn main() -> Result<()> {
    let mut args = env::args().skip(1);
    match args.next().as_deref() {
        Some("serve") => serve(args.next().as_deref().unwrap_or(DEFAULT_ADDR).parse()?),
        Some("probe") => {
            let addr = args.next().as_deref().unwrap_or(DEFAULT_ADDR).parse()?;
            let ticks = args.next().as_deref().unwrap_or("180").parse()?;
            if !(1..=36_000).contains(&ticks) {
                return Err("probe ticks must be 1 through 36000".into());
            }
            probe(addr, ticks)
        }
        Some("profile") => profile(args.next().as_deref().unwrap_or("10000").parse()?),
        _ => Err("use serve [address], probe [address] [ticks], or profile [ticks]".into()),
    }
}
