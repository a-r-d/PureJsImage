use crate::{MAX_ROWS, MAX_WIDTH, WORKSPACE};

const _: () = assert!(
    8 + MAX_WIDTH / 4 * (1 + 3 * (MAX_ROWS / 4)) + MAX_WIDTH * (MAX_ROWS + 14) <= crate::CAPACITY
);

#[inline]
fn filter(
    data: &mut [u8],
    center: usize,
    step: usize,
    size: u8,
    limit: i32,
    block: i32,
    hev: i32,
    luma: bool,
) {
    let sample = |i: i32| i32::from(data[(center as i32 + i * step as i32) as usize]);
    let (p1, p0, q0, q1) = (sample(-2), sample(-1), sample(0), sample(1));
    let left = (p1 - p0).abs();
    let right = (q1 - q0).abs();
    if left > limit || right > limit || 2 * (p0 - q0).abs() + ((p1 - q1).abs() >> 1) > block {
        return;
    }
    let length = if size == 4 {
        4
    } else if !luma {
        6
    } else if size == 8 {
        8
    } else {
        16
    };
    let mut flat = false;
    if length >= 6 {
        let (p2, q2) = (sample(-3), sample(2));
        if (p2 - p1).abs() > limit || (q2 - q1).abs() > limit {
            return;
        }
        flat = left <= 1 && right <= 1 && (p2 - p0).abs() <= 1 && (q2 - q0).abs() <= 1;
        if length >= 8 {
            let (p3, q3) = (sample(-4), sample(3));
            if (p3 - p2).abs() > limit || (q3 - q2).abs() > limit {
                return;
            }
            flat &= (p3 - p0).abs() <= 1 && (q3 - q0).abs() <= 1;
        }
    }
    if !flat {
        let high = left > hev || right > hev;
        let f =
            ((if high { (p1 - q1).clamp(-128, 127) } else { 0 }) + 3 * (q0 - p0)).clamp(-128, 127);
        let a = (f + 4).min(127) >> 3;
        let b = (f + 3).min(127) >> 3;
        data[center] = (q0 - a).clamp(0, 255) as u8;
        data[center - step] = (p0 + b).clamp(0, 255) as u8;
        if !high {
            let outer = (a + 1) >> 1;
            data[center + step] = (q1 - outer).clamp(0, 255) as u8;
            data[center - 2 * step] = (p1 + outer).clamp(0, 255) as u8;
        }
        return;
    }
    let flat2 = length == 16
        && (4..=6).all(|i| (sample(-i - 1) - p0).abs() <= 1 && (sample(i) - q0).abs() <= 1);
    let bits = if flat2 { 4 } else { 3 };
    let n = if flat2 {
        6
    } else if luma {
        3
    } else {
        2
    };
    let inner = if !flat2 && luma { 0 } else { 1 };
    let edge = sample(-n - 1);
    let mut sum = n * edge + sample(-n);
    for i in -n..=0 {
        sum += sample(i);
    }
    if inner != 0 {
        sum += edge + sample(1 - n);
    }
    let mut output = [0u8; 12];
    for i in -n..n {
        output[(i + n) as usize] = ((sum + (1 << (bits - 1))) >> bits) as u8;
        if i + 1 < n {
            sum += sample((i + n + 1).min(n)) - sample((i - n).max(-n - 1)) + sample(i + inner + 1)
                - sample(i - inner);
        }
    }
    for i in -n..n {
        data[(center as i32 + i * step as i32) as usize] = output[(i + n) as usize];
    }
}

// Eight segment levels, one predecessor row and the band of transform extents,
// the orthogonal extents, optional segment indices, and one in-place pixel band.
// The horizontal pass includes seven previous and seven following rows.
#[unsafe(no_mangle)]
pub extern "C" fn avif_deblock_band(
    stride: usize,
    height: usize,
    visible_width: usize,
    visible_height: usize,
    first: usize,
    rows: usize,
    horizontal: u32,
    luma: u32,
    sharpness: u32,
    segments: u32,
) -> u32 {
    if stride < 4
        || stride > MAX_WIDTH
        || stride % 4 != 0
        || height < 4
        || height > 65536
        || height % 4 != 0
        || visible_width == 0
        || visible_width > stride
        || visible_height == 0
        || visible_height > height
        || first >= height
        || first % 4 != 0
        || rows == 0
        || rows > MAX_ROWS
        || rows % 4 != 0
        || rows > height - first
        || horizontal > 1
        || luma > 1
        || sharpness > 7
        || segments > 1
    {
        return 1;
    }
    let cols = stride / 4;
    let count = cols * (rows / 4);
    let top = if horizontal != 0 { first.min(7) } else { 0 };
    let bottom = if horizontal != 0 {
        (height - first - rows).min(7)
    } else {
        0
    };
    // SAFETY: a synchronous call has exclusive access to the fixed workspace.
    // The validated maximum of 32 rows plus halos and three metadata grids fits it.
    let arena = unsafe { &mut *(&raw mut WORKSPACE) };
    let (levels, rest) = arena.split_at_mut(8);
    let (extents, rest) = rest.split_at_mut(cols + count);
    let (other, rest) = rest.split_at_mut(count);
    let (ids, rest) = rest.split_at_mut(if segments != 0 { count } else { 0 });
    let data = &mut rest[..(top + rows + bottom) * stride];
    if levels.iter().any(|&v| v > 63) {
        return 2;
    }
    let mut thresholds = [(0, 0, 0); 8];
    for (i, &level) in levels.iter().enumerate() {
        let n = i32::from(level);
        let limit = if sharpness == 0 {
            n.max(1)
        } else {
            (n >> (1 + u32::from(sharpness > 4))).clamp(1, 9 - sharpness as i32)
        };
        thresholds[i] = (limit, 2 * (n + 2) + limit, n >> 4);
    }
    let step = if horizontal != 0 { stride } else { 1 };
    let along = if horizontal != 0 { 1 } else { stride };
    for row in (0..rows).step_by(4) {
        let y = first + row;
        if y >= visible_height || (horizontal != 0 && y == 0) {
            continue;
        }
        for x in (0..visible_width).step_by(4) {
            if horizontal == 0 && x == 0 {
                continue;
            }
            let idx = row / 4 * cols + x / 4;
            let current = extents[cols + idx] as usize;
            let edge = if horizontal != 0 { y } else { x };
            if current == 0 || other[idx] == 0 {
                continue;
            }
            if !matches!(current, 4 | 8 | 16 | 32 | 64) {
                return 2;
            }
            if edge & (current - 1) != 0 {
                continue;
            }
            let id = if segments != 0 { ids[idx] as usize } else { 0 };
            if id >= 8 {
                return 2;
            }
            if levels[id] == 0 {
                continue;
            }
            let prev = extents[cols + idx - if horizontal != 0 { cols } else { 1 }];
            let size = prev.min(current as u8).min(if luma != 0 { 16 } else { 8 });
            let radius = if size == 4 {
                2
            } else if luma == 0 {
                3
            } else if size == 8 {
                4
            } else {
                7
            };
            // An unusual extent next to an outer boundary uses the reference's
            // typed-array edge semantics. Nothing from this call is committed.
            if edge < radius || edge + radius > if horizontal != 0 { height } else { stride } {
                return 3;
            }
            let (limit, block, hev) = thresholds[id];
            let center = (top + row) * stride + x;
            for i in 0..4 {
                filter(
                    data,
                    center + i * along,
                    step,
                    size,
                    limit,
                    block,
                    hev,
                    luma != 0,
                );
            }
        }
    }
    0
}
