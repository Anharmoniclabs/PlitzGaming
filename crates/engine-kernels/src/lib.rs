//! Bounded, batch-oriented kernels shared by native and browser engine builds.
#![no_std]

#[cfg(any(target_arch = "x86_64", test))]
extern crate std;

/// All three buffers must contain the same number of 64-bit words.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LengthMismatch;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Backend {
    Portable,
    Avx2,
}

/// Records the CPU/OS feature decision once. Generic code has no optional ISA requirement.
pub fn detected_backend() -> Backend {
    #[cfg(target_arch = "x86_64")]
    {
        use std::sync::OnceLock;
        static BACKEND: OnceLock<Backend> = OnceLock::new();
        *BACKEND.get_or_init(|| {
            if std::is_x86_feature_detected!("avx2") {
                Backend::Avx2
            } else {
                Backend::Portable
            }
        })
    }
    #[cfg(not(target_arch = "x86_64"))]
    {
        Backend::Portable
    }
}

/// Effective policy. Developers can benchmark the candidate via the asm-dispatch feature.
pub fn backend() -> Backend {
    if cfg!(feature = "asm-dispatch") {
        detected_backend()
    } else {
        Backend::Portable
    }
}

/// Combines two visibility masks. Shared inputs may alias each other; Rust enforces exclusive output.
pub fn intersect(a: &[u64], b: &[u64], out: &mut [u64]) -> Result<(), LengthMismatch> {
    validate(a, b, out)?;
    // Four-word vector chunks amortize the call only on batches with a complete vector.
    #[cfg(target_arch = "x86_64")]
    if a.len() >= 4 && backend() == Backend::Avx2 {
        // SAFETY: all pointers are valid, aligned for u64 and live for their equal lengths.
        // The CPU check includes OS support; unaligned vector loads accept all such pointers.
        unsafe { intersect_avx2_v1(a.as_ptr(), b.as_ptr(), out.as_mut_ptr(), a.len()) };
        return Ok(());
    }
    portable(a, b, out);
    Ok(())
}

/// The reference implementation uses ordinary release-optimizable Rust.
pub fn intersect_portable(a: &[u64], b: &[u64], out: &mut [u64]) -> Result<(), LengthMismatch> {
    validate(a, b, out)?;
    portable(a, b, out);
    Ok(())
}

fn validate(a: &[u64], b: &[u64], out: &[u64]) -> Result<(), LengthMismatch> {
    if a.len() == b.len() && a.len() == out.len() {
        Ok(())
    } else {
        Err(LengthMismatch)
    }
}

fn portable(a: &[u64], b: &[u64], out: &mut [u64]) {
    for ((left, right), dst) in a.iter().zip(b).zip(out) {
        *dst = left & right;
    }
}

/// The compiler maps these arguments to Win64 or System V registers and emits any needed
/// register preservation/unwind information. r/w constraints declare every advanced pointer.
/// No stack, calls, allocation or assumptions about 32-byte alignment are involved.
#[cfg(target_arch = "x86_64")]
#[inline(never)]
#[cfg_attr(feature = "asm-dispatch", export_name = "plitz_mask_intersect_avx2_v1")]
#[target_feature(enable = "avx2")]
unsafe extern "C" fn intersect_avx2_v1(a: *const u64, b: *const u64, out: *mut u64, count: usize) {
    unsafe {
        core::arch::asm!(
            "cmp {count}, 4",
            "jb 3f",
            "2:",
            "vmovdqu ymm0, [{a}]",
            "vpand ymm0, ymm0, [{b}]",
            "vmovdqu [{out}], ymm0",
            "add {a}, 32",
            "add {b}, 32",
            "add {out}, 32",
            "sub {count}, 4",
            "cmp {count}, 4",
            "jae 2b",
            "3:",
            "test {count}, {count}",
            "jz 5f",
            "4:",
            "mov {tmp}, [{a}]",
            "and {tmp}, [{b}]",
            "mov [{out}], {tmp}",
            "add {a}, 8",
            "add {b}, 8",
            "add {out}, 8",
            "dec {count}",
            "jnz 4b",
            "5:",
            a = inout(reg) a => _,
            b = inout(reg) b => _,
            out = inout(reg) out => _,
            count = inout(reg) count => _,
            tmp = out(reg) _,
            out("ymm0") _,
            options(nostack),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mismatches_leave_output_unchanged() {
        let mut out = [0x42; 2];
        assert_eq!(intersect(&[1], &[2, 3], &mut out), Err(LengthMismatch));
        assert_eq!(out, [0x42; 2]);
        assert_eq!(intersect(&[], &[], &mut []), Ok(()));
    }

    #[test]
    fn every_vector_tail_and_alignment_matches_reference() {
        let mut a = [0u64; 72];
        let mut b = [0u64; 72];
        let mut state = 0xc0ffee1234u64;
        for (x, y) in a.iter_mut().zip(&mut b) {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            *x = state;
            *y = state.rotate_left(29) ^ 0x1213_5498_ffff_0000;
        }
        const SENTINEL: u64 = 0xdead_beef_d00d_f00d;
        for n in 0..=65 {
            for k in 0..4 {
                let (left, right) = (&a[k..k + n], &b[3 - k..3 - k + n]);
                let mut expected = [SENTINEL; 72];
                let mut actual = [SENTINEL; 72];
                intersect_portable(left, right, &mut expected[k + 1..k + 1 + n]).unwrap();
                intersect(left, right, &mut actual[k + 1..k + 1 + n]).unwrap();
                assert_eq!(actual, expected, "length={n} offset={k}");
                #[cfg(target_arch = "x86_64")]
                if detected_backend() == Backend::Avx2 {
                    let mut forced = [SENTINEL; 72];
                    unsafe {
                        intersect_avx2_v1(
                            left.as_ptr(),
                            right.as_ptr(),
                            forced[k + 1..].as_mut_ptr(),
                            n,
                        )
                    };
                    assert_eq!(forced, expected);
                }
            }
        }
    }

    #[test]
    fn aliased_inputs_and_larger_batches() {
        let input = [0x5a5a_ffff_1234_9876; 2049];
        let mut out = [0u64; 2049];
        intersect(&input, &input, &mut out).unwrap();
        assert_eq!(out, input);
        intersect(&input, &[0; 2049], &mut out).unwrap();
        assert_eq!(out, [0; 2049]);
    }
}

#[cfg(all(test, target_os = "linux", target_arch = "x86_64"))]
mod linux_bounds {
    use super::*;
    use core::ffi::{c_int, c_void};

    extern "C" {
        fn getpagesize() -> c_int;
        fn mmap(
            addr: *mut c_void,
            len: usize,
            prot: c_int,
            flags: c_int,
            fd: c_int,
            off: isize,
        ) -> *mut c_void;
        fn mprotect(addr: *mut c_void, len: usize, prot: c_int) -> c_int;
        fn munmap(addr: *mut c_void, len: usize) -> c_int;
    }

    // The first page is read/write; the adjacent page stays inaccessible.
    struct GuardedPage {
        base: *mut u8,
        page_size: usize,
    }

    impl GuardedPage {
        fn new() -> Self {
            unsafe {
                let page_size = getpagesize() as usize;
                assert!(page_size >= 4096);
                let base = mmap(core::ptr::null_mut(), page_size * 2, 0, 0x22, -1, 0);
                assert_ne!(base as isize, -1);
                let allocation = Self {
                    base: base.cast(),
                    page_size,
                };
                assert_eq!(mprotect(base, page_size, 0x3), 0);
                allocation
            }
        }

        fn end_slice(&mut self, count: usize) -> &mut [u64] {
            let used = count.checked_mul(8).unwrap();
            assert!(used <= self.page_size);
            unsafe {
                let start = self.base.add(self.page_size - used).cast::<u64>();
                core::slice::from_raw_parts_mut(start, count)
            }
        }
    }

    impl Drop for GuardedPage {
        fn drop(&mut self) {
            unsafe {
                munmap(self.base.cast(), 2 * self.page_size);
            }
        }
    }

    #[test]
    fn avx2_reads_and_writes_stop_before_guard_pages() {
        if detected_backend() != Backend::Avx2 {
            return;
        }
        let mut a = GuardedPage::new();
        let mut b = GuardedPage::new();
        let mut out = GuardedPage::new();
        for count in 0..=65 {
            let left = a.end_slice(count);
            let right = b.end_slice(count);
            let dst = out.end_slice(count);
            left.fill(0xfedc);
            right.fill(0x0ace);
            dst.fill(0);
            unsafe { intersect_avx2_v1(left.as_ptr(), right.as_ptr(), dst.as_mut_ptr(), count) };
            assert!(dst.iter().all(|&value| value == (0xfedc & 0x0ace)));
        }
    }
}
