//! Warm-buffer microbenchmark. Application timings come from the runtime profiler.
use engine_kernels::{backend, intersect, intersect_portable, LengthMismatch};
use std::hint::black_box;
use std::time::Instant;

type Kernel = fn(&[u64], &[u64], &mut [u64]) -> Result<(), LengthMismatch>;

fn nanoseconds_per_call(
    kernel: Kernel,
    a: &[u64],
    b: &[u64],
    out: &mut [u64],
    iterations: usize,
) -> f64 {
    let kernel = black_box(kernel);
    let start = Instant::now();
    for _ in 0..iterations {
        kernel(black_box(a), black_box(b), black_box(&mut *out)).unwrap();
        black_box(&*out);
    }
    start.elapsed().as_secs_f64() * 1e9 / iterations as f64
}

fn median(samples: &mut [f64]) -> f64 {
    samples.sort_by(f64::total_cmp);
    samples[samples.len() / 2]
}

fn main() {
    println!(
        "visibility mask microbenchmark; host backend {:?}",
        backend()
    );
    println!("words,portable_median_ns,dispatch_median_ns");
    for words in [1_usize, 4, 64, 256, 4096] {
        let a: Vec<u64> = (0..words as u64)
            .map(|x| x.wrapping_mul(0x517c_c1b7_2722_0a95))
            .collect();
        let b: Vec<u64> = a.iter().map(|x| x.rotate_left(11)).collect();
        let mut portable_out = vec![0; words];
        let mut dispatch_out = vec![0; words];
        let iterations = (4_000_000 / words).clamp(2_000, 1_000_000);
        let mut portable = [0.0; 9];
        let mut dispatched = [0.0; 9];

        // Warm the same data and code before sampling. Alternate which variant runs first.
        nanoseconds_per_call(intersect_portable, &a, &b, &mut portable_out, 1000);
        nanoseconds_per_call(intersect, &a, &b, &mut dispatch_out, 1000);
        for sample in 0..portable.len() {
            for first_or_second in 0..2 {
                if (sample + first_or_second) % 2 == 0 {
                    portable[sample] = nanoseconds_per_call(
                        intersect_portable,
                        &a,
                        &b,
                        &mut portable_out,
                        iterations,
                    );
                } else {
                    dispatched[sample] =
                        nanoseconds_per_call(intersect, &a, &b, &mut dispatch_out, iterations);
                }
            }
        }
        assert_eq!(portable_out, dispatch_out);
        println!(
            "{words},{:.2},{:.2}",
            median(&mut portable),
            median(&mut dispatched)
        );
    }
}
