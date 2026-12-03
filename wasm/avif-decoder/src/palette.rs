use crate::{
    symbol::{Decode, Symbols},
    tile::{MAX_WIDTH, Reconstruction},
};

include!(concat!(env!("OUT_DIR"), "/palette_tables.rs"));

#[derive(Clone, Copy, Default)]
pub struct Colors {
    pub count: u8,
    pub values: [u8; 8],
}

pub struct Palettes {
    y_mode: [[[u16; 3]; 3]; 7],
    uv_mode: [[u16; 3]; 2],
    sizes: [[[u16; 8]; 7]; 2],
    maps: [[[[u16; 9]; 5]; 7]; 2],
    above: [[Colors; MAX_WIDTH / 4]; 2],
    left: [[Colors; 32]; 2],
}
impl Palettes {
    pub fn new() -> Self {
        Self {
            y_mode: Y_MODE,
            uv_mode: UV_MODE,
            sizes: SIZES,
            maps: MAPS,
            above: [[Colors::default(); MAX_WIDTH / 4]; 2],
            left: [[Colors::default(); 32]; 2],
        }
    }
    pub fn reset(&mut self) {
        self.y_mode = Y_MODE;
        self.uv_mode = UV_MODE;
        self.sizes = SIZES;
        self.maps = MAPS;
        for edge in &mut self.above {
            edge.fill(Colors::default());
        }
        for edge in &mut self.left {
            edge.fill(Colors::default());
        }
    }
    pub fn colors(
        &mut self,
        s: &mut Symbols,
        data: &[u8],
        p: usize,
        ctx: usize,
        x: usize,
        y: usize,
        has_y: bool,
    ) -> Decode<Colors> {
        let above = if y > 0 {
            self.above[p][x]
        } else {
            Colors::default()
        };
        let left = if x > 0 {
            self.left[p][y % 32]
        } else {
            Colors::default()
        };
        let cdf = if p == 0 {
            &mut self.y_mode[ctx][usize::from(above.count != 0) + usize::from(left.count != 0)]
        } else {
            &mut self.uv_mode[usize::from(has_y)]
        };
        if s.symbol(data, cdf)? == 0 {
            return Ok(Colors::default());
        }
        let count = 2 + s.symbol(data, &mut self.sizes[p][ctx])?;
        let mut colors = Colors {
            count: count as u8,
            ..Colors::default()
        };
        let mut cache = [0; 16];
        let a = if y % 16 != 0 {
            usize::from(above.count)
        } else {
            0
        };
        let n = a + usize::from(left.count);
        cache[..a].copy_from_slice(&above.values[..a]);
        cache[a..n].copy_from_slice(&left.values[..usize::from(left.count)]);
        cache[..n].sort_unstable();
        let mut used = 0;
        for i in 0..n {
            if used == count {
                break;
            }
            if i > 0 && cache[i] == cache[i - 1] {
                continue;
            }
            if s.bit(data)? != 0 {
                colors.values[used] = cache[i];
                used += 1;
            }
        }
        if used < count {
            let mut value = s.literal(data, 8)?;
            colors.values[used] = value as u8;
            used += 1;
            if used < count {
                let mut bits = 5 + s.literal(data, 2)?;
                let min_delta = usize::from(p == 0);
                while used < count {
                    value = (value + s.literal(data, bits)? + min_delta).min(255);
                    colors.values[used] = value as u8;
                    used += 1;
                    if value + min_delta >= 255 {
                        colors.values[used..count].fill(255);
                        break;
                    }
                    bits = bits.min(1 + (255 - value - min_delta).ilog2() as usize);
                }
            }
        }
        colors.values[..count].sort_unstable();
        Ok(colors)
    }

    pub fn v_colors(s: &mut Symbols, data: &[u8], count: u8) -> Decode<Colors> {
        let mut c = Colors {
            count,
            ..Colors::default()
        };
        if s.bit(data)? != 0 {
            let bits = 4 + s.literal(data, 2)?;
            c.values[0] = s.literal(data, 8)? as u8;
            for i in 1..usize::from(count) {
                let delta = s.literal(data, bits)? as u8;
                c.values[i] = if delta != 0 && s.bit(data)? != 0 {
                    c.values[i - 1].wrapping_sub(delta)
                } else {
                    c.values[i - 1].wrapping_add(delta)
                };
            }
        } else {
            for v in &mut c.values[..usize::from(count)] {
                *v = s.literal(data, 8)? as u8;
            }
        }
        Ok(c)
    }
    pub fn store(&mut self, x: usize, y: usize, w: usize, h: usize, colors: [Colors; 2]) {
        for (p, c) in colors.into_iter().enumerate() {
            self.above[p][x..x + w].fill(c);
            self.left[p][y % 32..y % 32 + h].fill(c);
        }
    }

    pub fn paint(
        &mut self,
        s: &mut Symbols,
        data: &[u8],
        sink: &mut impl Reconstruction,
        p: usize,
        x: usize,
        y: usize,
        w: usize,
        h: usize,
        vw: usize,
        vh: usize,
        c: Colors,
        v: Colors,
    ) -> Decode<()> {
        let count = usize::from(c.count);
        if !(2..=8).contains(&count) || w > 64 || h > 64 || vw == 0 || vh == 0 || vw > w || vh > h {
            return Err(());
        }
        let mut indices = [0u8; 4096];
        let bits = count.ilog2() as usize + 1;
        let cutoff = (1 << bits) - count;
        let first = s.literal(data, bits - 1)?;
        indices[0] = if first < cutoff {
            first
        } else {
            2 * first - cutoff + s.bit(data)?
        } as u8;
        for d in 1..vw + vh - 1 {
            for col in (d.saturating_sub(vh - 1)..=d.min(vw - 1)).rev() {
                let row = d - col;
                let at = row * w + col;
                let mut scores = [0usize; 8];
                if col > 0 {
                    scores[indices[at - 1] as usize] += 2;
                }
                if row > 0 {
                    scores[indices[at - w] as usize] += 2;
                    if col > 0 {
                        scores[indices[at - w - 1] as usize] += 1;
                    }
                }
                let mut order = [0, 1, 2, 3, 4, 5, 6, 7];
                for i in 0..3.min(count) {
                    let mut best = i;
                    for j in i + 1..count {
                        if scores[order[j]] > scores[order[best]] {
                            best = j;
                        }
                    }
                    order[i..=best].rotate_right(1);
                }
                let hash = scores[order[0]] + 2 * scores[order[1]] + 2 * scores[order[2]];
                let ctx = match hash {
                    2 => 0,
                    8 => 1,
                    7 => 2,
                    6 => 3,
                    5 => 4,
                    _ => return Err(()),
                };
                let idx = s.symbol(data, &mut self.maps[p][count - 2][ctx][..count + 1])?;
                indices[at] = order[idx] as u8;
            }
        }
        // The edge transform can overhang the visible coded rectangle.
        for row in 0..vh {
            let last = indices[row * w + vw - 1];
            indices[row * w + vw..(row + 1) * w].fill(last);
        }
        for row in vh..h {
            indices.copy_within((vh - 1) * w..vh * w, row * w);
        }
        sink.palette(p, x, y, w, h, &c.values, &indices)?;
        if p == 1 {
            sink.palette(2, x, y, w, h, &v.values, &indices)?;
        }
        Ok(())
    }
}
