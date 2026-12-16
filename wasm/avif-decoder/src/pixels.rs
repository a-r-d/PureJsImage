use crate::predict;
use crate::symbol::Decode;
use crate::tile::{Header, Reconstruction, Restoration, Transform};
use crate::transform::{TransformScratch, inverse};

pub const DIRECTORY_WORDS: usize = 16;
pub const UNIT_BYTES: usize = 16;

// The first scanline in each plane carries the previous band's bottom edge.
// All remaining samples and post-filter maps are local to this superblock row.
pub struct Plane<'a> {
    pub width: usize,
    pub height: usize,
    pub start: usize,
    pub rows: usize,
    pub pixels: &'a mut [u8],
    pub widths: &'a mut [u8],
    pub heights: &'a mut [u8],
}
impl Plane<'_> {
    #[inline]
    pub fn at(&self, x: usize, y: usize) -> usize {
        (y + 1 - self.start) * self.width + x
    }
    #[inline]
    pub fn sample<const D: u32>(&self, x: usize, y: usize) -> i32 {
        self.read::<D>(self.at(x, y))
    }
    #[inline]
    pub fn read<const D: u32>(&self, at: usize) -> i32 {
        read_sample::<D>(self.pixels, at)
    }
    #[inline]
    pub fn write<const D: u32>(&mut self, at: usize, value: i32) {
        write_sample::<D>(self.pixels, at, value)
    }
    fn add_residual<const D: u32>(
        &mut self,
        tx: &Transform,
        residual: &[i32],
        w: usize,
        ht: usize,
    ) {
        for r in 0..ht {
            let dest = self.at(tx.x, tx.y + r);
            for c in 0..w {
                let value = self.read::<D>(dest + c) + residual[r * tx.width + c];
                self.write::<D>(dest + c, value.clamp(0, (1 << D) - 1));
            }
        }
    }
    pub fn available(&self, x: usize, y: usize) -> bool {
        if x >= self.width || y >= self.height {
            return false;
        }
        if y < self.start {
            return y + 1 == self.start;
        }
        if y >= self.start + self.rows {
            return false;
        }
        self.widths[(y - self.start) / 4 * (self.width / 4) + x / 4] != 0
    }
}

// A clipped CfL block spans at most 32 samples. Directional predictors
// reach 64 along either edge. Allow four preceding samples on each axis
// for paired 4x4 luma blocks and one extra row for Plane's band layout.
const EDGE: usize = 68;
struct CflEdge {
    origin: [usize; 2],
    width: usize,
    height: usize,
    data: [u8; EDGE * (EDGE + 1) * 2],
}

impl CflEdge {
    fn plane(&mut self) -> Plane<'_> {
        Plane {
            width: self.width,
            height: self.height,
            start: 0,
            rows: self.height,
            pixels: &mut self.data,
            widths: &mut [],
            heights: &mut [],
        }
    }

    fn begin<const D: u32>(
        &mut self,
        luma: &Plane,
        x: usize,
        y: usize,
        end: [usize; 2],
    ) -> Decode<()> {
        if x >= luma.width
            || y < luma.start
            || y >= luma.height
            || y >= luma.start + luma.rows
            || end[0] <= x
            || end[0] > x + 32
            || end[1] <= y
            || end[1] > y + 32
        {
            return Err(());
        }
        let ox = x.saturating_sub(4);
        let oy = y.saturating_sub(4).max(luma.start.saturating_sub(1));
        self.origin = [ox, oy];
        self.width = (luma.width.max(end[0]) - ox).min(EDGE);
        self.height = (luma.height.max(end[1]) - oy).min(EDGE);
        let mut edge = self.plane();
        for row in 0..edge.height {
            let sy = (oy + row).min(luma.height.min(luma.start + luma.rows) - 1);
            let through = if oy + row < y {
                edge.width
            } else if oy + row < end[1] {
                end[0] - ox
            } else {
                x - ox
            };
            let start = edge.at(0, row);
            for col in 0..through {
                let sx = (ox + col).min(luma.width - 1);
                edge.write::<D>(start + col, luma.sample::<D>(sx, sy));
            }
        }
        Ok(())
    }
}

pub struct Output<'a> {
    edge: CflEdge,
    pub planes: [Plane<'a>; 3],
    pub(crate) scratch: &'a mut TransformScratch,
    above: [i32; 257],
    left: [i32; 257],
    pub(crate) skip: &'a mut [u8],
    pub(crate) cdef: &'a mut [u8],
    pub(crate) units: &'a mut [u8],
    pub unit_count: usize,
    y: usize,
}

pub fn arena_bytes(h: Header) -> usize {
    let bytes_per_sample = 1 + usize::from(h.high_depth);
    let mut size = usize::from(h.high_depth);
    for p in 0..if h.mono { 1 } else { 3 } {
        let shift = h.subsampling(p);
        let w = (h.columns() * 4) >> shift;
        let n = h.sb >> shift;
        size += w * (1 + n) * bytes_per_sample + w * n / 8;
    }
    let cdef_cols = h.width.div_ceil(64);
    size + h.columns() * (h.sb / 4)
        + cdef_cols * (h.sb / 64)
        + UNIT_BYTES * 3 * h.width.div_ceil(32) * (h.sb / 32)
}

fn take<'a>(rest: &mut &'a mut [u8], n: usize) -> Decode<&'a mut [u8]> {
    let (head, tail) = core::mem::take(rest).split_at_mut_checked(n).ok_or(())?;
    *rest = tail;
    Ok(head)
}

impl<'a> Output<'a> {
    pub fn finish_band<const D: u32>(
        &mut self,
        h: Header,
        levels: [u8; 3],
        sharpness: u32,
    ) -> Decode<()> {
        for (p, plane) in self.planes.iter_mut().enumerate() {
            if plane.width == 0 {
                continue;
            }
            let remaining = plane.height - plane.start;
            if remaining > plane.rows {
                // Prediction in the next band must see the unfiltered bottom edge.
                let bytes_per_sample = 1 + usize::from(h.high_depth);
                plane
                    .pixels
                    .copy_within(plane.width * plane.rows * bytes_per_sample.., 0);
            }
            let level = levels[p];
            if level == 0 {
                continue;
            }
            let shift = h.subsampling(p);
            let status = crate::deblock::filter_band::<D>(
                &mut plane.pixels[plane.width * (1 + usize::from(D > 8))..],
                plane.widths,
                &[],
                plane.heights,
                &[],
                &[level; 8],
                plane.width,
                plane.height,
                h.width.div_ceil(1 << shift),
                h.height.div_ceil(1 << shift),
                plane.start,
                remaining.min(plane.rows),
                0,
                u32::from(p == 0),
                sharpness,
                0,
            );
            if status != 0 {
                return Err(());
            }
        }
        Ok(())
    }
    pub fn band(
        h: Header,
        y: usize,
        arena: &'a mut [u8],
        scratch: &'a mut TransformScratch,
        dir: &mut [u32; DIRECTORY_WORDS],
    ) -> Decode<Self> {
        if !h.valid() || y >= h.rows() * 4 || y % h.sb != 0 {
            return Err(());
        }
        let base = arena.as_ptr() as usize;
        let mut rest = arena;
        let bytes_per_sample = 1 + usize::from(h.high_depth);
        if h.high_depth && base % 2 != 0 {
            take(&mut rest, 1)?;
        }
        let mut plane = |p: usize| -> Decode<Plane<'a>> {
            let shift = h.subsampling(p);
            let width = if p != 0 && h.mono {
                0
            } else {
                h.columns() * 4 >> shift
            };
            let height = h.rows() * 4 >> shift;
            let start = y >> shift;
            let rows = h.sb >> shift;
            let pixels = take(&mut rest, width * (1 + rows) * bytes_per_sample)?;
            let n = width * rows / 16;
            let widths = take(&mut rest, n)?;
            let heights = take(&mut rest, n)?;
            widths.fill(0);
            heights.fill(0);
            dir[p * 3] = (pixels.as_ptr() as usize - base + width * bytes_per_sample) as u32;
            dir[p * 3 + 1] = (widths.as_ptr() as usize - base) as u32;
            dir[p * 3 + 2] = (heights.as_ptr() as usize - base) as u32;
            Ok(Plane {
                width,
                height,
                start,
                rows,
                pixels,
                widths,
                heights,
            })
        };
        let planes = [plane(0)?, plane(1)?, plane(2)?];
        let skip = take(&mut rest, h.columns() * (h.sb / 4))?;
        let cdef = take(&mut rest, h.width.div_ceil(64) * (h.sb / 64))?;
        skip.fill(0);
        cdef.fill(0);
        dir[9] = (skip.as_ptr() as usize - base) as u32;
        dir[10] = (cdef.as_ptr() as usize - base) as u32;
        dir[11] = (rest.as_ptr() as usize - base) as u32;
        Ok(Self {
            edge: CflEdge {
                origin: [0, 0],
                width: 0,
                height: 0,
                data: [0; EDGE * (EDGE + 1) * 2],
            },
            planes,
            scratch,
            above: [0; 257],
            left: [0; 257],
            skip,
            cdef,
            units: rest,
            unit_count: 0,
            y,
        })
    }
}
impl Output<'_> {
    fn reconstruct<const D: u32>(
        &mut self,
        h: &Header,
        tx: &Transform,
        coeff: &[i32],
        active: usize,
    ) -> Decode<()> {
        let p = tx.plane;
        let plane = self.planes.get(p).ok_or(())?;
        if tx.x >= plane.width
            || tx.y < plane.start
            || tx.y >= plane.height
            || tx.y + tx.height > plane.start + plane.rows
        {
            return Err(());
        }
        let bounds = [plane.width, plane.height];
        let w = tx.width.min(plane.width - tx.x);
        let ht = tx.height.min(plane.height - tx.y);
        let clipped = self.edge.width != 0;
        let origin = self.edge.origin;
        let mut edge = self.edge.plane();
        let mut local = *tx;
        if p == 0 && clipped {
            local.x = tx.x.checked_sub(origin[0]).ok_or(())?;
            local.y = tx.y.checked_sub(origin[1]).ok_or(())?;
            if local.x + tx.width > edge.width || local.y + tx.height > edge.height {
                return Err(());
            }
            if !tx.pred.palette {
                let tile = [
                    (bounds[0] - origin[0]).min(edge.width),
                    (bounds[1] - origin[1]).min(edge.height),
                ];
                predict::intra::<D>(
                    &mut edge,
                    &local,
                    h.edge_filter,
                    tile,
                    &mut self.above,
                    &mut self.left,
                )?;
            }
        } else if !tx.pred.palette {
            predict::intra::<D>(
                &mut self.planes[p],
                tx,
                h.edge_filter,
                bounds,
                &mut self.above,
                &mut self.left,
            )?;
        }
        if p != 0 && tx.pred.mode == 13 && tx.pred.alpha != 0 {
            let (luma, chroma) = self.planes.split_at_mut(1);
            let (source, offset) = if clipped {
                (&edge, origin)
            } else {
                (&luma[0], [0, 0])
            };
            predict::cfl::<D>(source, &mut chroma[p - 1], tx, h.shift, offset)?;
        }
        let plane = &mut self.planes[p];
        if active > 0 {
            inverse::<D>(h, tx, coeff, active, self.scratch)?;
            if p == 0 && clipped {
                edge.add_residual::<D>(&local, &self.scratch.residual, tx.width, tx.height);
            } else {
                plane.add_residual::<D>(tx, &self.scratch.residual, w, ht);
            }
        }
        if p == 0 && clipped {
            for r in 0..ht {
                let src = edge.at(local.x, local.y + r);
                let dst = plane.at(tx.x, tx.y + r);
                for c in 0..w {
                    plane.write::<D>(dst + c, edge.read::<D>(src + c));
                }
            }
        }
        for r in 0..ht / 4 {
            let i = ((tx.y - plane.start) / 4 + r) * (plane.width / 4) + tx.x / 4;
            let range = i..i + w / 4;
            plane.widths[range.clone()].fill(tx.width as u8);
            plane.heights[range.clone()].fill(tx.height as u8);
            if p == 0 {
                self.skip[range].fill(u8::from(tx.skip));
            }
        }
        Ok(())
    }
}
impl Reconstruction for Output<'_> {
    fn begin_cfl_edge(&mut self, h: &Header, x: usize, y: usize, end: [usize; 2]) -> Decode<()> {
        if h.high_depth {
            self.edge.begin::<10>(&self.planes[0], x, y, end)
        } else {
            self.edge.begin::<8>(&self.planes[0], x, y, end)
        }
    }

    fn end_cfl_edge(&mut self) {
        self.edge.width = 0;
    }

    fn transform(
        &mut self,
        h: &Header,
        tx: &Transform,
        coeff: &[i32],
        active: usize,
    ) -> Decode<()> {
        if h.high_depth {
            self.reconstruct::<10>(h, tx, coeff, active)
        } else {
            self.reconstruct::<8>(h, tx, coeff, active)
        }
    }
    fn palette(
        &mut self,
        p: usize,
        x: usize,
        y: usize,
        w: usize,
        h: usize,
        colors: &[u8; 8],
        indices: &[u8],
    ) -> Decode<()> {
        let plane = self.planes.get_mut(p).ok_or(())?;
        if x >= plane.width
            || y < plane.start
            || y >= plane.height
            || y + h > plane.start + plane.rows
        {
            return Err(());
        }
        for row in 0..h.min(plane.height - y) {
            let start = plane.at(x, y + row);
            for col in 0..w.min(plane.width - x) {
                plane.pixels[start + col] = colors[usize::from(indices[w * row + col])];
            }
        }
        Ok(())
    }
    fn cdef(&mut self, x: usize, y: usize, index: u8) -> Decode<()> {
        let i = (y - self.y / 64) * self.planes[0].width.div_ceil(64) + x;
        *self.cdef.get_mut(i).ok_or(())? = index;
        Ok(())
    }
    fn restoration(&mut self, p: usize, index: usize, r: Restoration) -> Decode<()> {
        let at = self.unit_count * UNIT_BYTES;
        let row = self.units.get_mut(at..at + UNIT_BYTES).ok_or(())?;
        row[0] = p as u8;
        row[1] = r.kind as u8;
        row[2] = r.set as u8;
        row[3] = r.weights[0] as u8;
        row[4] = r.weights[1] as u8;
        for i in 0..6 {
            row[5 + i] = r.taps[i] as u8;
        }
        row[12..].copy_from_slice(&(index as u32).to_le_bytes());
        self.unit_count += 1;
        Ok(())
    }
}
#[inline]
pub(crate) fn read_sample<const D: u32>(pixels: &[u8], at: usize) -> i32 {
    if D == 8 {
        i32::from(pixels[at])
    } else {
        i32::from(u16::from_le_bytes([pixels[2 * at], pixels[2 * at + 1]]))
    }
}
#[inline]
pub(crate) fn write_sample<const D: u32>(pixels: &mut [u8], at: usize, value: i32) {
    if D == 8 {
        pixels[at] = value as u8;
    } else {
        pixels[2 * at..2 * at + 2].copy_from_slice(&(value as u16).to_le_bytes());
    }
}
