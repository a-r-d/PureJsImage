use crate::{
    symbol::Decode,
    tile::{Header, Transform},
};
include!(concat!(env!("OUT_DIR"), "/quantizers.rs"));

#[inline]
fn reverse(i: usize, bits: u32) -> usize {
    const REVERSED: [u8; 64] = {
        let mut table = [0; 64];
        let mut i = 0;
        while i < 64 {
            table[i] = (i as u8).reverse_bits() >> 2;
            i += 1;
        }
        table
    };
    usize::from(REVERSED[i]) >> (6 - bits)
}

#[inline]
fn butterfly(v: &mut [i32; 64], a: usize, b: usize, angle: usize, flip: bool) {
    let (u, w) = (v[a], v[b]);
    let cos = COS[angle & 255];
    let sin = COS[(angle + 192) & 255];
    let l = (u * cos - w * sin + 2048) >> 12;
    let r = (u * sin + w * cos + 2048) >> 12;
    (v[a], v[b]) = if flip { (r, l) } else { (l, r) };
}
#[inline]
fn hadamard<const LIMIT: i32>(v: &mut [i32; 64], a: usize, b: usize, flip: bool) {
    let (a, b) = if flip { (b, a) } else { (a, b) };
    let (u, w) = (v[a], v[b]);
    v[a] = (u + w).clamp(-LIMIT, LIMIT - 1);
    v[b] = (u - w).clamp(-LIMIT, LIMIT - 1);
}

type Lane = i32;
include!("stages.rs");

#[cfg(target_feature = "simd128")]
#[path = "transform_simd.rs"]
mod simd;

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Dct,
    Adst,
    Identity,
    Wht,
}

fn line<const LIMIT: i32>(
    input: &[i32; 64],
    out: &mut [i32; 64],
    n: usize,
    k: Kind,
    lossless_shift: u32,
) -> Decode<()> {
    match k {
        Kind::Dct => {
            // DC-only DCTs broadcast one 45 degree rotation.
            if input[1..n].iter().all(|&x| x == 0) {
                out[..n].fill(((input[0] * 2896 + 2048) >> 12).clamp(-LIMIT, LIMIT - 1));
                return Ok(());
            }
            for i in 0..n {
                out[i] = input[reverse(i, n.ilog2())];
            }
            match n {
                4 => dct::<2, LIMIT>(out),
                8 => dct::<3, LIMIT>(out),
                16 => dct::<4, LIMIT>(out),
                32 => dct::<5, LIMIT>(out),
                64 => dct::<6, LIMIT>(out),
                _ => return Err(()),
            }
        }
        Kind::Adst if n == 4 => {
            let [a, b, c, d] = [input[0], input[1], input[2], input[3]];
            let s0 = 1321 * a + 3803 * c + 2482 * d;
            let s1 = 2482 * a - 1321 * c - 3803 * d;
            let s2 = 3344 * (a - c + d);
            let s3 = 3344 * b;
            for (o, v) in out.iter_mut().zip([s0 + s3, s1 + s3, s2, s0 + s1 - s3]) {
                *o = (v + 2048) >> 12;
            }
        }
        Kind::Adst => {
            let mut v = [0; 64];
            for i in 0..n {
                v[i] = input[if i & 1 != 0 { i - 1 } else { n - 1 - i }];
            }
            match n {
                8 => adst8::<LIMIT>(&mut v),
                16 => adst16::<LIMIT>(&mut v),
                _ => return Err(()),
            }
            for i in 0..n {
                let t = v[reverse(i ^ (i >> 1), n.ilog2())];
                out[i] = if i & 1 != 0 { -t } else { t };
            }
        }
        Kind::Identity => {
            for i in 0..n {
                let t = input[i];
                out[i] = match n {
                    4 => (t * 5793 + 2048) >> 12,
                    8 => t * 2,
                    16 => (t * 11586 + 2048) >> 12,
                    32 => t * 4,
                    _ => return Err(()),
                };
            }
        }
        Kind::Wht => {
            if n != 4 {
                return Err(());
            }
            let mut a = input[0] >> lossless_shift;
            let mut c = input[1] >> lossless_shift;
            let mut d = input[2] >> lossless_shift;
            let mut b = input[3] >> lossless_shift;
            a += c;
            d -= b;
            let e = (a - d) >> 1;
            b = e - b;
            c = e - c;
            a -= b;
            d += c;
            out[..4].copy_from_slice(&[a, b, c, d]);
        }
    }
    Ok(())
}

pub struct TransformScratch {
    pub matrices: [u8; 3 * MATRIX_SIZE],
    intermediate: [i32; 4096],
    pub residual: [i32; 4096],
}
impl TransformScratch {
    pub const fn new() -> Self {
        Self {
            matrices: [0; 3 * MATRIX_SIZE],
            intermediate: [0; 4096],
            residual: [0; 4096],
        }
    }
}

pub fn inverse<const D: u32>(
    header: &Header,
    tx: &Transform,
    values: &[i32],
    active: usize,
    scratch: &mut TransformScratch,
) -> Decode<()> {
    let w = tx.width;
    let h = tx.height;
    let ty = tx.tx_type;
    if ty >= 16
        || !matches!(w, 4 | 8 | 16 | 32 | 64)
        || !matches!(h, 4 | 8 | 16 | 32 | 64)
        || active > h
        || active * w != values.len()
        || tx.plane >= 3
        || (header.lossless && (w != 4 || h != 4))
    {
        return Err(());
    }
    let q = tx.quantizer as i32;
    let dc =
        (if D == 10 { &DC10 } else { &DC })[(q + header.q_dc[tx.plane]).clamp(0, 255) as usize];
    let ac =
        (if D == 10 { &AC10 } else { &AC })[(q + header.q_ac[tx.plane]).clamp(0, 255) as usize];
    let qm = header.qm[tx.plane];
    let matrix = if qm < 15 && !header.lossless && ty < 9 {
        let start = tx.plane * MATRIX_SIZE + matrix_offset(w.min(32), h.min(32))?;
        Some(
            scratch
                .matrices
                .get(start..start + w.min(32) * h.min(32))
                .ok_or(())?,
        )
    } else {
        None
    };
    let row_kind = if header.lossless {
        Kind::Wht
    } else {
        match ty {
            0 | 1 | 4 | 11 => Kind::Dct,
            2 | 3 | 5 | 6 | 7 | 8 | 13 | 15 => Kind::Adst,
            _ => Kind::Identity,
        }
    };
    let col_kind = if header.lossless {
        Kind::Wht
    } else {
        match ty {
            0 | 2 | 5 | 10 => Kind::Dct,
            1 | 3 | 4 | 6 | 7 | 8 | 12 | 14 => Kind::Adst,
            _ => Kind::Identity,
        }
    };
    let flip_y = matches!(ty, 4 | 6 | 8 | 14);
    let flip_x = matches!(ty, 5 | 6 | 7 | 15);
    let row_shift = if w == h {
        if w >= 16 { 2 } else { u32::from(w == 8) }
    } else if w.max(h) >= 4 * w.min(h) {
        1 + u32::from(w.max(h) >= 32)
    } else {
        u32::from(w.min(h) >= 8)
    };
    let bias = (1 << row_shift) >> 1;
    let rect = w == 2 * h || h == 2 * w;
    let shift = ((w.ilog2() + h.ilog2() - 3) / 2).saturating_sub(2);
    let mut input = [0i32; 64];
    let mut result = [0i32; 64];
    let intermediate = &mut scratch.intermediate;
    let output = &mut scratch.residual;
    let limit: i64 = 1 << (D + 7);
    for y in 0..active {
        for x in 0..w {
            let level = values[y * w + x];
            let mut quant = if y + x == 0 { dc } else { ac };
            if let Some(m) = matrix
                && x < 32
                && y < 32
            {
                quant = (quant * i32::from(m[x * h.min(32) + y]) + 16) >> 5;
            }
            // Magnitudes may have twenty extra bits, and matrices can
            // multiply the largest AC quantizer by almost eight.
            let product = i64::from(level) * i64::from(quant);
            let rounded = (product + ((product >> 63) & ((1 << shift) - 1))) >> shift;
            let v = rounded.clamp(-limit, limit - 1) as i32;
            input[x] = if rect { (v * 181 + 128) >> 8 } else { v };
        }
        if D == 10 {
            line::<131072>(&input, &mut result, w, row_kind, 2)?;
        } else {
            line::<32768>(&input, &mut result, w, row_kind, 2)?;
        }
        for x in 0..w {
            intermediate[y * w + x] = if header.lossless {
                result[x]
            } else {
                ((result[x] + bias) >> row_shift).clamp(-32768, 32767)
            };
        }
    }
    #[cfg(target_feature = "simd128")]
    if (col_kind == Kind::Dct && active > 1) || (col_kind == Kind::Adst && matches!(h, 8 | 16)) {
        return simd::columns(
            intermediate,
            output,
            w,
            h,
            active,
            col_kind == Kind::Dct,
            flip_x,
            flip_y,
        );
    }
    input[active..h].fill(0);
    for x in 0..w {
        for y in 0..active {
            input[y] = intermediate[y * w + x];
        }
        line::<32768>(&input, &mut result, h, col_kind, 0)?;
        let target_x = if flip_x { w - 1 - x } else { x };
        for y in 0..h {
            let target_y = if flip_y { h - 1 - y } else { y };
            output[target_y * w + target_x] = if header.lossless {
                result[y]
            } else {
                (result[y] + 8) >> 4
            };
        }
    }
    Ok(())
}
