//! Native SDL2 target probe and small desktop player for the engine-core race.
mod sdl;
use engine_core::{track_curve, Game, Snapshot};
use sdl::{Device, Rect, Sdl};
use std::time::{Duration, Instant};

const COLORS: [[u8; 3]; 4] = [
    [239, 86, 57],
    [47, 159, 144],
    [54, 84, 159],
    [244, 199, 106],
];
const USAGE:&str="engine-platform [--probe | --play] [--dummy] [--duration-ms N] [--demo]\nProbe draws, verifies and presents a color pattern. Play uses WASD/arrows, Space to boost, P to pause, R to restart and Esc to quit.";

#[derive(Default)]
struct Options {
    play: bool,
    dummy: bool,
    demo: bool,
    duration: Option<u64>,
}
fn options(args: impl IntoIterator<Item = String>) -> Result<Options, String> {
    let mut options = Options::default();
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--probe" => options.play = false,
            "--play" => options.play = true,
            "--dummy" => options.dummy = true,
            "--demo" => options.demo = true,
            "--duration-ms" => {
                options.duration = Some(
                    args.next()
                        .ok_or("missing duration")?
                        .parse::<u64>()
                        .map_err(|_| "invalid duration")?,
                )
            }
            _ => return Err(format!("Unknown argument {arg}\n{USAGE}")),
        }
    }
    Ok(options)
}

fn device_class(d: &Device) -> &'static str {
    let name = format!("{} {}", d.renderer, d.gl_renderer).to_ascii_lowercase();
    let software_name = [
        "llvmpipe",
        "softpipe",
        "software",
        "swiftshader",
        "gdi generic",
        "microsoft basic render",
        "warp",
    ];
    if d.video == "dummy" || d.flags & 1 != 0 || software_name.iter().any(|s| name.contains(s)) {
        "software"
    } else if !d.gl_renderer.is_empty() && d.flags & 2 != 0 {
        "accelerated device reported"
    } else if d.flags & 2 != 0 {
        "accelerated backend; adapter identity unknown"
    } else {
        "unclassified"
    }
}

fn report_device(d: &Device, sdl: &Sdl) {
    println!(
        "platform={} arch={} video_driver={} available_renderers={:?}",
        std::env::consts::OS,
        std::env::consts::ARCH,
        d.video,
        d.options
    );
    println!(
        "renderer={} flags=0x{:x} class={} output={}x{}",
        d.renderer,
        d.flags,
        device_class(d),
        sdl.width,
        sdl.height
    );
    if !d.gl_renderer.is_empty() {
        println!(
            "gl_vendor={:?} gl_renderer={:?} gl_version={:?}",
            d.gl_vendor, d.gl_renderer, d.gl_version
        );
    }
    #[cfg(target_arch = "x86_64")]
    println!(
        "cpu_sse2={} cpu_avx2={} cpu_fma={}",
        std::is_x86_feature_detected!("sse2"),
        std::is_x86_feature_detected!("avx2"),
        std::is_x86_feature_detected!("fma")
    );
}

fn color_at(x: i32, y: i32, width: i32, height: i32) -> [u8; 3] {
    COLORS[usize::from(x >= width / 2) + 2 * usize::from(y >= height / 2)]
}
fn probe(sdl: &Sdl, duration: u64) -> Result<(), String> {
    let (w, h) = (sdl.width, sdl.height);
    sdl.clear(COLORS[0])?;
    for i in 0..4 {
        let x = if i % 2 == 0 { 0 } else { w / 2 };
        let y = if i < 2 { 0 } else { h / 2 };
        sdl.fill(
            Rect {
                x,
                y,
                w: if i % 2 == 0 { w / 2 } else { w - x },
                h: if i < 2 { h / 2 } else { h - y },
            },
            COLORS[i],
        )?;
    }
    // SDL's backbuffer must be read before presenting, which invalidates it.
    let data = sdl.read()?;
    for y in 0..h {
        for x in 0..w {
            let offset = 4 * ((w * y + x) as usize);
            let expected = color_at(x, y, w, h);
            if data[offset..offset + 3] != expected {
                return Err(format!("readback mismatch at ({x},{y})"));
            }
        }
    }
    sdl.present();
    println!("readback=pass rgb_pixels={} present=called", w * h);
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(duration) && !sdl.closed() {
        std::thread::sleep(Duration::from_millis(8));
    }
    Ok(())
}

fn draw_player(sdl: &Sdl, game: &Game, s: &Snapshot) -> Result<(), String> {
    let (w, h) = (sdl.width, sdl.height);
    sdl.clear([28, 49, 63])?;
    let horizon = h * 2 / 5;
    for y in (0..horizon).step_by(3) {
        let v = (y * 80 / horizon) as u8;
        sdl.fill(Rect { x: 0, y, w, h: 3 }, [36 + v, 59 + v / 2, 81 + v / 4])?;
    }
    let fx = w as f32 * 0.69;
    let lane_at = |z: f32| {
        let bend = track_curve(s.distance + z * 0.42) * z * z * 0.5;
        (w as f32 * 0.5 + fx * (bend - s.lateral) / z, fx * 8.0 / z)
    };
    for y in (horizon + 1..h).step_by(2) {
        let z = (h as f32 * 3.25) / (y - horizon) as f32;
        let (cx, hw) = lane_at(z);
        let sector = ((s.distance + z) / 12.0) as u32;
        let shade = if (sector / 3) % 2 == 0 { 0 } else { 4 };
        sdl.fill(
            Rect { x: 0, y, w, h: 2 },
            [44 + shade, 66 + shade, 61 + shade],
        )?;
        sdl.fill(
            Rect {
                x: (cx - hw) as i32,
                y,
                w: (2.0 * hw) as i32,
                h: 2,
            },
            [47 + shade, 54 + shade, 60 + shade],
        )?;
        let stripe = (hw * 0.045).max(1.0) as i32;
        let color = if sector % 2 == 0 {
            [237, 125, 77]
        } else {
            [210, 203, 170]
        };
        for edge in [cx - hw, cx + hw] {
            sdl.fill(
                Rect {
                    x: edge as i32,
                    y,
                    w: stripe,
                    h: 2,
                },
                color,
            )?;
        }
        if sector % 2 == 0 {
            for lane in [-0.34, 0.34] {
                sdl.fill(
                    Rect {
                        x: (cx + hw * lane) as i32,
                        y,
                        w: (stripe / 3).max(1),
                        h: 2,
                    },
                    [186, 189, 171],
                )?;
            }
        }
    }
    let mut rivals = Vec::new();
    for r in &s.opponents {
        let z = engine_core::wrap_distance(r.s - s.s);
        if z > 4.5 && z < 290.0 && s.visible & (1 << r.id) != 0 {
            rivals.push((z, *r));
        }
    }
    rivals.sort_by(|a, b| b.0.total_cmp(&a.0));
    for (z, r) in rivals {
        let (center, _) = lane_at(z);
        let x = (center + fx * r.lateral / z) as i32;
        let y = horizon + (h as f32 * 3.25 / z) as i32;
        let side = (fx * 1.25 / z) as i32;
        sdl.fill(
            Rect {
                x: x - side,
                y: y - side / 2,
                w: 2 * side,
                h: (side / 2).max(2),
            },
            [102, 205, 185],
        )?;
    }
    let x = w / 2;
    let y = h - 36;
    let half = (w / 17).max(7);
    let tilt = (s.roll * half as f32 * 0.6) as i32;
    for row in 0..h / 14 {
        let ship_half = (half * (row + 4) / (h / 14 + 3)).max(3);
        sdl.line(
            (x - ship_half + tilt, y + row),
            (x + ship_half + tilt, y + row),
            if row < h / 28 {
                [244, 173, 117]
            } else {
                [196, 80, 47]
            },
        )?;
    }
    sdl.fill(
        Rect {
            x: w / 12,
            y: 15,
            w: w / 4,
            h: 7,
        },
        [54, 61, 64],
    )?;
    sdl.fill(
        Rect {
            x: w / 12,
            y: 15,
            w: (s.boost * w as f32 / 4.0) as i32,
            h: 7,
        },
        [94, 204, 182],
    )?;
    // Recharge pads placed by the editor use the same world-space lane coordinates.
    for pad in &game.course.pads {
        let z = engine_core::wrap_distance(pad.s - s.s);
        if (5.0..180.0).contains(&z) {
            let (cx, _) = lane_at(z);
            let x = cx + fx * pad.lateral / z;
            let y = horizon as f32 + h as f32 * 3.25 / z;
            let side = fx * pad.half_width / z;
            sdl.line(
                ((x - side) as i32, y as i32),
                ((x + side) as i32, y as i32),
                [100, 247, 206],
            )?;
        }
    }
    sdl.present();
    Ok(())
}

fn play(sdl: &Sdl, o: &Options) -> Result<(), String> {
    let mut game = Game::new(17);
    let mut paused = false;
    let mut last_pause = false;
    let mut last_reset = false;
    let mut last = Instant::now();
    let start = last;
    let mut clock = 0.0f64;
    let mut frames = 0u64;
    let timestep = 1.0 / 60.0;
    loop {
        if sdl.closed() {
            break;
        }
        let keys = sdl.keys();
        let key = |code| keys.get(code).copied().unwrap_or(0) != 0;
        if key(41) {
            break;
        }
        if key(19) && !last_pause {
            paused = !paused;
            game.set_paused(paused);
        }
        if key(21) && !last_reset {
            game.restart();
            paused = false;
        }
        last_pause = key(19);
        last_reset = key(21);
        let now = Instant::now();
        clock += (now - last).as_secs_f64().min(0.12);
        last = now;
        while clock >= timestep {
            let snap = game.snapshot();
            let (gas, steer, brake, boost) = if o.demo {
                let stabilizer =
                    track_curve(snap.s) * snap.speed * snap.speed * 0.27 / (3.4 * 19.0);
                (
                    1.0,
                    stabilizer + (-4.3 - snap.lateral) * 0.11,
                    0.0,
                    snap.boost > 0.44,
                )
            } else {
                (
                    u8::from(key(26) || key(82)) as f32,
                    (u8::from(key(7) || key(79)) as f32) - (u8::from(key(4) || key(80)) as f32),
                    u8::from(key(22) || key(81)) as f32,
                    key(44),
                )
            };
            game.step(gas, steer, brake, boost);
            clock -= timestep;
        }
        let s = game.snapshot();
        if frames % 12 == 0 {
            sdl.title(&format!(
                "Meridian Run | lap {}/3 | P{}/5 | {:.0} km/h | {:.2}s{}",
                s.lap,
                s.place,
                s.speed * 3.6,
                s.time,
                if s.finished {
                    " | Finish — R to restart"
                } else if paused {
                    " | Paused"
                } else {
                    ""
                }
            ));
        }
        draw_player(sdl, &game, &s)?;
        frames += 1;
        if o.duration
            .is_some_and(|ms| start.elapsed() >= Duration::from_millis(ms))
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(8));
    }
    let s = game.snapshot();
    println!(
        "native_player_frames={frames} ticks={} distance_m={:.2} lap={} place={}",
        s.ticks, s.distance, s.lap, s.place
    );
    Ok(())
}
fn run() -> Result<(), String> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.iter().any(|s| s == "--help" || s == "-h") {
        println!("{USAGE}");
        return Ok(());
    }
    let opts = options(args)?;
    let (w, h) = if opts.play { (768, 432) } else { (320, 180) };
    let sdl = Sdl::open(w, h, opts.dummy)?;
    let device = sdl.device()?;
    report_device(&device, &sdl);
    if opts.play {
        play(&sdl, &opts)
    } else {
        probe(
            &sdl,
            opts.duration.unwrap_or(if opts.dummy { 0 } else { 1200 }),
        )
    }
}
fn main() {
    if let Err(e) = run() {
        eprintln!("Plitz native platform: {e}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn odd_framebuffer_quadrants() {
        assert_eq!(color_at(0, 0, 3, 3), COLORS[0]);
        assert_eq!(color_at(1, 1, 3, 3), COLORS[3]);
    }
    #[test]
    fn rejects_bad_duration() {
        assert!(options(["--duration-ms".into(), "-1".into()]).is_err());
    }
    #[test]
    fn accelerated_api_can_still_be_software() {
        let d = Device {
            video: "x11".into(),
            renderer: "opengl".into(),
            options: vec![],
            flags: 2,
            gl_vendor: "Mesa".into(),
            gl_renderer: "llvmpipe (LLVM)".into(),
            gl_version: String::new(),
        };
        assert_eq!(device_class(&d), "software");
    }
}
