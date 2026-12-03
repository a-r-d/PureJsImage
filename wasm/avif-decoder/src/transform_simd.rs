// Apply the same staged inverse transform to four adjacent columns.
use super::{COS, Decode, reverse};
use core::arch::wasm32::*;
type Lane = v128;
include!("stages.rs");

#[inline]
fn butterfly(v: &mut [Lane; 64], a: usize, b: usize, angle: usize, flip: bool) {
    let (u, w) = (v[a], v[b]);
    let cos = i32x4_splat(COS[angle & 255]);
    let sin = i32x4_splat(COS[(angle + 192) & 255]);
    let bias = i32x4_splat(2048);
    let l = i32x4_shr(
        i32x4_add(bias, i32x4_sub(i32x4_mul(u, cos), i32x4_mul(w, sin))),
        12,
    );
    let r = i32x4_shr(
        i32x4_add(bias, i32x4_add(i32x4_mul(u, sin), i32x4_mul(w, cos))),
        12,
    );
    (v[a], v[b]) = if flip { (r, l) } else { (l, r) };
}
#[inline]
fn hadamard<const LIMIT: i32>(v: &mut [Lane; 64], a: usize, b: usize, flip: bool) {
    let (a, b) = if flip { (b, a) } else { (a, b) };
    let (u, w) = (v[a], v[b]);
    let clamp = |x| i32x4_min(i32x4_splat(LIMIT - 1), i32x4_max(i32x4_splat(-LIMIT), x));
    v[a] = clamp(i32x4_add(u, w));
    v[b] = clamp(i32x4_sub(u, w));
}

pub fn columns(
    input: &[i32; 4096],
    output: &mut [i32; 4096],
    w: usize,
    h: usize,
    active: usize,
    cosine: bool,
    flip_x: bool,
    flip_y: bool,
) -> Decode<()> {
    let bits = h.ilog2();
    let mut work = [i32x4_splat(0); 64];
    for x in (0..w).step_by(4) {
        for (i, v) in work[..h].iter_mut().enumerate() {
            let y = if cosine {
                reverse(i, bits)
            } else if i & 1 != 0 {
                i - 1
            } else {
                h - 1 - i
            };
            *v = if y < active {
                let samples = input[y * w + x..].first_chunk::<4>().ok_or(())?;
                // The checked array proves all four adjacent columns are readable.
                unsafe { v128_load(samples.as_ptr().cast()) }
            } else {
                i32x4_splat(0)
            };
        }
        if cosine {
            match h {
                4 => dct::<2, 32768>(&mut work),
                8 => dct::<3, 32768>(&mut work),
                16 => dct::<4, 32768>(&mut work),
                32 => dct::<5, 32768>(&mut work),
                64 => dct::<6, 32768>(&mut work),
                _ => return Err(()),
            }
        } else if h == 8 {
            adst8::<32768>(&mut work)
        } else if h == 16 {
            adst16::<32768>(&mut work)
        } else {
            return Err(());
        }
        let dx = if flip_x { w - x - 4 } else { x };
        for y in 0..h {
            let mut v = if cosine {
                work[y]
            } else {
                let a = work[reverse(y ^ (y >> 1), bits)];
                if y & 1 != 0 { i32x4_neg(a) } else { a }
            };
            v = i32x4_shr(i32x4_add(v, i32x4_splat(8)), 4);
            if flip_x {
                v = i32x4_shuffle::<3, 2, 1, 0>(v, v);
            }
            let dy = if flip_y { h - 1 - y } else { y };
            let samples = output[dy * w + dx..].first_chunk_mut::<4>().ok_or(())?;
            // Destination covers these four columns, regardless of alignment.
            unsafe {
                v128_store(samples.as_mut_ptr().cast(), v);
            }
        }
    }
    Ok(())
}
