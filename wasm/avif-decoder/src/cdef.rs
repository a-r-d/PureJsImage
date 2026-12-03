use crate::pixels::{read_sample, write_sample};
// First-party 8-bit CDEF on one padded eight-row luma band and its chroma.
// Each plane has two rows of input halo on either side and a separate output.
use crate::{MAX_WIDTH, WORKSPACE};

const _: () = assert!(MAX_WIDTH / 2 + 3 * (12 + 8) * MAX_WIDTH <= crate::CAPACITY);

const DIRECTIONS: [[(i32, i32); 2]; 8] = [
    [(1, -1), (2, -2)],
    [(1, 0), (2, -1)],
    [(1, 0), (2, 0)],
    [(1, 0), (2, 1)],
    [(1, 1), (2, 2)],
    [(0, 1), (1, 2)],
    [(0, 1), (0, 2)],
    [(0, 1), (-1, 2)],
];
const DIV: [i32; 9] = [0, 840, 420, 280, 210, 168, 140, 120, 105];

fn direction<const D: u32>(luma: &[u8], stride: usize, x: usize) -> (usize, i32) {
    let mut lines = [[0i32; 15]; 8];
    for y in 0..8 {
        for col in 0..8 {
            let v = (read_sample::<D>(luma, (y + 2) * stride + x + col) >> (D - 8)) - 128;
            lines[0][y + col] += v;
            lines[1][y + (col >> 1)] += v;
            lines[2][y] += v;
            lines[3][3 + y - (col >> 1)] += v;
            lines[4][7 + y - col] += v;
            lines[5][3 + col - (y >> 1)] += v;
            lines[6][col] += v;
            lines[7][(y >> 1) + col] += v;
        }
    }
    let mut costs = [0i32; 8];
    for (d, sums) in lines.iter().enumerate() {
        let square = |i: usize| sums[i] * sums[i];
        costs[d] = match d {
            2 | 6 => (0..8).map(square).sum::<i32>() * DIV[8],
            0 | 4 => {
                square(7) * DIV[8]
                    + (0..7)
                        .map(|i| (square(i) + square(14 - i)) * DIV[i + 1])
                        .sum::<i32>()
            }
            _ => {
                (3..8).map(square).sum::<i32>() * DIV[8]
                    + (0..3)
                        .map(|i| (square(i) + square(10 - i)) * DIV[2 * i + 2])
                        .sum::<i32>()
            }
        };
    }
    let mut best = 0;
    for d in 1..8 {
        if costs[d] > costs[best] {
            best = d;
        }
    }
    (best, (costs[best] - costs[(best + 4) & 7]) >> 10)
}

#[derive(Copy, Clone, Default)]
struct Tap {
    dx: i32,
    dy: i32,
    offset: i32,
    strength: i32,
    shift: u32,
    weight: i32,
}

#[inline(always)]
fn contribution(sample: i32, center: i32, tap: Tap) -> i32 {
    let diff = sample - center;
    let magnitude = diff.abs();
    let bounded = magnitude.min((tap.strength - (magnitude >> tap.shift)).max(0));
    (if diff < 0 { -bounded } else { bounded }) * tap.weight
}

#[cfg(target_feature = "simd128")]
mod simd {
    use super::Tap;
    use core::arch::wasm32::*;

    #[inline(always)]
    fn load<const WIDTH: usize>(data: &[u8], start: usize) -> v128 {
        let word = if WIDTH == 8 {
            u64::from_le_bytes(data[start..start + 8].try_into().unwrap())
        } else {
            u64::from(u32::from_le_bytes(
                data[start..start + 4].try_into().unwrap(),
            ))
        };
        u16x8_extend_low_u8x16(u64x2(word, 0))
    }

    // The caller checks the complete row and its two-pixel halo. Four-wide
    // chroma loads never touch the next block. Sums fit in signed 16 bits.
    #[inline(always)]
    pub(super) fn row<const WIDTH: usize>(
        input: &[u8],
        output: &mut [u8],
        center: usize,
        target: usize,
        taps: &[Tap; 6],
    ) {
        let pixel = load::<WIDTH>(input, center);
        let zero = i16x8_splat(0);
        let (mut low, mut high, mut sum) = (pixel, pixel, zero);
        for tap in taps {
            let threshold = i16x8_splat(tap.strength as i16);
            let mut pair = zero;
            for sign in [-1, 1] {
                let sample = load::<WIDTH>(input, (center as i32 + sign * tap.offset) as usize);
                let diff = i16x8_sub(sample, pixel);
                let magnitude = i16x8_abs(diff);
                let cap = u16x8_sub_sat(threshold, u16x8_shr(magnitude, tap.shift));
                let bounded = u16x8_min(magnitude, cap);
                let signed = v128_bitselect(i16x8_neg(bounded), bounded, i16x8_lt(diff, zero));
                pair = i16x8_add(pair, signed);
                low = u16x8_min(low, sample);
                high = u16x8_max(high, sample);
            }
            sum = i16x8_add(sum, i16x8_mul(pair, i16x8_splat(tap.weight as i16)));
        }
        let bias = i16x8_add(i16x8_splat(8), i16x8_lt(sum, zero));
        let value = i16x8_add(pixel, i16x8_shr(i16x8_add(sum, bias), 4));
        let clamped = i16x8_min(high, i16x8_max(low, value));
        let packed = u64x2_extract_lane::<0>(u8x16_narrow_i16x8(clamped, zero)).to_le_bytes();
        output[target..target + WIDTH].copy_from_slice(&packed[..WIDTH]);
    }
}

#[allow(clippy::too_many_arguments)]
fn filter<const D: u32>(
    input: &[u8],
    output: &mut [u8],
    stride: usize,
    rows: usize,
    x: usize,
    width: usize,
    primary: i32,
    secondary: i32,
    damping: u32,
    dir: usize,
    top: bool,
    bottom: bool,
) {
    if primary | secondary == 0 {
        return;
    }
    let mut taps = [Tap::default(); 6];
    for (i, tap) in taps.iter_mut().enumerate() {
        let distance = i / 3;
        let kind = i % 3;
        let d = [dir, (dir + 2) & 7, (dir + 6) & 7][kind];
        let (dx, dy) = DIRECTIONS[d][distance];
        let strength = if kind == 0 { primary } else { secondary };
        let weight = if kind != 0 {
            [2, 1][distance]
        } else if (primary >> (D - 8)) & 1 != 0 {
            3
        } else {
            [4, 2][distance]
        };
        *tap = Tap {
            dx,
            dy,
            offset: dy * stride as i32 + dx,
            strength,
            weight,
            shift: damping.saturating_sub((strength.max(1) as u32).ilog2()),
        };
    }
    for y in 0..rows {
        #[cfg(target_feature = "simd128")]
        if D == 8
            && x >= 2
            && x + width + 2 <= stride
            && (top || y >= 2)
            && (bottom || y + 2 < rows)
        {
            let center = (y + 2) * stride + x;
            let target = y * stride + x;
            if width == 8 {
                simd::row::<8>(input, output, center, target, &taps);
            } else {
                simd::row::<4>(input, output, center, target, &taps);
            }
            continue;
        }
        for col in x..x + width {
            let index = (y + 2) * stride + col;
            let center = read_sample::<D>(input, index);
            let (mut low, mut high, mut sum) = (center, center, 0);
            let interior =
                col >= 2 && col + 2 < stride && (top || y >= 2) && (bottom || y + 2 < rows);
            for tap in taps {
                for sign in [-1, 1] {
                    if !interior {
                        let sx = col as i32 + sign * tap.dx;
                        let sy = y as i32 + sign * tap.dy;
                        if sx < 0
                            || sx >= stride as i32
                            || (!top && sy < 0)
                            || (!bottom && sy >= rows as i32)
                        {
                            continue;
                        }
                    }
                    let sample =
                        read_sample::<D>(input, (index as i32 + sign * tap.offset) as usize);
                    sum += contribution(sample, center, tap);
                    low = low.min(sample);
                    high = high.max(sample);
                }
            }
            write_sample::<D>(
                output,
                y * stride + col,
                (center + ((8 + sum - i32::from(sum < 0)) >> 4)).clamp(low, high),
            );
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn avif_cdef_band(
    width: usize,
    shift_x: usize,
    shift_y: usize,
    monochrome: u32,
    damping: u32,
    top: u32,
    bottom: u32,
    streamed: u32,
) -> u32 {
    if streamed == 1 {
        return crate::stream::cdef();
    }
    if streamed != 0 {
        return 1;
    }
    packed::<8>(width, shift_x, shift_y, monochrome, damping, top, bottom)
}

pub(crate) fn packed<const D: u32>(
    width: usize,
    shift_x: usize,
    shift_y: usize,
    monochrome: u32,
    damping: u32,
    top: u32,
    bottom: u32,
) -> u32 {
    if width == 0
        || width > MAX_WIDTH
        || width % 8 != 0
        || shift_x > 1
        || shift_y > 1
        || monochrome > 1
        || !(3..=6).contains(&damping)
        || top > 1
        || bottom > 1
    {
        return 1;
    }
    let bytes = 1 + usize::from(D > 8);
    if D == 10 && (width > 2048 || shift_x != 1 || shift_y != 1 || monochrome != 0) {
        return 1;
    }
    let cw = if monochrome == 0 { width >> shift_x } else { 0 };
    let ch = 8 >> shift_y;
    // SAFETY: the fixed workspace is used synchronously by one exported call. Its
    // disjoint records, plane windows and output bands fit even at 4096-wide 4:4:4.
    let arena = unsafe { &mut *(&raw mut WORKSPACE) };
    let (records, rest) = arena.split_at_mut(width / 8 * 4);
    let (y, rest) = rest.split_at_mut(12 * width * bytes);
    let (u, rest) = rest.split_at_mut((ch + 4) * cw * bytes);
    let (v, rest) = rest.split_at_mut((ch + 4) * cw * bytes);
    let (oy, rest) = rest.split_at_mut(8 * width * bytes);
    let (ou, rest) = rest.split_at_mut(ch * cw * bytes);
    let ov = &mut rest[..ch * cw * bytes];
    oy.copy_from_slice(&y[2 * width * bytes..10 * width * bytes]);
    ou.copy_from_slice(&u[2 * cw * bytes..(2 + ch) * cw * bytes]);
    ov.copy_from_slice(&v[2 * cw * bytes..(2 + ch) * cw * bytes]);
    for (block, s) in records.chunks_exact(4).enumerate() {
        if s[0] > 15 || s[1] > 4 || s[2] > 15 || s[3] > 4 {
            return 2;
        }
        if s == [0; 4] {
            continue;
        }
        let x = block * 8;
        let (dir, variance) = if s[0] | s[2] != 0 {
            direction::<D>(y, width, x)
        } else {
            (0, 0)
        };
        let strength = if variance == 0 {
            0
        } else {
            let scaled = ((variance >> 6).max(1) as u32).ilog2().min(12);
            ((i32::from(s[0]) << (D - 8)) * (4 + scaled as i32) + 8) >> 4
        };
        filter::<D>(
            y,
            oy,
            width,
            8,
            x,
            8,
            strength,
            i32::from(s[1]) << (D - 8),
            damping + D - 8,
            if s[0] == 0 { 0 } else { dir },
            top != 0,
            bottom != 0,
        );
        if cw != 0 {
            let uv_dir = if s[2] == 0 {
                0
            } else if shift_x == 1 && shift_y == 0 {
                [7, 0, 2, 4, 5, 6, 6, 6][dir]
            } else {
                dir
            };
            for (src, dst) in [(&*u, &mut *ou), (&*v, &mut *ov)] {
                filter::<D>(
                    src,
                    dst,
                    cw,
                    ch,
                    x >> shift_x,
                    8 >> shift_x,
                    i32::from(s[2]) << (D - 8),
                    i32::from(s[3]) << (D - 8),
                    damping + D - 9,
                    uv_dir,
                    top != 0,
                    bottom != 0,
                );
            }
        }
    }
    0
}
