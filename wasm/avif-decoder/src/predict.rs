use crate::{pixels::Plane, symbol::Decode, tile::Transform};
include!("predict_tables.rs");

pub fn cfl<const D: u32>(
    luma: &Plane,
    plane: &mut Plane,
    tx: &Transform,
    shift: usize,
    origin: [usize; 2],
) -> Decode<()> {
    let (w, h) = (tx.width, tx.height);
    let n = 1 << shift;
    let end_x = tx.pred.luma_end[0].checked_sub(origin[0]).ok_or(())?;
    let end_y = tx.pred.luma_end[1].checked_sub(origin[1]).ok_or(())?;
    let x0 = (tx.x << shift).checked_sub(origin[0]).ok_or(())?;
    let y0 = (tx.y << shift).checked_sub(origin[1]).ok_or(())?;
    if end_x < n || end_y < n || end_x > luma.width || end_y > luma.height {
        return Err(());
    }
    let mut values = [0i32; 32 * 32];
    if w > 32 || h > 32 {
        return Err(());
    }
    let mut sum = 0;
    for y in 0..h {
        let sy = (y0 + y * n).min(end_y - n);
        if sy < luma.start || sy + n > luma.start + luma.rows {
            return Err(());
        }
        for x in 0..w {
            let sx = (x0 + x * n).min(end_x - n);
            let mut value = 0;
            for r in 0..n {
                for c in 0..n {
                    value += luma.sample::<D>(sx + c, sy + r);
                }
            }
            value *= 8 >> (2 * shift);
            values[y * w + x] = value;
            sum += value;
        }
    }
    let avg = (sum + (w * h / 2) as i32) / (w * h) as i32;
    for y in 0..h.min(plane.height - tx.y) {
        let start = plane.at(tx.x, tx.y + y);
        for x in 0..w.min(plane.width - tx.x) {
            let delta = (values[y * w + x] - avg) * tx.pred.alpha;
            let scaled = delta.signum() * ((delta.abs() + 32) >> 6);
            plane.write::<D>(
                start + x,
                (plane.read::<D>(start + x) + scaled).clamp(0, (1 << D) - 1),
            );
        }
    }
    Ok(())
}

fn strength(size: usize, d: i32, smooth: bool) -> usize {
    let d = d.abs();
    match (smooth, size) {
        (true, 0..=8) => usize::from(d >= 40) + usize::from(d >= 64),
        (true, 9..=16) => usize::from(d >= 20) + usize::from(d >= 48),
        (true, 17..=24) => 3 * usize::from(d >= 4),
        (false, 0..=8) => usize::from(d >= 56),
        (false, 9..=16) => usize::from(d >= 40),
        (false, 17..=24) => usize::from(d >= 8) + usize::from(d >= 16) + usize::from(d >= 32),
        (false, 25..=32) => 1 + usize::from(d >= 4) + usize::from(d >= 32),
        _ => 3,
    }
}

fn filter(edge: &mut [i32], corner: i32, n: usize, s: usize) {
    let n = n.min(edge.len());
    if s == 0 || n == 0 {
        return;
    }
    let (a, b, c) = [(0, 4, 8), (0, 5, 6), (2, 4, 4)][s - 1];
    let mut ll = corner;
    let mut l = corner;
    let mut mid = edge[0];
    let last = edge[n - 1];
    let mut r = if n > 1 { edge[1] } else { last };
    for i in 0..n {
        let rr = if i + 2 < n { edge[i + 2] } else { last };
        edge[i] = (a * (ll + rr) + b * (l + r) + c * mid + 8) >> 4;
        ll = l;
        l = mid;
        mid = r;
        r = rr;
    }
}

fn upsample<const D: u32>(edge: &mut [i32; 257], n: usize, corner: i32) -> usize {
    // Expand backwards; a source sample is read before its slot is overwritten.
    for i in (0..n).rev() {
        let ll = if i >= 2 { edge[i - 2] } else { corner };
        let l = if i >= 1 { edge[i - 1] } else { corner };
        let m = edge[i];
        let r = if i + 1 < n { edge[i + 1] } else { m };
        edge[2 * i + 1] = ((9 * (l + m) - ll - r + 8) >> 4).clamp(0, (1 << D) - 1);
        edge[2 * i + 2] = m;
    }
    edge[0] = corner;
    2 * n + 1
}

#[inline]
fn interp(edge: &[i32], idx: i32, weight: i32, corner: i32) -> i32 {
    let sample = |i: i32| {
        if i < 0 {
            corner
        } else {
            edge[(i as usize).min(edge.len() - 1)]
        }
    };
    (sample(idx) * (32 - weight) + sample(idx + 1) * weight + 16) >> 5
}

pub fn intra<const D: u32>(
    plane: &mut Plane,
    tx: &Transform,
    edge_filter: bool,
    bounds: [usize; 2],
    a: &mut [i32; 257],
    l: &mut [i32; 257],
) -> Decode<()> {
    let (x, y, w, h) = (tx.x, tx.y, tx.width, tx.height);
    let pred = tx.pred;
    let mode = if pred.mode == 13 { 0 } else { pred.mode };
    let (vw, vh) = (w.min(plane.width - x), h.min(plane.height - y));
    let (above, left) = (y > 0, x > 0);
    let top_default = if left {
        plane.sample::<D>(x - 1, y)
    } else {
        (1 << (D - 1)) - 1
    };
    let left_default = if above {
        plane.sample::<D>(x, y - 1)
    } else {
        (1 << (D - 1)) + 1
    };
    let mut corner = if above && left {
        plane.sample::<D>(x - 1, y - 1)
    } else if above {
        left_default
    } else if left {
        top_default
    } else {
        1 << (D - 1)
    };
    let directional = (1..=8).contains(&mode);
    let angle = if directional {
        ANGLES[mode] + 3 * pred.delta
    } else {
        0
    };
    let mut na = if directional && angle >= 180 {
        0
    } else if directional && angle < 90 {
        w + h
    } else {
        w
    };
    let mut nl = if directional && angle <= 90 {
        0
    } else if directional && angle > 180 {
        w + h
    } else {
        h
    };
    // Even when writing the full transform for CfL, reference extension and
    // edge filtering stop at the visible tile boundary.
    let [right, bottom] = bounds;
    for i in 0..na {
        let col = (x + i).min(right - 1);
        let extra = pred.edges & 1 != 0
            && x + w < right
            && i < w + w.min(h)
            && (tx.plane == 0 || (above && plane.available(col, y - 1)));
        a[i] = if above && (i < w || extra) {
            plane.sample::<D>(col, y - 1)
        } else if i > 0 {
            a[i - 1]
        } else {
            top_default
        };
    }
    for i in 0..nl {
        let row = (y + i).min(bottom - 1);
        let extra = pred.edges & 2 != 0
            && y + h < bottom
            && i < h + w.min(h)
            && (tx.plane == 0 || (left && plane.available(x - 1, row)));
        l[i] = if left && (i < h || extra) {
            plane.sample::<D>(x - 1, row)
        } else if i > 0 {
            l[i - 1]
        } else {
            left_default
        };
    }
    if let Some(f) = pred.filter {
        let taps = TAPS.get(f).ok_or(())?;
        for r in (0..vh).step_by(2) {
            for c in (0..vw).step_by(4) {
                let nw = match (r, c) {
                    (0, 0) => corner,
                    (0, _) => a[c - 1],
                    (_, 0) => l[r - 1],
                    _ => plane.sample::<D>(x + c - 1, y + r - 1),
                };
                let mut input = [0; 7];
                input[0] = nw;
                for i in 0..4 {
                    input[1 + i] = if r == 0 {
                        a[c + i]
                    } else {
                        plane.sample::<D>(x + c + i, y + r - 1)
                    };
                }
                for i in 0..2 {
                    input[5 + i] = if c == 0 {
                        l[r + i]
                    } else {
                        plane.sample::<D>(x + c - 1, y + r + i)
                    };
                }
                for i in 0..8 {
                    let sum = input.iter().zip(&taps[i]).fold(8, |v, (a, b)| v + a * b);
                    let dest = plane.at(x + c + i % 4, y + r + i / 4);
                    plane.write::<D>(dest, (sum >> 4).clamp(0, (1 << D) - 1));
                }
            }
        }
        return Ok(());
    }
    if (9..=11).contains(&mode) {
        let wx = weights(w)?;
        let wy = weights(h)?;
        let bottom = l[h - 1];
        let right = a[w - 1];
        for r in 0..vh {
            let target = plane.at(x, y + r);
            for c in 0..vw {
                let hor = wx[c] * l[r] + (256 - wx[c]) * right;
                let ver = wy[r] * a[c] + (256 - wy[r]) * bottom;
                plane.write::<D>(
                    target + c,
                    match mode {
                        9 => (hor + ver + 256) >> 9,
                        10 => (ver + 128) >> 8,
                        _ => (hor + 128) >> 8,
                    },
                );
            }
        }
        return Ok(());
    }
    if directional && angle != 90 && angle != 180 {
        let mixed = (91..180).contains(&angle);
        let (mut astep, mut lstep) = (1, 1);
        if edge_filter {
            if mixed && w + h >= 24 {
                corner = (l[0] * 5 + corner * 6 + a[0] * 5 + 8) >> 4;
            }
            filter(
                &mut a[..na],
                corner,
                w.min(right - x) + if angle < 90 { h } else { 0 },
                strength(w + h, angle - 90, pred.smooth),
            );
            filter(
                &mut l[..nl],
                corner,
                h.min(bottom - y) + if angle > 180 { w } else { 0 },
                strength(w + h, angle - 180, pred.smooth),
            );
            let limit = if pred.smooth { 8 } else { 16 };
            if w + h <= limit && na > 0 && (1..40).contains(&(angle - 90).abs()) {
                na = upsample::<D>(a, na, corner);
                astep = 2;
            }
            if w + h <= limit && nl > 0 && (1..40).contains(&(angle - 180).abs()) {
                nl = upsample::<D>(l, nl, corner);
                lstep = 2;
            }
        }
        let derivative = |i: i32| DERIV.get(i as usize).copied().unwrap_or(0);
        let dx = derivative(if mixed { 180 - angle } else { angle });
        let dy = derivative(if mixed { angle - 90 } else { 270 - angle });
        for r in 0..vh {
            let target = plane.at(x, y + r);
            let top_delta = (r as i32 + 1) * dx * if mixed { -1 } else { 1 };
            for c in 0..vw {
                let projected = (c as i32) * 64 + top_delta;
                plane.write::<D>(
                    target + c,
                    if angle > 180 || (mixed && projected < -64) {
                        let d = (c as i32 + 1) * dy * if mixed { -1 } else { 1 };
                        let pos = (r as i32 * 64 + d) * lstep;
                        interp(
                            &l[..nl],
                            (pos >> 6) + if lstep == 2 { 2 } else { 0 },
                            (pos >> 1) & 31,
                            corner,
                        )
                    } else {
                        let pos = projected * astep;
                        interp(
                            &a[..na],
                            (pos >> 6) + if astep == 2 { 2 } else { 0 },
                            (pos >> 1) & 31,
                            corner,
                        )
                    },
                );
            }
        }
        return Ok(());
    }
    let dc = if mode == 0 && (above || left) {
        let n = (w * usize::from(above) + h * usize::from(left)) as i32;
        (if above { a[..w].iter().sum::<i32>() } else { 0 }
            + if left { l[..h].iter().sum::<i32>() } else { 0 }
            + n / 2)
            / n
    } else {
        1 << (D - 1)
    };
    for r in 0..vh {
        let start = plane.at(x, y + r);
        for c in 0..vw {
            plane.write::<D>(
                start + c,
                match mode {
                    0 => dc,
                    1..=8 if angle == 90 => a[c],
                    1..=8 => l[r],
                    12 => {
                        let base = a[c] + l[r] - corner;
                        let (dl, da, dt) = (
                            (base - l[r]).abs(),
                            (base - a[c]).abs(),
                            (base - corner).abs(),
                        );
                        if dl <= da && dl <= dt {
                            l[r]
                        } else if da <= dt {
                            a[c]
                        } else {
                            corner
                        }
                    }
                    _ => return Err(()),
                },
            );
        }
    }
    Ok(())
}
