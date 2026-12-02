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

#[derive(Clone, Copy, Default)]
struct Pair {
    a: i32,
    b: i32,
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
    for (c, pair) in row.iter_mut().enumerate() {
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
        *pair = Pair {
            a,
            b: (factor * sum + 2048) >> 12,
        };
    }
}

#[inline(always)]
fn narrow(p: &[Pair], cy: usize, x: usize, sample: i32) -> i32 {
    let r = |i: usize| &p[((cy + i) & 3) * COEFF + x..][..3];
    let (t, m, b) = (r(0), r(1), r(2));
    let a =
        3 * (t[0].a + t[2].a + b[0].a + b[2].a) + 4 * (t[1].a + m[0].a + m[1].a + m[2].a + b[1].a);
    let b =
        3 * (t[0].b + t[2].b + b[0].b + b[2].b) + 4 * (t[1].b + m[0].b + m[1].b + m[2].b + b[1].b);
    (a * sample + b + 256) >> 9
}

#[inline(always)]
fn wide(p: &[Pair], x: usize, sample: i32) -> i32 {
    let a = 5 * (p[x].a + p[x + 2].a) + 6 * p[x + 1].a;
    let b = 5 * (p[x].b + p[x + 2].b) + 6 * p[x + 1].b;
    a * sample + b
}

fn scale(n: u32, epsilon: u32) -> u32 {
    if epsilon == 0 {
        return 0;
    }
    let divisor = n * n * epsilon;
    (1048576 + divisor / 2) / divisor
}

pub fn restore(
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
    let scale5 = scale(25, EPS5[set]);
    let scale3 = scale(9, EPS3[set]);
    let weight2 = 128 - weight0 - weight1;
    let mut small = [Pair::default(); 4 * COEFF];
    let mut large = [[Pair::default(); COEFF]; 2];
    for cy in (0..height + 2).step_by(2) {
        let slot = (cy / 2) & 1;
        if scale5 != 0 {
            coefficient_row::<5>(&prefix, 0, cy, scale5, &mut large[slot][..width + 2]);
        }
        if scale3 != 0 {
            for i in cy..(cy + 2).min(height + 2) {
                coefficient_row::<3>(
                    &prefix,
                    1,
                    i + 1,
                    scale3,
                    &mut small[(i & 3) * COEFF..][..width + 2],
                );
            }
        }
        if cy == 0 {
            continue;
        }
        for y in cy - 2..cy.min(height) {
            let src = &input[(y + 3) * stride + 3..][..width];
            let dst = &mut output[y * pitch..][..width];
            for (x, d) in dst.iter_mut().enumerate() {
                let sample = i32::from(src[x]);
                let scaled = sample << 4;
                let f3 = if scale3 == 0 {
                    scaled
                } else {
                    narrow(&small, y, x, sample)
                };
                let f5 = if scale5 == 0 {
                    scaled
                } else {
                    let current = wide(&large[slot], x, sample);
                    if y & 1 != 0 {
                        (current + 128) >> 8
                    } else {
                        (current + wide(&large[slot ^ 1], x, sample) + 256) >> 9
                    }
                };
                *d = ((weight0 * f5 + weight1 * scaled + weight2 * f3 + 1024) >> 11).clamp(0, 255)
                    as u8;
            }
        }
    }
}
