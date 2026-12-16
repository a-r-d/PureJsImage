use crate::coeff::Coefficients;
use crate::mode_cdf::{ALL_ZERO, MODE_DEFAULTS, ModeCdfs};
use crate::palette::{Colors, Palettes};
use crate::symbol::{Decode, Symbols};

pub const MAX_WIDTH: usize = 4096;
pub const MAX_HEIGHT: usize = 65536;

#[derive(Clone, Copy, Default)]
pub struct Header {
    pub width: usize,
    pub height: usize,
    pub sb: usize,
    pub mono: bool,
    pub high_depth: bool,
    pub screen: bool,
    pub shift: usize, // both axes, 4:4:4 or 4:2:0
    pub update: bool,
    pub filter_intra: bool,
    pub edge_filter: bool,
    pub cdef: bool,
    pub cdef_bits: usize,
    pub base_q: usize,
    pub delta_q: bool,
    pub delta_q_resolution: usize,
    pub tx_select: bool,
    pub lossless: bool,
    pub reduced_tx: bool,
    pub restore: [usize; 3],
    pub units: [usize; 3],
    pub qm: [usize; 3],
    pub q_dc: [i32; 3],
    pub q_ac: [i32; 3],
}
impl Header {
    pub fn columns(self) -> usize {
        self.width.div_ceil(8) * 2
    }
    pub fn rows(self) -> usize {
        self.height.div_ceil(8) * 2
    }
    pub fn subsampling(self, plane: usize) -> usize {
        if plane == 0 { 0 } else { self.shift }
    }
    pub fn valid(self) -> bool {
        self.width != 0
            && self.width <= MAX_WIDTH
            && self.height != 0
            && self.height <= MAX_HEIGHT
            && matches!(self.sb, 64 | 128)
            && self.shift <= 1
            && self.cdef_bits <= 3
            && self.base_q <= 255
            && self.delta_q_resolution <= 3
            && self.restore.iter().all(|&t| t <= 3)
            && (0..3).all(|p| self.restore[p] == 0 || matches!(self.units[p], 32 | 64 | 128 | 256))
            && self.qm.iter().all(|&v| v <= 15)
            && self
                .q_dc
                .iter()
                .chain(&self.q_ac)
                .all(|&q| (-64..=63).contains(&q))
    }
}

#[derive(Clone, Copy, Default)]
pub struct Prediction {
    pub mode: usize,
    pub delta: i32,
    pub smooth: bool,
    pub edges: usize,
    pub filter: Option<usize>,
    pub palette: bool,
    pub alpha: i32,
    pub luma_end: [usize; 2],
}

#[derive(Clone, Copy)]
pub struct Transform {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
    pub plane: usize,
    pub pred: Prediction,
    pub tx_type: usize,
    pub quantizer: usize,
    pub skip: bool,
}

#[derive(Clone, Copy)]
pub struct Restoration {
    pub kind: usize,
    pub taps: [i8; 6],
    pub set: usize,
    pub weights: [i8; 2],
}
impl Restoration {
    const INITIAL: Self = Self {
        kind: 0,
        taps: [3, -7, 15, 3, -7, 15],
        set: 0,
        weights: [-32, 31],
    };
}

pub trait Reconstruction {
    fn begin_cfl_edge(&mut self, h: &Header, x: usize, y: usize, end: [usize; 2]) -> Decode<()>;
    fn end_cfl_edge(&mut self);
    fn palette(
        &mut self,
        p: usize,
        x: usize,
        y: usize,
        w: usize,
        h: usize,
        colors: &[u8; 8],
        indices: &[u8],
    ) -> Decode<()>;
    fn transform(
        &mut self,
        header: &Header,
        tx: &Transform,
        coefficients: &[i32],
        active_rows: usize,
    ) -> Decode<()>;
    fn restoration(&mut self, plane: usize, index: usize, unit: Restoration) -> Decode<()>;
    fn cdef(&mut self, x: usize, y: usize, index: u8) -> Decode<()>;
}

#[derive(Default, Clone, Copy)]
struct BlockEdge {
    size: u8,
    tx: u8,
    mode: u8,
    skip: u8,
}
#[derive(Default, Clone, Copy)]
struct Level {
    level: u8,
    dc: u8,
}
impl Level {
    fn signed(self) -> i32 {
        match self.dc {
            1 => -1,
            2 => 1,
            _ => 0,
        }
    }
}

struct Border<T> {
    above: [T; MAX_WIDTH / 4],
    left: [T; 32],
}
impl<T: Default + Copy> Border<T> {
    fn new() -> Self {
        Self {
            above: [T::default(); MAX_WIDTH / 4],
            left: [T::default(); 32],
        }
    }
    fn clear(&mut self) {
        self.above.fill(T::default());
        self.left.fill(T::default());
    }
    fn neighbors(&self, x: usize, y: usize) -> (T, T) {
        (
            if y == 0 { T::default() } else { self.above[x] },
            if x == 0 {
                T::default()
            } else {
                self.left[y % 32]
            },
        )
    }
    fn store(&mut self, x: usize, y: usize, w: usize, h: usize, above: T, left: T) {
        self.above[x..x + w].fill(above);
        self.left[y % 32..y % 32 + h].fill(left);
    }
}

pub struct Tile {
    pub header: Header,
    pub next_y: usize,
    symbols: Symbols,
    coeff: Coefficients,
    palettes: Palettes,
    cdfs: ModeCdfs,
    zero: [[[u16; 3]; 13]; 5],
    block: Border<BlockEdge>,
    uv: Border<u8>,
    level: [Border<Level>; 3],
    restored: [Restoration; 3],
    cdef_seen: [[bool; MAX_WIDTH / 64]; 2],
    quantizer: usize,
    values: [i32; 4096],
}

impl Tile {
    pub fn new() -> Self {
        Self {
            header: Header::default(),
            next_y: 0,
            symbols: Symbols::default(),
            coeff: Coefficients::new(),
            palettes: Palettes::new(),
            cdfs: MODE_DEFAULTS,
            zero: [[[0; 3]; 13]; 5],
            block: Border::new(),
            uv: Border::new(),
            level: core::array::from_fn(|_| Border::new()),
            restored: [Restoration::INITIAL; 3],
            cdef_seen: [[false; MAX_WIDTH / 64]; 2],
            quantizer: 0,
            values: [0; 4096],
        }
    }

    pub fn start(&mut self, h: Header, data: &[u8]) -> Decode<()> {
        if !h.valid() {
            return Err(());
        }
        self.symbols = Symbols::new(data, h.update)?;
        self.header = h;
        self.next_y = 0;
        self.quantizer = h.base_q;
        self.cdfs = MODE_DEFAULTS;
        let q = match h.base_q {
            0..=20 => 0,
            21..=60 => 1,
            61..=120 => 2,
            _ => 3,
        };
        self.coeff.reset(q)?;
        if h.screen {
            self.palettes.reset();
        }
        for (table, default) in self.zero.iter_mut().zip(ALL_ZERO.iter()) {
            for (cdf, &v) in table.iter_mut().zip(&default[q]) {
                *cdf = [v, 32768, 0];
            }
        }
        self.block.clear();
        self.uv.clear();
        for plane in &mut self.level {
            plane.clear();
        }
        self.values.fill(0);
        self.restored.fill(Restoration::INITIAL);
        Ok(())
    }

    pub fn band(&mut self, data: &[u8], sink: &mut impl Reconstruction) -> Decode<()> {
        self.band_in_frame(data, sink, [0, 0, self.header.width, self.header.height])
    }

    // Pixel predictors and entropy contexts use tile-local coordinates. AV1
    // restoration units belong to the full frame even when they span tiles.
    pub fn band_in_frame(
        &mut self,
        data: &[u8],
        sink: &mut impl Reconstruction,
        area: [usize; 4],
    ) -> Decode<()> {
        let h = self.header;
        let y = self.next_y;
        if y >= h.rows() {
            return Err(());
        }
        self.cdef_seen.fill([false; MAX_WIDTH / 64]);
        for x in (0..h.columns()).step_by(h.sb / 4) {
            self.restoration(
                data,
                sink,
                x + area[0] / 4,
                y + area[1] / 4,
                area[2],
                area[3],
            )?;
            self.partition(data, sink, x, y, h.sb, 7)?;
        }
        self.next_y += h.sb / 4;
        if self.next_y >= h.rows() {
            self.symbols.finish(data)?;
        }
        Ok(())
    }

    fn subexp(&mut self, data: &[u8], reference: i32, maximum: i32, bits: usize) -> Decode<i32> {
        let mut width = bits;
        let mut offset = 0;
        if self.symbols.bit(data)? != 0 {
            if self.symbols.bit(data)? != 0 {
                width += self.symbols.bit(data)? + 1;
            }
            offset = 1 << width;
        }
        let value = self.symbols.literal(data, width)? as i32 + offset;
        let recenter = |r: i32| {
            if value > 2 * r {
                value
            } else if value & 1 != 0 {
                r - (value + 1) / 2
            } else {
                r + value / 2
            }
        };
        Ok(if 2 * reference <= maximum {
            recenter(reference)
        } else {
            maximum - 1 - recenter(maximum - 1 - reference)
        })
    }

    fn restoration(
        &mut self,
        data: &[u8],
        sink: &mut impl Reconstruction,
        x: usize,
        y: usize,
        frame_width: usize,
        frame_height: usize,
    ) -> Decode<()> {
        let h = self.header;
        for p in 0..if h.mono { 1 } else { 3 } {
            let ty = h.restore[p];
            if ty == 0 {
                continue;
            }
            let shift = h.subsampling(p);
            let unit = h.units[p];
            let factor = 4 >> shift;
            let cols = ((frame_width.div_ceil(1 << shift) + unit / 2) / unit).max(1);
            let rows = ((frame_height.div_ceil(1 << shift) + unit / 2) / unit).max(1);
            for ry in
                (y * factor).div_ceil(unit)..((y + h.sb / 4) * factor).div_ceil(unit).min(rows)
            {
                for rx in
                    (x * factor).div_ceil(unit)..((x + h.sb / 4) * factor).div_ceil(unit).min(cols)
                {
                    let mut r = self.restored[p];
                    r.kind = if ty == 3 {
                        self.symbols.symbol(data, &mut self.cdfs.switchable)?
                    } else {
                        ty * self
                            .symbols
                            .symbol(data, &mut self.cdfs.restoration[ty - 1])?
                    };
                    if r.kind == 1 {
                        for i in 0..6 {
                            let (bias, maximum, bits) =
                                [(5, 16, 1), (23, 32, 2), (17, 64, 3)][i % 3];
                            r.taps[i] = if p != 0 && i % 3 == 0 {
                                0
                            } else {
                                (self.subexp(data, i32::from(r.taps[i]) + bias, maximum, bits)?
                                    - bias) as i8
                            };
                        }
                    } else if r.kind == 2 {
                        r.set = self.symbols.literal(data, 4)?;
                        r.weights[0] = if (10..14).contains(&r.set) {
                            0
                        } else {
                            (self.subexp(data, i32::from(r.weights[0]) + 96, 128, 4)? - 96) as i8
                        };
                        r.weights[1] = if r.set < 14 {
                            (self.subexp(data, i32::from(r.weights[1]) + 32, 128, 4)? - 32) as i8
                        } else {
                            (128 - i32::from(r.weights[0])).clamp(-32, 95) as i8
                        };
                    }
                    self.restored[p] = r;
                    sink.restoration(p, ry * cols + rx, r)?;
                }
            }
        }
        Ok(())
    }

    fn partition(
        &mut self,
        data: &[u8],
        sink: &mut impl Reconstruction,
        x: usize,
        y: usize,
        size: usize,
        edges: usize,
    ) -> Decode<()> {
        let h = self.header;
        if x >= h.columns() || y >= h.rows() {
            return Ok(());
        }
        let half = size / 2;
        let step = size / 8;
        let right = x + step < h.columns();
        let bottom = y + step < h.rows();
        let (above, left) = self.block.neighbors(x, y);
        let ctx = usize::from(y != 0 && usize::from(above.size) < size)
            + 2 * usize::from(x != 0 && usize::from(left.size) < size);
        let cdf: &mut [u16] = match size {
            8 => &mut self.cdfs.partition8[ctx],
            16 => &mut self.cdfs.partition16[ctx],
            32 => &mut self.cdfs.partition32[ctx],
            64 => &mut self.cdfs.partition64[ctx],
            128 => &mut self.cdfs.partition128[ctx],
            _ => return Err(()),
        };
        let part = if right && bottom {
            self.symbols.symbol(data, cdf)?
        } else if !right && !bottom {
            3
        } else {
            let prob = |i: usize| {
                i32::from(cdf.get(i).copied().unwrap_or(0))
                    - i32::from(cdf.get(i - 1).copied().unwrap_or(0))
            };
            let sum = if right {
                prob(2)
                    + prob(3)
                    + prob(4)
                    + prob(6)
                    + prob(7)
                    + if size == 128 { 0 } else { prob(9) }
            } else {
                prob(1)
                    + prob(3)
                    + prob(4)
                    + prob(5)
                    + prob(6)
                    + if size == 128 { 0 } else { prob(8) }
            };
            if !(0..=32768).contains(&sum) {
                return Err(());
            }
            if self
                .symbols
                .symbol(data, &mut [(32768 - sum) as u16, 32768, 0])?
                != 0
            {
                3
            } else if right {
                1
            } else {
                2
            }
        };
        let hor = [edges | 56, edges & if size == 8 { 60 } else { 56 }];
        let ver = [edges | 7, edges & if size == 8 { 55 } else { 7 }];
        let mut block = |x, y, w, h, e| self.block(data, sink, x, y, w, h, e);
        match part {
            0 => block(x, y, size, size, edges)?,
            1 => {
                block(x, y, size, half, hor[0])?;
                if bottom {
                    block(x, y + step, size, half, hor[1])?;
                }
            }
            2 => {
                block(x, y, half, size, ver[0])?;
                if right {
                    block(x + step, y, half, size, ver[1])?;
                }
            }
            3 if size == 8 => {
                block(x, y, 4, 4, 63)?;
                block(x + 1, y, 4, 4, (edges & 7) | 16)?;
                block(x, y + 1, 4, 4, edges | 1)?;
                block(x + 1, y + 1, 4, 4, edges & 52)?;
            }
            3 => {
                self.partition(data, sink, x, y, half, 63)?;
                self.partition(data, sink, x + step, y, half, edges & 7)?;
                self.partition(data, sink, x, y + step, half, 7 | (edges & 56))?;
                self.partition(data, sink, x + step, y + step, half, 0)?;
            }
            4 => {
                block(x, y, half, half, 63)?;
                block(x + step, y, half, half, ver[1])?;
                block(x, y + step, size, half, hor[1])?;
            }
            5 => {
                block(x, y, size, half, hor[0])?;
                block(x, y + step, half, half, ver[0])?;
                block(x + step, y + step, half, half, 0)?;
            }
            6 => {
                block(x, y, half, half, 63)?;
                block(x, y + step, half, half, hor[1])?;
                block(x + step, y, half, size, ver[1])?;
            }
            7 => {
                block(x, y, half, size, ver[0])?;
                block(x + step, y, half, half, hor[0])?;
                block(x + step, y + step, half, half, 0)?;
            }
            8 => {
                for (i, e) in [
                    hor[0],
                    56 | if size == 16 { edges & 4 } else { 0 },
                    56,
                    hor[1],
                ]
                .into_iter()
                .enumerate()
                {
                    block(x, y + i * size / 16, size, size / 4, e)?;
                }
            }
            9 => {
                for (i, e) in [
                    ver[0],
                    7 | if size == 16 { edges & 48 } else { 0 },
                    7,
                    ver[1],
                ]
                .into_iter()
                .enumerate()
                {
                    block(x + i * size / 16, y, size / 4, size, e)?;
                }
            }
            _ => return Err(()),
        }
        Ok(())
    }

    fn angle(&mut self, data: &[u8], mode: usize, w: usize, h: usize) -> Decode<i32> {
        if w * h < 64 || !(1..=8).contains(&mode) {
            return Ok(0);
        }
        Ok(self.symbols.symbol(data, &mut self.cdfs.angle[mode - 1])? as i32 - 3)
    }

    fn shape(
        &mut self,
        data: &[u8],
        x: usize,
        y: usize,
        w: usize,
        h: usize,
    ) -> Decode<(usize, usize)> {
        if self.header.lossless || w.max(h) == 4 {
            return Ok((4, 4));
        }
        let (mut w, mut h) = (w.min(64), h.min(64));
        if self.header.tx_select {
            let (a, l) = self.block.neighbors(x, y);
            let ctx = usize::from(usize::from(a.tx) >= w) + usize::from(usize::from(l.tx) >= h);
            let cdf: &mut [u16] = match w.max(h) {
                8 => &mut self.cdfs.depth8[ctx],
                16 => &mut self.cdfs.depth16[ctx],
                32 => &mut self.cdfs.depth32[ctx],
                64 => &mut self.cdfs.depth64[ctx],
                _ => return Err(()),
            };
            let depth = self.symbols.symbol(data, cdf)?;
            for _ in 0..depth {
                match w.cmp(&h) {
                    core::cmp::Ordering::Equal => {
                        w = (w / 2).max(4);
                        h = (h / 2).max(4);
                    }
                    core::cmp::Ordering::Greater => w = (w / 2).max(4),
                    core::cmp::Ordering::Less => h = (h / 2).max(4),
                }
            }
        }
        Ok((w, h))
    }

    fn block(
        &mut self,
        data: &[u8],
        sink: &mut impl Reconstruction,
        x: usize,
        y: usize,
        w: usize,
        h: usize,
        edges: usize,
    ) -> Decode<()> {
        let f = self.header;
        if x >= f.columns() || y >= f.rows() {
            return Ok(());
        }
        let (a, l) = self.block.neighbors(x, y);
        let skip = self
            .symbols
            .symbol(data, &mut self.cdfs.skip[usize::from(a.skip + l.skip)])?
            != 0;
        if !skip && !f.lossless && f.cdef && !self.cdef_seen[y / 16 % 2][x / 16] {
            let index = self.symbols.literal(data, f.cdef_bits)? as u8 + 1;
            for r in (y..(y + h / 4).min(f.rows())).step_by(16) {
                for c in (x..(x + w / 4).min(f.columns())).step_by(16) {
                    self.cdef_seen[r / 16 % 2][c / 16] = true;
                    sink.cdef(c / 16, r / 16, index)?;
                }
            }
        }
        if f.delta_q && ((x | y) & (f.sb / 4 - 1)) == 0 && !(skip && w == f.sb && h == f.sb) {
            let mut d = self.symbols.symbol(data, &mut self.cdfs.delta_q)? as i32;
            if d == 3 {
                let n = 1 + self.symbols.literal(data, 3)?;
                d = (self.symbols.literal(data, n)? + 1 + (1 << n)) as i32;
            }
            if d != 0 && self.symbols.bit(data)? != 0 {
                d = -d;
            }
            self.quantizer =
                (self.quantizer as i32 + (d << f.delta_q_resolution)).clamp(1, 255) as usize;
        }
        const CTX: [usize; 13] = [0, 1, 2, 3, 4, 4, 4, 4, 3, 0, 1, 2, 0];
        let ym = self.symbols.symbol(
            data,
            &mut self.cdfs.y_mode[CTX[a.mode as usize]][CTX[l.mode as usize]],
        )?;
        let yd = self.angle(data, ym, w, h)?;
        let smooth = |v: u8| (9..=11).contains(&v);
        let sx = f.shift;
        let chroma = !f.mono && !(sx == 1 && ((h == 4 && y & 1 == 0) || (w == 4 && x & 1 == 0)));
        let mut um = 0;
        let mut alpha = [0i32; 2];
        if chroma {
            let cfl = if f.lossless {
                (w >> sx).max(h >> sx) <= 4
            } else {
                w.max(h) <= 32 && (w.max(h) < 32 || w.min(h) >= 8)
            };
            um = if cfl {
                self.symbols.symbol(data, &mut self.cdfs.uv[ym])?
            } else {
                self.symbols.symbol(data, &mut self.cdfs.uv_no_cfl[ym])?
            };
            if um == 13 {
                let signs = self.symbols.symbol(data, &mut self.cdfs.cfl_sign)? + 1;
                let signs = [signs / 3, signs % 3];
                for p in 0..2 {
                    let sign = signs[p];
                    if sign != 0 {
                        let ctx = (sign - 1) * 3 + signs[1 - p];
                        let m =
                            self.symbols.symbol(data, &mut self.cdfs.cfl_alpha[ctx])? as i32 + 1;
                        alpha[p] = if sign == 1 { -m } else { m };
                    }
                }
            }
        }
        let ud = self.angle(data, um, w, h)?;
        let (ua, ul) = self.uv.neighbors(x >> sx, y >> sx);
        let mut colors = [Colors::default(); 3];
        if f.screen && w.max(h) <= 64 && w + h >= 16 {
            let ctx = (w.ilog2() + h.ilog2() - 6) as usize;
            if ym == 0 {
                colors[0] = self
                    .palettes
                    .colors(&mut self.symbols, data, 0, ctx, x, y, false)?;
            }
            if chroma && um == 0 {
                colors[1] = self.palettes.colors(
                    &mut self.symbols,
                    data,
                    1,
                    ctx,
                    x,
                    y,
                    colors[0].count != 0,
                )?;
                if colors[1].count != 0 {
                    colors[2] = Palettes::v_colors(&mut self.symbols, data, colors[1].count)?;
                }
            }
        }
        let filter = if colors[0].count == 0 && ym == 0 && f.filter_intra && w.max(h) <= 32 {
            let cdf = &mut self.cdfs.filter[w.ilog2() as usize - 2][h.ilog2() as usize - 2];
            if cdf[0] == 0 {
                return Err(());
            }
            if self.symbols.symbol(data, cdf)? != 0 {
                Some(self.symbols.symbol(data, &mut self.cdfs.filter_mode)?)
            } else {
                None
            }
        } else {
            None
        };
        let cw = (w >> sx).max(4);
        let ch = (h >> sx).max(4);
        let (uw, uh) = if f.lossless {
            (4, 4)
        } else {
            (cw.min(32), ch.min(32))
        };
        let visible_w = w.min((f.columns() - x) * 4);
        let visible_h = h.min((f.rows() - y) * 4);
        let uv_w = cw.min((visible_w / 4).div_ceil(1 << sx) * 4);
        let uv_h = ch.min((visible_h / 4).div_ceil(1 << sx) * 4);
        if f.screen {
            if colors[0].count != 0 {
                self.palettes.paint(
                    &mut self.symbols,
                    data,
                    sink,
                    0,
                    x * 4,
                    y * 4,
                    w,
                    h,
                    visible_w,
                    visible_h,
                    colors[0],
                    colors[0],
                )?;
            }
            if colors[1].count != 0 {
                self.palettes.paint(
                    &mut self.symbols,
                    data,
                    sink,
                    1,
                    (x >> sx) * 4,
                    (y >> sx) * 4,
                    cw,
                    ch,
                    uv_w,
                    uv_h,
                    colors[1],
                    colors[2],
                )?;
            }
            self.palettes
                .store(x, y, visible_w / 4, visible_h / 4, [colors[0], colors[1]]);
        }
        let (tw, th) = self.shape(data, x, y, w, h)?;
        // CfL uses samples out to the end of the final luma transform,
        // even if the frame ends partway through it.
        let mut luma_end = [x * 4 + visible_w, y * 4 + visible_h];
        let clipped = um == 13 && (visible_w % tw != 0 || visible_h % th != 0);
        if clipped {
            luma_end = [
                x * 4 + visible_w.div_ceil(tw) * tw,
                y * 4 + visible_h.div_ceil(th) * th,
            ];
            sink.begin_cfl_edge(&f, x * 4, y * 4, luma_end)?;
        }
        for oy in (0..visible_h).step_by(64) {
            for ox in (0..visible_w).step_by(64) {
                let chunk_w = (visible_w - ox).min(64);
                let chunk_h = (visible_h - oy).min(64);
                for p in 0..if chroma { 3 } else { 1 } {
                    let shift = f.subsampling(p);
                    let px = ox >> shift;
                    let py = oy >> shift;
                    let pw = chunk_w >> shift;
                    let ph = chunk_h >> shift;
                    let (bw, bh, txw, txh, padw, padh, mode, delta, sm, mask) = if p == 0 {
                        (
                            visible_w,
                            visible_h,
                            tw,
                            th,
                            w,
                            h,
                            ym,
                            yd,
                            smooth(a.mode) || smooth(l.mode),
                            1,
                        )
                    } else {
                        (
                            uv_w,
                            uv_h,
                            uw,
                            uh,
                            cw,
                            ch,
                            um,
                            ud,
                            smooth(ua) || smooth(ul),
                            1 << (2 * shift),
                        )
                    };
                    let tr = px + pw < bw || (py == 0 && edges & mask != 0);
                    let bl = px == 0 && (py + ph < bh || edges & (mask << 3) != 0);
                    for ty in (0..ph).step_by(txh) {
                        for tx in (0..pw).step_by(txw) {
                            let pred = Prediction {
                                mode,
                                delta,
                                smooth: sm,
                                edges: usize::from(tx + txw < pw || (ty == 0 && tr))
                                    | (usize::from(tx == 0 && (ty + txh < ph || bl)) << 1),
                                palette: colors[p].count != 0,
                                filter: if p == 0 { filter } else { None },
                                alpha: if p == 0 { 0 } else { alpha[p - 1] },
                                luma_end,
                            };
                            let work = Transform {
                                x: (x >> shift) * 4 + px + tx,
                                y: (y >> shift) * 4 + py + ty,
                                width: txw,
                                height: txh,
                                plane: p,
                                pred,
                                tx_type: 0,
                                quantizer: self.quantizer,
                                skip,
                            };
                            self.residual(data, sink, work, padw > txw || padh > txh)?;
                        }
                    }
                }
            }
        }
        if clipped {
            sink.end_cfl_edge();
        }
        let base = BlockEdge {
            size: w as u8,
            tx: tw as u8,
            mode: ym as u8,
            skip: skip as u8,
        };
        self.block.store(
            x,
            y,
            visible_w / 4,
            visible_h / 4,
            base,
            BlockEdge {
                size: h as u8,
                tx: th as u8,
                ..base
            },
        );
        if chroma {
            self.uv
                .store(x >> sx, y >> sx, uv_w / 4, uv_h / 4, um as u8, um as u8);
        }
        Ok(())
    }

    fn residual(
        &mut self,
        data: &[u8],
        sink: &mut impl Reconstruction,
        mut tx: Transform,
        larger: bool,
    ) -> Decode<()> {
        let h = self.header;
        let Transform {
            x,
            y,
            width: w,
            height: ht,
            plane: p,
            ..
        } = tx;
        let shift = h.subsampling(p);
        let mx = x / 4;
        let my = y / 4;
        let nw = (w / 4).min((h.columns() >> shift) - mx);
        let nh = (ht / 4).min((h.rows() >> shift) - my);
        let edge = &mut self.level[p];
        let mut max = [0; 2];
        let mut flags = [0; 2];
        let mut sign = 0;
        if !tx.skip {
            for (side, row) in [
                if my > 0 {
                    &edge.above[mx..mx + nw]
                } else {
                    &[]
                },
                if mx > 0 {
                    &edge.left[my % 32..my % 32 + nh]
                } else {
                    &[]
                },
            ]
            .into_iter()
            .enumerate()
            {
                for v in row {
                    max[side] = max[side].max(v.level);
                    flags[side] |= v.dc | v.level;
                    sign += v.signed();
                }
            }
        }
        let hi = max[0].max(max[1]);
        let lo = max[0].min(max[1]);
        let ctx = if p == 0 {
            if !larger {
                0
            } else if hi == 0 {
                1
            } else if lo == 0 {
                2 + usize::from(hi > 3)
            } else if hi <= 3 {
                4
            } else if lo <= 3 {
                5
            } else {
                6
            }
        } else {
            7 + usize::from(flags[0] != 0) + usize::from(flags[1] != 0) + 3 * usize::from(larger)
        };
        let size = (w.ilog2() + ht.ilog2() - 3) as usize / 2;
        let mut level = Level::default();
        let mut rows = 0;
        if !tx.skip && self.symbols.symbol(data, &mut self.zero[size][ctx])? == 0 {
            const MODE_TX: [usize; 14] = [0, 1, 2, 0, 3, 1, 2, 2, 1, 3, 1, 2, 3, 0];
            if !h.lossless && w.max(ht) < 32 {
                tx.tx_type = if p != 0 {
                    MODE_TX[tx.pred.mode]
                } else {
                    let d = tx.pred.filter.map_or(tx.pred.mode, |f| [0, 1, 2, 6, 0][f]);
                    let category = w.min(ht);
                    if category == 16 || h.reduced_tx {
                        let cdf = if category == 16 {
                            &mut self.cdfs.tx16[d]
                        } else {
                            &mut self.cdfs.reduced_tx[category.ilog2() as usize - 2][d]
                        };
                        [9, 0, 3, 1, 2][self.symbols.symbol(data, cdf)?]
                    } else {
                        let cdf = if category == 4 {
                            &mut self.cdfs.tx4[d]
                        } else {
                            &mut self.cdfs.tx8[d]
                        };
                        [9, 0, 10, 11, 3, 1, 2][self.symbols.symbol(data, cdf)?]
                    }
                };
            }
            let r = self.coeff.read(
                &mut self.symbols,
                data,
                p,
                w,
                ht,
                tx.tx_type,
                if sign < 0 {
                    1
                } else if sign > 0 {
                    2
                } else {
                    0
                },
                &mut self.values,
            )?;
            level = Level {
                level: r.level,
                dc: r.dc,
            };
            rows = r.active_rows;
        }
        sink.transform(&h, &tx, &self.values[..rows * w], rows)?;
        self.values[..rows * w].fill(0);
        edge.store(mx, my, nw, nh, level, level);
        Ok(())
    }
}
