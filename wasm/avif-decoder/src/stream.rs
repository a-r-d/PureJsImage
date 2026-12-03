// The filtered tile path keeps one reconstructed superblock row plus 64 rows
// of history. Horizontal deblocking may still change the preceding edge, CDEF
// needs two unfiltered neighbors, and restoration can select pre-CDEF samples
// on either side of its -8 + 64*n stripe boundary. The crop reader consumes
// restored samples separately in a sliding window of at most 72 luma rows.
use crate::pixels::Output;
use crate::symbol::Decode;
use crate::tile::Header;
use crate::{RECORD_BYTES, WORKSPACE};

const HISTORY: usize = 64;
const OUTPUT_ROWS: usize = 72;
const PARAMS: usize = 34;
static mut CONFIG: [u32; PARAMS] = [0; PARAMS];
static mut DIRECTORY: [u32; 3] = [0; 3];
static mut ACTIVE: Option<Pipeline> = None;

#[derive(Clone, Copy, Default)]
struct Span {
    offset: usize,
    len: usize,
}
impl Span {
    fn reserve(next: &mut usize, len: usize) -> Self {
        let offset = *next;
        *next += len;
        Self { offset, len }
    }
    fn read<'a>(self, arena: &'a [u8]) -> &'a [u8] {
        &arena[self.offset..self.offset + self.len]
    }
    fn write<'a>(self, arena: &'a mut [u8]) -> &'a mut [u8] {
        &mut arena[self.offset..self.offset + self.len]
    }
}

#[derive(Clone, Copy, Default)]
struct Plane {
    stride: usize,
    shift: usize,
    height: usize,
    visible: usize,
    unit: usize,
    columns: usize,
    unit_rows: usize,
    raw: Span,
    filtered: Span,
    output: Span,
    widths: Span,
    heights: Span,
    records: Span,
}

#[derive(Clone, Copy)]
pub(crate) struct Pipeline {
    h: Header,
    planes: [Plane; 3],
    skip: Span,
    indices: Span,
    strengths: [[u8; 4]; 8],
    levels: [u8; 3],
    sharp: u32,
    damping: u32,
    use_cdef: bool,
    pub(crate) bytes: usize,
    base: usize,
    origin: usize,
    decoded: usize,
    horizontal: usize,
    filtered: usize,
    output_columns: Option<(usize, usize)>,
    first_output: usize,
    end_output: usize,
}

#[unsafe(no_mangle)]
pub extern "C" fn avif_stream_config() -> *mut u32 {
    (&raw mut CONFIG).cast()
}
#[unsafe(no_mangle)]
pub extern "C" fn avif_stream_planes() -> *const u32 {
    (&raw const DIRECTORY).cast()
}

impl Pipeline {
    pub(crate) fn new(h: Header, chroma: [u8; 2], sharp: u32) -> Option<Self> {
        // SAFETY: the caller supplies numeric settings before this synchronous
        // call. Copy and validate them before calculating any arena offsets.
        let cfg = unsafe { CONFIG };
        if cfg[0] > 63 || !(3..=6).contains(&cfg[1]) {
            return None;
        }
        let mut strengths = [[0u8; 4]; 8];
        for (dst, src) in strengths.iter_mut().zip(cfg[2..].chunks_exact(4)) {
            for (i, &v) in src.iter().enumerate() {
                if v > if i % 2 == 0 { 15 } else { 4 } {
                    return None;
                }
                dst[i] = v as u8;
            }
        }
        let use_cdef = strengths.iter().flatten().any(|&v| v != 0);
        let sample_bytes = 1 + usize::from(h.high_depth);
        let mut bytes = 0;
        let mut planes = [Plane::default(); 3];
        let rows = h.sb + HISTORY;
        for (p, plane) in planes
            .iter_mut()
            .enumerate()
            .take(if h.mono { 1 } else { 3 })
        {
            let shift = h.subsampling(p);
            let stride = h.columns() * 4 >> shift;
            let height = h.rows() * 4 >> shift;
            let visible = h.width.div_ceil(1 << shift);
            let unit = if h.restore[p] == 0 { 256 } else { h.units[p] };
            let columns = ((visible + unit / 2) / unit).max(1);
            let unit_rows = ((h.height.div_ceil(1 << shift) + unit / 2) / unit).max(1);
            let samples = stride * (rows >> shift);
            let metadata = samples / 16;
            *plane = Plane {
                stride,
                shift,
                height,
                visible,
                unit,
                columns,
                unit_rows,
                raw: Span::reserve(&mut bytes, samples * sample_bytes),
                filtered: Span::reserve(
                    &mut bytes,
                    if use_cdef { samples * sample_bytes } else { 0 },
                ),
                output: Span::reserve(&mut bytes, stride * (OUTPUT_ROWS >> shift) * sample_bytes),
                widths: Span::reserve(&mut bytes, metadata),
                heights: Span::reserve(&mut bytes, metadata),
                records: Span::reserve(
                    &mut bytes,
                    if h.restore[p] == 0 {
                        0
                    } else {
                        ((rows >> shift).div_ceil(unit) + 2).min(unit_rows) * columns * RECORD_BYTES
                    },
                ),
            };
        }
        let skip = Span::reserve(
            &mut bytes,
            if use_cdef {
                h.columns() * (rows / 4)
            } else {
                0
            },
        );
        let indices = Span::reserve(
            &mut bytes,
            if use_cdef {
                h.width.div_ceil(64) * (rows / 64)
            } else {
                0
            },
        );
        Some(Self {
            h,
            planes,
            skip,
            indices,
            strengths,
            levels: [cfg[0] as u8, chroma[0], chroma[1]],
            sharp,
            damping: cfg[1],
            use_cdef,
            bytes,
            base: 0,
            origin: 0,
            decoded: 0,
            horizontal: 0,
            filtered: 0,
            output_columns: None,
            first_output: 0,
            end_output: 0,
        })
    }
    fn padded(self) -> usize {
        self.h.rows() * 4
    }
    fn ready(self) -> usize {
        if self.filtered == self.padded() {
            self.filtered
        } else {
            self.horizontal
                .saturating_sub(32)
                .min(self.filtered.saturating_sub(8))
        }
    }
}
pub(crate) fn reset() {
    // SAFETY: there are no imports or reentrant calls. A new tile invalidates the old session.
    unsafe {
        ACTIVE = None;
    }
}
pub(crate) fn install(mut stream: Pipeline, base: usize) {
    stream.base = base;
    // SAFETY: tile_prepare reserved this disjoint memory after the reconstruction
    // arena. None of the fixed scratch spaces overlap either region.
    unsafe {
        core::ptr::write_bytes(base as *mut u8, 0, stream.bytes);
        DIRECTORY = stream.planes.map(|p| (base + p.output.offset) as u32);
        ACTIVE = Some(stream);
    }
}
fn access<T>(f: impl FnOnce(&mut Pipeline, &mut [u8]) -> Decode<T>) -> Decode<T> {
    // SAFETY: each call has exclusive synchronous access to the validated
    // session. Pointers never originate from host-supplied offsets.
    unsafe {
        let s = (&mut *(&raw mut ACTIVE)).as_mut().ok_or(())?;
        let arena = core::slice::from_raw_parts_mut(s.base as *mut u8, s.bytes);
        f(s, arena)
    }
}
fn slide(storage: &mut [u8], dropped: usize, retained: usize) {
    if dropped != 0 {
        storage.copy_within(dropped..dropped + retained, 0)
    }
}
pub(crate) fn receive(y: usize, out: &Output<'_>) -> Decode<()> {
    if unsafe { (&*(&raw const ACTIVE)).is_none() } {
        return Ok(());
    }
    access(|s, arena| {
        if y != s.decoded || s.horizontal != y || (s.use_cdef && y != 0 && s.filtered + 16 < y) {
            return Err(());
        }
        let bytes = 1 + usize::from(s.h.high_depth);
        let origin = y.saturating_sub(HISTORY);
        let dropped = origin - s.origin;
        let retain = y - origin;
        let end = (y + s.h.sb).min(s.padded());
        for (i, p) in s.planes.iter().copied().enumerate() {
            if p.stride == 0 {
                continue;
            }
            let a = &out.planes[i];
            let keep = (retain >> p.shift) * p.stride;
            let cut = (dropped >> p.shift) * p.stride;
            let n = ((end - y) >> p.shift) * p.stride;
            let raw = p.raw.write(arena);
            slide(raw, cut * bytes, keep * bytes);
            raw[keep * bytes..(keep + n) * bytes]
                .copy_from_slice(&a.pixels[p.stride * bytes..(p.stride + n) * bytes]);
            if s.use_cdef {
                slide(p.filtered.write(arena), cut * bytes, keep * bytes)
            }
            for (span, source) in [(p.widths, &*a.widths), (p.heights, &*a.heights)] {
                let map = span.write(arena);
                slide(map, cut / 16, keep / 16);
                map[keep / 16..(keep + n) / 16].copy_from_slice(&source[..n / 16]);
            }
        }
        if s.use_cdef {
            let cols = s.h.columns();
            let skip = s.skip.write(arena);
            slide(skip, dropped / 4 * cols, retain / 4 * cols);
            skip[retain / 4 * cols..(end - origin) / 4 * cols]
                .copy_from_slice(&out.skip[..(end - y) / 4 * cols]);
            let cols = s.h.width.div_ceil(64);
            let indices = s.indices.write(arena);
            slide(indices, dropped / 64 * cols, retain / 64 * cols);
            let n = (end - y).div_ceil(64) * cols;
            indices[retain / 64 * cols..retain / 64 * cols + n].copy_from_slice(&out.cdef[..n]);
        }
        for record in out.units[..out.unit_count * 16].chunks_exact(16) {
            let p = *s.planes.get(record[0] as usize).ok_or(())?;
            let index = u32::from_le_bytes(record[12..16].try_into().map_err(|_| ())?) as usize;
            if index >= p.unit_rows * p.columns || p.records.len == 0 {
                return Err(());
            }
            let entries = p.records.write(arena);
            let at = index % (entries.len() / 8) * 8;
            entries[at] = record[1];
            match record[1] {
                0 => {}
                1 => entries[at + 1..at + 7].copy_from_slice(&record[5..11]),
                2 => entries[at + 1..at + 4].copy_from_slice(&record[2..5]),
                _ => return Err(()),
            }
        }
        s.origin = origin;
        s.decoded = end;
        Ok(())
    })
}
fn high_depth() -> bool {
    // All exported calls are synchronous and cannot reenter the module.
    unsafe {
        (&*(&raw const ACTIVE))
            .as_ref()
            .is_some_and(|s| s.h.high_depth)
    }
}
pub(crate) fn deblock(first: usize) -> u32 {
    if high_depth() {
        deblock_band::<10>(first)
    } else {
        deblock_band::<8>(first)
    }
}
fn deblock_band<const D: u32>(first: usize) -> u32 {
    let bytes = 1 + usize::from(D > 8);
    let result = access(|s, arena| {
        if first != s.horizontal || first >= s.decoded {
            return Err(());
        }
        for (i, p) in s.planes.iter().copied().enumerate() {
            if p.stride == 0 || s.levels[i] == 0 {
                continue;
            }
            let y = first >> p.shift;
            let rows = (s.decoded - first) >> p.shift;
            let top = y.min(7);
            let local = (first - s.origin) >> p.shift;
            let cols = p.stride / 4;
            let map_at = local / 4 * cols;
            // Pixel storage precedes its two disjoint read-only maps.
            let (samples, maps) = arena.split_at_mut(p.widths.offset);
            let heights = &maps[p.heights.offset - p.widths.offset..][..p.heights.len];
            let widths = &maps[..p.widths.len];
            let previous = if y == 0 {
                &[]
            } else {
                &heights[map_at - cols..map_at]
            };
            let end = map_at + rows / 4 * cols;
            let rc = crate::deblock::filter_band::<D>(
                &mut p.raw.write(samples)[(local - top) * p.stride * bytes..],
                &heights[map_at..end],
                previous,
                &widths[map_at..end],
                &[],
                &[s.levels[i]; 8],
                p.stride,
                p.height,
                p.visible,
                s.h.height.div_ceil(1 << p.shift),
                y,
                rows,
                1,
                u32::from(i == 0),
                s.sharp,
                top,
            );
            if rc != 0 {
                return Err(());
            }
        }
        s.horizontal = s.decoded;
        if !s.use_cdef {
            s.filtered = s.horizontal
        }
        Ok(())
    });
    u32::from(result.is_err())
}

pub(crate) fn cdef() -> u32 {
    if high_depth() {
        cdef_band::<10>()
    } else {
        cdef_band::<8>()
    }
}
fn cdef_band<const D: u32>() -> u32 {
    let bytes = 1 + usize::from(D > 8);
    let result = access(|s, arena| {
        if !s.use_cdef || s.horizontal != s.decoded {
            return Err(());
        }
        let end = if s.horizontal == s.padded() {
            s.horizontal
        } else {
            s.horizontal.saturating_sub(16)
        };
        let stride = s.planes[0].stride;
        let cols = stride / 4;
        for y in (s.filtered..end).step_by(8) {
            let local = y - s.origin;
            let skip = s.skip.read(arena);
            let indices = s.indices.read(arena);
            // SAFETY: the packed kernel scratch is disjoint from the stream arena.
            let work = unsafe { &mut *(&raw mut WORKSPACE) };
            for x in (0..stride).step_by(8) {
                let id = indices[local / 64 * s.h.width.div_ceil(64) + x / 64];
                let mi = local / 4 * cols + x / 4;
                let values = if id == 0
                    || (skip[mi..mi + 2] == [1, 1] && skip[mi + cols..mi + cols + 2] == [1, 1])
                {
                    [0; 4]
                } else {
                    *s.strengths.get(usize::from(id) - 1).ok_or(())?
                };
                work[x / 2..x / 2 + 4].copy_from_slice(&values);
            }
            let mut pos = stride / 2;
            for p in s.planes {
                if p.stride == 0 {
                    continue;
                }
                let n = 8 >> p.shift;
                let r = local >> p.shift;
                let before = (y >> p.shift).min(2);
                let after = (p.height - (y >> p.shift) - n).min(2);
                let a = (r - before) * p.stride * bytes;
                let b = pos + (2 - before) * p.stride * bytes;
                let len = (before + n + after) * p.stride * bytes;
                work[b..b + len].copy_from_slice(&p.raw.read(arena)[a..a + len]);
                pos += (n + 4) * p.stride * bytes;
            }
            if crate::cdef::packed::<D>(
                stride,
                s.h.shift,
                s.h.shift,
                u32::from(s.h.mono),
                s.damping,
                u32::from(y != 0),
                u32::from(y + 8 < s.padded()),
            ) != 0
            {
                return Err(());
            }
            let work = unsafe { &*(&raw const WORKSPACE) };
            for p in s.planes {
                if p.stride == 0 {
                    continue;
                }
                let n = (8 >> p.shift) * p.stride * bytes;
                let at = (local >> p.shift) * p.stride * bytes;
                p.filtered.write(arena)[at..at + n].copy_from_slice(&work[pos..pos + n]);
                pos += n;
            }
        }
        s.filtered = end;
        Ok(())
    });
    u32::from(result.is_err())
}
#[unsafe(no_mangle)]
pub extern "C" fn avif_stream_output(first: usize) -> u32 {
    let result = access(|s, arena| {
        if first % 8 != 0 || first < s.first_output || first >= s.padded() {
            return Err(());
        }
        let retained = s.end_output.saturating_sub(first);
        if retained != 0 {
            for p in s.planes {
                let count = (retained >> p.shift) * p.stride;
                let off = ((first - s.first_output) >> p.shift) * p.stride;
                let bytes = 1 + usize::from(s.h.high_depth);
                slide(p.output.write(arena), off * bytes, count * bytes);
            }
        }
        s.first_output = first;
        s.end_output = first + retained;
        Ok(())
    });
    u32::from(result.is_err())
}
pub(crate) fn restore(left: usize, width: usize, y: usize, rows: usize) -> u32 {
    if high_depth() {
        restore_band::<10>(left, width, y, rows)
    } else {
        restore_band::<8>(left, width, y, rows)
    }
}
fn restore_band<const D: u32>(left: usize, width: usize, y: usize, rows: usize) -> u32 {
    let bytes = 1 + usize::from(D > 8);
    let result = access(|s, arena| {
        if width == 0
            || left >= s.h.width
            || width > s.h.width - left
            || y != s.end_output
            || y < s.origin
            || rows == 0
            || rows % 8 != 0
            || rows > 32 - (y + 8) % 32
            || y > s.ready()
            || rows > s.ready() - y
            || y + rows - s.first_output > OUTPUT_ROWS
        {
            return Err(());
        }
        // Every retained row must cover the same interval, including chroma neighbors.
        let columns = (left, left + width);
        if s.output_columns.is_some_and(|previous| previous != columns) {
            return Err(());
        }
        s.output_columns = Some(columns);
        for p in s.planes {
            if p.stride == 0 {
                continue;
            }
            let start = y >> p.shift;
            let height = s.h.height.div_ceil(1 << p.shift);
            let n = (rows >> p.shift).min(height.saturating_sub(start));
            if n == 0 {
                continue;
            }
            let first = left >> p.shift;
            let last = (left + width).div_ceil(1 << p.shift);
            let w = last - first;
            let row_origin = s.origin >> p.shift;
            let output_at = ((y - s.first_output) >> p.shift) * p.stride + first;
            let src = if s.use_cdef { p.filtered } else { p.raw };
            let unit_row = (((y + 8) >> p.shift) / p.unit).min(p.unit_rows - 1);
            let input = p.columns * RECORD_BYTES;
            let work = unsafe { &mut *(&raw mut WORKSPACE) };
            let mut active = false;
            if p.records.len != 0 {
                let records = p.records.read(arena);
                let at = (unit_row * p.columns * 8) % records.len();
                work[..input].copy_from_slice(&records[at..at + input]);
                for x in
                    (first / p.unit).min(p.columns - 1)..=((last - 1) / p.unit).min(p.columns - 1)
                {
                    active |= work[x * 8] != 0;
                }
            }
            if !active {
                for r in 0..n {
                    let a = src.offset + ((start + r - row_origin) * p.stride + first) * bytes;
                    arena.copy_within(
                        a..a + w * bytes,
                        p.output.offset + (output_at + r * p.stride) * bytes,
                    );
                }
                continue;
            }
            let left_pad = 3usize.saturating_sub(first);
            let from = first.saturating_sub(3);
            let until = (last + 3).min(p.visible);
            let row_width = w + 6;
            let stripe = (((y + 8) / 64 * 64) as i32 - 8) >> p.shift;
            let stripe_end = stripe + (64 >> p.shift) - 1;
            for r in 0..n + 6 {
                let sy = (start as i32 + r as i32 - 3).clamp(0, height as i32 - 1);
                let (plane, ry) = if sy < stripe || sy > stripe_end {
                    (p.raw, sy.clamp(stripe - 2, stripe_end + 2) as usize)
                } else {
                    (src, sy as usize)
                };
                if ry < row_origin || ry >= s.decoded >> p.shift {
                    return Err(());
                }
                let low = (ry - row_origin) * p.stride * bytes;
                let source = &plane.read(arena)[low..low + p.stride * bytes];
                let dest = &mut work[input + r * row_width * bytes..][..row_width * bytes];
                if D == 8 {
                    dest[..left_pad].fill(source[0]);
                    dest[left_pad + until - from..].fill(source[p.visible - 1]);
                } else {
                    for sample in dest[..left_pad * bytes].chunks_exact_mut(bytes) {
                        sample.copy_from_slice(&source[..bytes]);
                    }
                    for sample in dest[(left_pad + until - from) * bytes..].chunks_exact_mut(bytes)
                    {
                        sample.copy_from_slice(&source[(p.visible - 1) * bytes..p.visible * bytes]);
                    }
                }
                dest[left_pad * bytes..(left_pad + until - from) * bytes]
                    .copy_from_slice(&source[from * bytes..until * bytes]);
            }
            if crate::restore_packed::<D>(p.visible, first, w, n, p.unit) != 0 {
                return Err(());
            }
            let result_at = input + (n + 6) * row_width * bytes;
            let work = unsafe { &*(&raw const WORKSPACE) };
            let output = p.output.write(arena);
            for r in 0..n {
                let at = (output_at + r * p.stride) * bytes;
                output[at..at + w * bytes].copy_from_slice(
                    &work[result_at + r * w * bytes..result_at + (r + 1) * w * bytes],
                );
            }
        }
        s.end_output += rows;
        Ok(())
    });
    u32::from(result.is_err())
}

#[unsafe(no_mangle)]
pub extern "C" fn avif_stream_rgba(
    x: usize,
    y: usize,
    width: usize,
    rows: usize,
    id: u32,
    full: u32,
) -> u32 {
    let result = access(|s, arena| {
        if s.h.high_depth
            || s.h.mono
            || s.h.shift != 1
            || full > 1
            || width == 0
            || rows == 0
            || rows > 32
            || x >= s.h.width
            || width > s.h.width - x
            || y >= s.h.height
            || rows > s.h.height - y
            || y < s.first_output
            || y + rows > s.end_output
            || width * rows * 4 > crate::CAPACITY
        {
            return Err(());
        }
        let (left, right) = s.output_columns.ok_or(())?;
        let last = x + width - 1;
        if x < left
            || last >= right
            || x.saturating_sub(1) / 2 < left / 2
            || last.div_ceil(2).min(s.h.width.div_ceil(2) - 1) >= right.div_ceil(2)
        {
            return Err(());
        }
        let matrix = crate::color::Matrix::new(id, full != 0).ok_or(())?;
        let [luma, u, v] = s.planes;
        let y_plane = luma.output.read(arena);
        let u_plane = u.output.read(arena);
        let v_plane = v.output.read(arena);
        // The fixed workspace is large enough for the validated RGBA band.
        let output = unsafe { &mut *(&raw mut WORKSPACE) };
        for (r, target) in output[..width * rows * 4]
            .chunks_exact_mut(width * 4)
            .enumerate()
        {
            let sy = y + r;
            let top = sy.saturating_sub(1) / 2;
            let bottom = sy.div_ceil(2).min(s.h.height.div_ceil(2) - 1);
            if top < s.first_output / 2 || bottom >= s.end_output / 2 {
                return Err(());
            }
            let a = (top - s.first_output / 2) * u.stride;
            let b = (bottom - s.first_output / 2) * u.stride;
            let yi = (sy - s.first_output) * luma.stride + x;
            crate::color::row420(
                &y_plane[yi..yi + width],
                &u_plane[a..a + u.visible],
                &u_plane[b..b + u.visible],
                &v_plane[a..a + v.visible],
                &v_plane[b..b + v.visible],
                x,
                sy,
                matrix,
                target,
            );
        }
        Ok(())
    });
    u32::from(result.is_err())
}
