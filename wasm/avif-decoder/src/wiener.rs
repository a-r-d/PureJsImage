use crate::pixels::{read_sample, write_sample};
use crate::{MAX_ROWS, TILE};

fn taps(bytes: &[u8]) -> [i32; 4] {
    let a = i32::from(bytes[0] as i8);
    let b = i32::from(bytes[1] as i8);
    let c = i32::from(bytes[2] as i8);
    [a, b, c, 128 - 2 * (a + b + c)]
}

pub fn restore<const D: u32>(
    input: &[u8],
    stride: usize,
    output: &mut [u8],
    pitch: usize,
    width: usize,
    height: usize,
    record: &[u8],
) {
    let bytes = 1 + usize::from(D > 8);
    let [h0, h1, h2, h3] = taps(&record[4..7]);
    let [v0, v1, v2, v3] = taps(&record[1..4]);
    let mut intermediate = [0_i16; TILE * (MAX_ROWS + 6)];
    for row in 0..height + 6 {
        let src = &input[row * stride * bytes..][..(width + 6) * bytes];
        let dst = &mut intermediate[row * TILE..][..width];
        for (x, d) in dst.iter_mut().enumerate() {
            let at = |c: usize| read_sample::<D>(src, x + c);
            let sum =
                h0 * (at(0) + at(6)) + h1 * (at(1) + at(5)) + h2 * (at(2) + at(4)) + h3 * at(3);
            *d = ((sum + 4) >> 3).clamp(-(1 << (D + 3)), 3 * (1 << (D + 3)) - 1) as i16;
        }
    }
    for row in 0..height {
        let src = &intermediate[row * TILE..][..7 * TILE];
        let dst = &mut output[row * pitch * bytes..][..width * bytes];
        for x in 0..width {
            let at = |r: usize| i32::from(src[r * TILE + x]);
            let sum =
                v0 * (at(0) + at(6)) + v1 * (at(1) + at(5)) + v2 * (at(2) + at(4)) + v3 * at(3);
            write_sample::<D>(dst, x, ((sum + 1024) >> 11).clamp(0, (1 << D) - 1));
        }
    }
}
