// The 8-bit 4:2:0 reference interpolates chroma at quarter-sample phases in
// both directions. Preserve its binary64 evaluation and final byte rounding.
#[derive(Clone, Copy)]
pub(crate) struct Matrix {
    fixed: [i32; 6],
    gain: f64,
    bias: f64,
    red: f64,
    green_v: f64,
    green_u: f64,
    blue: f64,
}
impl Matrix {
    pub(crate) fn new(id: u32, full: bool) -> Option<Self> {
        let (r, b) = match id {
            1 => (0.2126, 0.0722),
            2 | 5 | 6 => (0.299, 0.114),
            9 => (0.2627, 0.0593),
            _ => return None,
        };
        let g = 1.0 - r - b;
        let gain = if full { 1.0 } else { 255.0 / 219.0 };
        let c = if full { 1.0 } else { 255.0 / 224.0 };
        let mut matrix = Self {
            fixed: [0; 6],
            gain,
            bias: if full { 0.0 } else { -16.0 * gain },
            red: 2.0 * (1.0 - r) * c,
            blue: 2.0 * (1.0 - b) * c,
            green_v: (2.0 * r * (1.0 - r)) / g * c,
            green_u: (2.0 * b * (1.0 - b)) / g * c,
        };
        let scale = f64::from(1 << PRECISION);
        let values = [
            matrix.gain,
            matrix.bias + 0.5,
            matrix.red / 16.0,
            matrix.green_v / 16.0,
            matrix.green_u / 16.0,
            matrix.blue / 16.0,
        ];
        for (dest, value) in matrix.fixed.iter_mut().zip(values) {
            *dest = (value * scale + if value < 0.0 { -0.5 } else { 0.5 }) as i32;
        }
        Some(matrix)
    }
    #[inline]
    fn pixel(self, y: u8, u: i32, v: i32) -> [u8; 4] {
        let luma = f64::from(y) * self.gain + self.bias;
        let cb = f64::from(u) * (1.0 / 16.0) - 128.0;
        let cr = f64::from(v) * (1.0 / 16.0) - 128.0;
        [
            (luma + self.red * cr + 0.5) as u8,
            (luma - self.green_v * cr - self.green_u * cb + 0.5) as u8,
            (luma + self.blue * cb + 0.5) as u8,
            255,
        ]
    }
}
// Q21 covers the extreme limited-range channel sums without i32 overflow.
// Rounding the six constants to integers introduces at most half a unit per
// factor. With luma <= 255 and |Cb|, |Cr| <= 2048 (scaled by 16), the largest
// error is (255 + 1 + 2048 + 2048) / 2 = 2176 units. Re-evaluate values near
// a rounding boundary in binary64, including exact ties in the reference.
const PRECISION: u32 = 21;
const ERROR: i32 = 2177;
const MASK: i32 = (1 << PRECISION) - 1;
impl Matrix {
    #[inline]
    fn fixed_pixel(self, y: u8, u: i32, v: i32) -> [u8; 4] {
        let [gain, bias, red, green_v, green_u, blue] = self.fixed;
        let cb = u - 2048;
        let cr = v - 2048;
        let l = i32::from(y) * gain + bias;
        let (r, g, b) = (l + cr * red, l - cr * green_v - cb * green_u, l + cb * blue);
        let near = |z: i32| ((z + ERROR) & MASK) <= 2 * ERROR;
        if near(r) || near(g) || near(b) {
            return self.pixel(y, u, v);
        }
        [
            (r >> PRECISION).clamp(0, 255) as u8,
            (g >> PRECISION).clamp(0, 255) as u8,
            (b >> PRECISION).clamp(0, 255) as u8,
            255,
        ]
    }
}
pub(crate) fn row420(
    y: &[u8],
    u0: &[u8],
    u1: &[u8],
    v0: &[u8],
    v1: &[u8],
    x: usize,
    sy: usize,
    matrix: Matrix,
    output: &mut [u8],
) {
    let weight = if sy & 1 != 0 { 1 } else { 3 };
    #[cfg(target_feature = "simd128")]
    {
        let mut i = 0;
        while i < y.len() && ((x + i) % 2 != 0 || x + i < 2) {
            i += 1
        }
        let first = i;
        while i + 8 <= y.len() && (x + i) / 2 + 7 <= u0.len() {
            if !simd::eight(
                &y[i..i + 8],
                u0,
                u1,
                v0,
                v1,
                x + i,
                weight,
                matrix,
                &mut output[i * 4..(i + 8) * 4],
            ) {
                scalar(
                    &y[i..i + 8],
                    u0,
                    u1,
                    v0,
                    v1,
                    x + i,
                    weight,
                    matrix,
                    &mut output[i * 4..(i + 8) * 4],
                );
            }
            i += 8;
        }
        scalar(
            &y[..first],
            u0,
            u1,
            v0,
            v1,
            x,
            weight,
            matrix,
            &mut output[..first * 4],
        );
        scalar(
            &y[i..],
            u0,
            u1,
            v0,
            v1,
            x + i,
            weight,
            matrix,
            &mut output[i * 4..],
        );
    }
    #[cfg(not(target_feature = "simd128"))]
    scalar(y, u0, u1, v0, v1, x, weight, matrix, output);
}
fn scalar(
    y: &[u8],
    u0: &[u8],
    u1: &[u8],
    v0: &[u8],
    v1: &[u8],
    x: usize,
    weight: i32,
    matrix: Matrix,
    output: &mut [u8],
) {
    if y.is_empty() {
        return;
    }
    let vertical = |a: u8, b: u8| (4 - weight) * i32::from(a) + weight * i32::from(b);
    let left = x.saturating_sub(1) / 2;
    let mut ul = vertical(u0[left], u1[left]);
    let mut vl = vertical(v0[left], v1[left]);
    let mut col = x;
    let end = x + y.len();
    while col < end {
        let right = col.div_ceil(2).min(u0.len() - 1);
        let ur = vertical(u0[right], u1[right]);
        let vr = vertical(v0[right], v1[right]);
        let until = (2 * right + 1).max(col + 1).min(end);
        while col < until {
            let w = if col & 1 == 0 { 3 } else { 1 };
            let i = col - x;
            output[4 * i..4 * i + 4].copy_from_slice(&matrix.fixed_pixel(
                y[i],
                (4 - w) * ul + w * ur,
                (4 - w) * vl + w * vr,
            ));
            col += 1;
        }
        ul = ur;
        vl = vr;
    }
}

#[cfg(target_feature = "simd128")]
mod simd {
    use super::{ERROR, MASK, Matrix, PRECISION};
    use core::arch::wasm32::*;

    #[inline(always)]
    fn load(bytes: &[u8]) -> v128 {
        let eight: &[u8; 8] = bytes[..8].try_into().unwrap();
        // SAFETY: the slice contains exactly eight readable bytes. The WASM
        // load accepts an unaligned source and zeros the upper eight lanes.
        unsafe { u16x8_extend_low_u8x16(v128_load64_zero(eight.as_ptr().cast())) }
    }
    #[inline(always)]
    fn chroma(top: &[u8], bottom: &[u8], start: usize, weight: i32) -> v128 {
        let a = load(&top[start..]);
        let b = load(&bottom[start..]);
        let v = i16x8_add(
            i16x8_shl(a, 2),
            i16x8_mul(i16x8_sub(b, a), i16x8_splat(weight as i16)),
        );
        let center = i16x8_shuffle::<1, 1, 2, 2, 3, 3, 4, 4>(v, v);
        let neighbor = i16x8_shuffle::<0, 2, 1, 3, 2, 4, 3, 5>(v, v);
        i16x8_sub(
            i16x8_add(i16x8_mul(center, i16x8_splat(3)), neighbor),
            i16x8_splat(2048),
        )
    }
    #[inline(always)]
    fn four(y: v128, cb: v128, cr: v128, m: [i32; 6]) -> (v128, v128) {
        let l = i32x4_add(i32x4_mul(y, i32x4_splat(m[0])), i32x4_splat(m[1]));
        let r = i32x4_add(l, i32x4_mul(cr, i32x4_splat(m[2])));
        let g = i32x4_sub(
            i32x4_sub(l, i32x4_mul(cr, i32x4_splat(m[3]))),
            i32x4_mul(cb, i32x4_splat(m[4])),
        );
        let b = i32x4_add(l, i32x4_mul(cb, i32x4_splat(m[5])));
        let near = |v| {
            u32x4_le(
                v128_and(i32x4_add(v, i32x4_splat(ERROR)), i32x4_splat(MASK)),
                i32x4_splat(2 * ERROR),
            )
        };
        let channel = |v| {
            i32x4_max(
                i32x4_splat(0),
                i32x4_min(i32x4_splat(255), i32x4_shr(v, PRECISION)),
            )
        };
        let rgb = v128_or(
            channel(r),
            v128_or(i32x4_shl(channel(g), 8), i32x4_shl(channel(b), 16)),
        );
        (
            v128_or(rgb, i32x4_splat(0xff000000u32 as i32)),
            v128_or(near(r), v128_or(near(g), near(b))),
        )
    }
    #[inline(always)]
    pub(super) fn eight(
        y: &[u8],
        u0: &[u8],
        u1: &[u8],
        v0: &[u8],
        v1: &[u8],
        x: usize,
        weight: i32,
        m: Matrix,
        out: &mut [u8],
    ) -> bool {
        let l = load(y);
        let u = chroma(u0, u1, x / 2 - 1, weight);
        let v = chroma(v0, v1, x / 2 - 1, weight);
        let (a, na) = four(
            i32x4_extend_low_i16x8(l),
            i32x4_extend_low_i16x8(u),
            i32x4_extend_low_i16x8(v),
            m.fixed,
        );
        let (b, nb) = four(
            i32x4_extend_high_i16x8(l),
            i32x4_extend_high_i16x8(u),
            i32x4_extend_high_i16x8(v),
            m.fixed,
        );
        if v128_any_true(v128_or(na, nb)) {
            return false;
        }
        let Some(dest) = out.get_mut(..32) else {
            return false;
        };
        // SAFETY: the checked output spans two disjoint unaligned v128 stores.
        unsafe {
            v128_store(dest.as_mut_ptr().cast(), a);
            v128_store(dest.as_mut_ptr().add(16).cast(), b);
        }
        true
    }
}
