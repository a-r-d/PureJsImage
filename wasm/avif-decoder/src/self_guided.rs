use crate::pixels::{read_sample, write_sample};
use crate::{MAX_ROWS, TILE};

const EPS5: [u32; 16] = [12, 15, 18, 21, 24, 29, 36, 45, 56, 68, 0, 0, 0, 0, 30, 75];
const EPS3: [u32; 16] = [4, 6, 8, 9, 10, 11, 12, 13, 14, 15, 5, 8, 11, 14, 0, 0];
const PITCH: usize = TILE + 7;
const COEFF: usize = TILE + 2;

// Preserve the reference decoder's signed, wrapping variance projection.
const PROJECTION: [i16; 4096] = {
    let mut table = [0; 4096];
    let mut i = 0;
    while i < 4096 {
        let z = ((i as i32) << 20) >> 20;
        table[i] = if z >= 255 {
            256
        } else if z == 0 {
            1
        } else if z == -1 {
            0
        } else {
            ((z * 256 + (z >> 1)) / (z + 1)) as i16
        };
        i += 1;
    }
    table
};

// Independent pixels vectorize well with separate terms. The scalar build
// combines both terms in one addition and reuses each column three times.
#[cfg(target_feature = "simd128")]
#[derive(Clone, Copy, Default)]
struct Pair {
    a: i32,
    b: i32,
}

#[cfg(target_feature = "simd128")]
#[inline(always)]
fn coefficients(a: i32, b: i32) -> Pair {
    Pair { a, b }
}

#[cfg(not(target_feature = "simd128"))]
type Pair = i64;

#[cfg(not(target_feature = "simd128"))]
#[inline(always)]
fn coefficients(a: i32, b: i32) -> Pair {
    // The scale is in 0..=513 and total weight is at most 32. Its
    // sum cannot carry into the signed offset in the high half.
    (i64::from(b) << 32) | i64::from(a)
}

fn coefficient_row<const N: usize>(
    prefix: &[u32],
    x: usize,
    y: usize,
    scale: u32,
    row: &mut [Pair],
) {
    let top = &prefix[y * PITCH + x..][..row.len() + N];
    let bottom = &prefix[(y + N) * PITCH + x..][..row.len() + N];
    let n = (N * N) as i32;
    let reciprocal = if N == 5 { 164 } else { 455 };
    for (c, dest) in row.iter_mut().enumerate() {
        let packed = bottom[c + N]
            .wrapping_sub(top[c + N])
            .wrapping_sub(bottom[c].wrapping_sub(top[c]));
        let sum = (packed & 8191) as i32;
        let centered = sum - 128 * n;
        let variance = (packed >> 13) as i32 * n - centered * centered;
        let index = ((variance as u32).wrapping_mul(scale).wrapping_add(524288) >> 20) as usize;
        let a = i32::from(PROJECTION[index]);
        let factor = if index == 4095 {
            0
        } else {
            (256 - a) * reciprocal
        };
        *dest = coefficients(a, (factor * sum + 2048) >> 12);
    }
}

// Raw 10-bit squared sums need separate storage. Accumulate across at most
// five rows. Only the moving box difference is used, so wrapping prefixes are
// exact even at the maximum bounded tile width.
fn coefficient_row10<const N: usize>(
    input: &[u8],
    stride: usize,
    x: usize,
    y: usize,
    scale: u32,
    row: &mut [Pair],
) {
    let mut sums = [0u32; PITCH];
    let mut squares = [0u32; PITCH];
    let columns = row.len() + N - 1;
    for dy in 0..N {
        let source = &input[2 * ((y + dy) * stride + x)..];
        for i in 0..columns {
            let value = read_sample::<10>(source, i) as u32;
            sums[i + 1] += value;
            squares[i + 1] += value * value;
        }
    }
    let n = (N * N) as u32;
    let reciprocal = if N == 5 { 164 } else { 455 };
    for i in 1..=columns {
        sums[i] += sums[i - 1];
        squares[i] = squares[i].wrapping_add(squares[i - 1]);
    }
    for (i, dest) in row.iter_mut().enumerate() {
        let sum = sums[i + N] - sums[i];
        let square = squares[i + N].wrapping_sub(squares[i]);
        let normalized = (sum + 2) >> 2;
        let variance = (((square + 8) >> 4) * n).saturating_sub(normalized * normalized);
        let z = ((u64::from(variance) * u64::from(scale) + 524288) >> 20).min(255);
        let a = i32::from(PROJECTION[z as usize]);
        *dest = coefficients(a, ((256 - a) * sum as i32 * reciprocal + 2048) >> 12);
    }
}

#[cfg(target_feature = "simd128")]
#[inline(always)]
fn narrow(t: &[Pair], m: &[Pair], b: &[Pair], sample: i32) -> i32 {
    let a =
        3 * (t[0].a + t[2].a + b[0].a + b[2].a) + 4 * (t[1].a + m[0].a + m[1].a + m[2].a + b[1].a);
    let b =
        3 * (t[0].b + t[2].b + b[0].b + b[2].b) + 4 * (t[1].b + m[0].b + m[1].b + m[2].b + b[1].b);
    (a * sample + b + 256) >> 9
}
#[cfg(target_feature = "simd128")]
#[inline(always)]
fn wide(p: &[Pair], sample: i32) -> i32 {
    let a = 5 * (p[0].a + p[2].a) + 6 * p[1].a;
    let b = 5 * (p[0].b + p[2].b) + 6 * p[1].b;
    a * sample + b
}

#[cfg(not(target_feature = "simd128"))]
#[inline(always)]
fn apply(p: Pair, sample: i32) -> i32 {
    (p as i32) * sample + (p >> 32) as i32
}

#[cfg(not(target_feature = "simd128"))]
#[inline(always)]
fn wide(p: &[Pair], sample: i32) -> i32 {
    apply(5 * (p[0] + p[2]) + 6 * p[1], sample)
}

fn project<const D: u32, const NARROW: bool, const WIDE: bool, const EVEN: bool>(
    src: &[u8],
    dst: &mut [u8],
    small: &[[Pair; COEFF]; 4],
    large: &[[Pair; COEFF]; 2],
    slot: usize,
    y: usize,
    weight0: i32,
    weight1: i32,
    weight2: i32,
) {
    let t = &small[y & 3];
    let m = &small[(y + 1) & 3];
    let b = &small[(y + 2) & 3];
    let l = &large[slot];
    let prev = &large[slot ^ 1];
    let n = (dst.len() / (1 + usize::from(D > 8))).min(TILE);
    #[cfg(not(target_feature = "simd128"))]
    // Each column has weights 3,4,3 at the edges and 4,4,4 in the middle.
    let column = |x: usize| {
        let outer = t[x] + b[x];
        let edge = 3 * outer + 4 * m[x];
        (edge, edge + outer)
    };
    #[cfg(not(target_feature = "simd128"))]
    let (mut left, mut middle) = (column(0).0, column(1));
    for x in 0..n {
        let sample = read_sample::<D>(src, x);
        let scaled = sample << 4;
        let f3 = if NARROW {
            #[cfg(target_feature = "simd128")]
            {
                narrow(&t[x..], &m[x..], &b[x..], sample)
            }
            #[cfg(not(target_feature = "simd128"))]
            {
                let right = column(x + 2);
                let pair = left + middle.1 + right.0;
                left = middle.0;
                middle = right;
                (apply(pair, sample) + 256) >> 9
            }
        } else {
            scaled
        };
        let f5 = if WIDE {
            let cur = wide(&l[x..], sample);
            if EVEN {
                (cur + wide(&prev[x..], sample) + 256) >> 9
            } else {
                (cur + 128) >> 8
            }
        } else {
            scaled
        };
        let value =
            ((weight0 * f5 + weight1 * scaled + weight2 * f3 + 1024) >> 11).clamp(0, (1 << D) - 1);
        write_sample::<D>(dst, x, value);
    }
}
fn scale(n: u32, epsilon: u32) -> u32 {
    if epsilon == 0 {
        return 0;
    }
    let divisor = n * n * epsilon;
    (1048576 + divisor / 2) / divisor
}

pub fn restore<const D: u32>(
    input: &[u8],
    stride: usize,
    output: &mut [u8],
    pitch: usize,
    width: usize,
    height: usize,
    set: usize,
    weight0: i32,
    weight1: i32,
) {
    // Packed byte sums and centered squared sums share a wrapping prefix. Only
    // rectangle differences are unpacked: every valid 5x5 sum fits in 13 bits.
    let mut prefix = [0_u32; PITCH * (MAX_ROWS + 7)];
    if D == 8 {
        for y in 0..height + 6 {
            let row = &input[y * stride..][..width + 6];
            let (before, after) = prefix.split_at_mut((y + 1) * PITCH);
            let prior = &before[y * PITCH + 1..];
            let mut sum = 0u32;
            for (x, &v) in row.iter().enumerate() {
                let centered = i32::from(v) - 128;
                sum = sum.wrapping_add(((centered * centered) as u32) << 13 | u32::from(v));
                after[x + 1] = sum.wrapping_add(prior[x]);
            }
        }
    }
    let bytes = 1 + usize::from(D > 8);
    let scale5 = scale(25, EPS5[set]);
    let scale3 = scale(9, EPS3[set]);
    let weight2 = 128 - weight0 - weight1;
    // An absent filter contributes the original sample. Fold its weight into
    // the center sample so the high-depth path needs just two projection loops.
    let center =
        weight1 + if scale5 == 0 { weight0 } else { 0 } + if scale3 == 0 { weight2 } else { 0 };
    let w5 = if scale5 == 0 { 0 } else { weight0 };
    let w3 = if scale3 == 0 { 0 } else { weight2 };
    let mut small = [[Pair::default(); COEFF]; 4];
    let mut large = [[Pair::default(); COEFF]; 2];
    for cy in (0..height + 2).step_by(2) {
        let slot = (cy / 2) & 1;
        if scale5 != 0 {
            let row = &mut large[slot][..width + 2];
            if D == 8 {
                coefficient_row::<5>(&prefix, 0, cy, scale5, row);
            } else {
                coefficient_row10::<5>(input, stride, 0, cy, scale5, row);
            }
        }
        if scale3 != 0 {
            for i in cy..(cy + 2).min(height + 2) {
                let row = &mut small[i & 3][..width + 2];
                if D == 8 {
                    coefficient_row::<3>(&prefix, 1, i + 1, scale3, row);
                } else {
                    coefficient_row10::<3>(input, stride, 1, i + 1, scale3, row);
                }
            }
        }
        if cy == 0 {
            continue;
        }
        for y in cy - 2..cy.min(height) {
            let src = &input[((y + 3) * stride + 3) * bytes..][..width * bytes];
            let dst = &mut output[y * pitch * bytes..][..width * bytes];
            if D == 10 {
                if y & 1 == 0 {
                    project::<10, true, true, true>(
                        src, dst, &small, &large, slot, y, w5, center, w3,
                    );
                } else {
                    project::<10, true, true, false>(
                        src, dst, &small, &large, slot, y, w5, center, w3,
                    );
                }
                continue;
            }
            match (scale3 != 0, scale5 != 0, y & 1 == 0) {
                (true, true, true) => project::<D, true, true, true>(
                    src, dst, &small, &large, slot, y, weight0, weight1, weight2,
                ),
                (true, true, false) => project::<D, true, true, false>(
                    src, dst, &small, &large, slot, y, weight0, weight1, weight2,
                ),
                (true, false, _) => project::<D, true, false, false>(
                    src, dst, &small, &large, slot, y, weight0, weight1, weight2,
                ),
                (false, true, true) => project::<D, false, true, true>(
                    src, dst, &small, &large, slot, y, weight0, weight1, weight2,
                ),
                (false, true, false) => project::<D, false, true, false>(
                    src, dst, &small, &large, slot, y, weight0, weight1, weight2,
                ),
                (false, false, _) => dst.copy_from_slice(src),
            }
        }
    }
}
