use crate::pixels::{DIRECTORY_WORDS, Output, arena_bytes};
use crate::symbol::Decode;
use crate::tile::{Header, Tile};
use core::mem::{align_of, size_of};

const MAX_COLS: usize = 64;
// The host describes widths and maximum compressed lengths once. Only the
// current tile row's payloads occupy the reserved column slots.
static mut CONFIG: [[u32; 3]; MAX_COLS] = [[0; 3]; MAX_COLS];
static mut INPUTS: [usize; MAX_COLS] = [0; MAX_COLS];
#[derive(Clone, Copy)]
struct Column {
    x: usize,
    width: usize,
    capacity: usize,
    length: usize,
    input: usize,
    arena: usize,
    size: usize,
    state: usize,
}
const EMPTY: Column = Column {
    x: 0,
    width: 0,
    capacity: 0,
    length: 0,
    input: 0,
    arena: 0,
    size: 0,
    state: 0,
};
static mut COLUMNS: [Column; MAX_COLS] = [EMPTY; MAX_COLS];
#[derive(Clone, Copy)]
struct Layout {
    header: Header,
    columns: usize,
    y: usize,
    top: usize,
    bottom: usize,
}
static mut ACTIVE: Option<Layout> = None;

#[unsafe(no_mangle)]
pub extern "C" fn avif_tile_columns() -> *mut u32 {
    (&raw mut CONFIG).cast()
}
#[unsafe(no_mangle)]
pub extern "C" fn avif_tile_inputs() -> *const usize {
    (&raw const INPUTS).cast()
}

pub fn reset() {
    // SAFETY: the module is synchronous and never re-enters the host.
    unsafe {
        ACTIVE = None;
    }
}
pub fn layout(h: Header, count: usize, mut end: usize) -> Option<usize> {
    if count == 0 || count > MAX_COLS || count > h.width.div_ceil(h.sb) {
        return None;
    }
    // SAFETY: all descriptor fields are read as integers and checked before
    // publishing the layout. The allocator in tile_abi grows memory before
    // permitting any band and invalidates this descriptor on allocation failure.
    unsafe {
        let mut x = 0;
        for i in 0..count {
            let [w, cap, _] = CONFIG[i].map(|v| v as usize);
            if w == 0
                || w > h.width - x
                || (i + 1 < count && w % h.sb != 0)
                || cap == 0
                || cap > 8192 + 4 * w * h.sb
            {
                return None;
            }
            end = end.next_multiple_of(align_of::<Tile>());
            let state = end;
            let input = state.checked_add(size_of::<Tile>())?;
            let arena = input.checked_add(cap)?.next_multiple_of(2);
            let size = arena_bytes(Header { width: w, ..h });
            end = arena.checked_add(size)?;
            COLUMNS[i] = Column {
                x,
                width: w,
                capacity: cap,
                length: 0,
                input,
                arena,
                size,
                state,
            };
            INPUTS[i] = input;
            x += w;
        }
        if x != h.width {
            return None;
        }
        ACTIVE = Some(Layout {
            header: h,
            columns: count,
            y: 0,
            top: 0,
            bottom: 0,
        });
        Some(end)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn avif_tile_row(y: usize, height: usize) -> u32 {
    // SAFETY: the immutable slot extents came from layout. Only the active
    // compressed lengths and current row coordinates can change here.
    unsafe {
        let Some(mut s) = ACTIVE else { return 1 };
        ACTIVE = None;
        if y != s.y
            || y != s.bottom
            || y >= s.header.height
            || height == 0
            || height > s.header.height - y
            || (height != s.header.height - y && height % s.header.sb != 0)
        {
            return 1;
        }
        for i in 0..s.columns {
            let n = CONFIG[i][2] as usize;
            if n == 0 || n > COLUMNS[i].capacity {
                return 1;
            }
            COLUMNS[i].length = n;
        }
        s.top = y;
        s.bottom = y + height;
        ACTIVE = Some(s);
    }
    0
}

fn rows(
    dst: &mut [u8],
    stride: usize,
    src: &[u8],
    width: usize,
    x: usize,
    count: usize,
) -> Decode<()> {
    if width == 0 || x + width > stride || src.len() < count * width || dst.len() < count * stride {
        return Err(());
    }
    for r in 0..count {
        dst[r * stride + x..r * stride + x + width]
            .copy_from_slice(&src[r * width..(r + 1) * width]);
    }
    Ok(())
}

pub fn band(y: usize, out: &mut Output<'_>) -> Decode<()> {
    // SAFETY: slot offsets start beyond the frame output and filter window,
    // are naturally aligned and disjoint, and are covered by the module's 14
    // MiB allocation check. The first band constructs a Tile at each state
    // address. Subsequent bands can only advance the same active tile row.
    unsafe {
        let mut s = ACTIVE.ok_or(())?;
        ACTIVE = None;
        if y != s.y || y < s.top || y >= s.bottom {
            return Err(());
        }
        let local_y = y - s.top;
        for i in 0..s.columns {
            let c = COLUMNS[i];
            let h = Header {
                width: c.width,
                height: s.bottom - s.top,
                ..s.header
            };
            let data = core::slice::from_raw_parts(c.input as *const u8, c.length);
            let arena = core::slice::from_raw_parts_mut(c.arena as *mut u8, c.size);
            let ptr = c.state as *mut Tile;
            if local_y == 0 {
                ptr.write(Tile::new());
            }
            let tile = &mut *ptr;
            if local_y == 0 {
                tile.start(h, data)?;
            }
            if tile.next_y * 4 != local_y {
                return Err(());
            }
            let mut dir = [0; DIRECTORY_WORDS];
            let mut part = Output::band(h, local_y, arena, out.scratch, &mut dir)?;
            tile.band_in_frame(
                data,
                &mut part,
                [c.x, s.top, s.header.width, s.header.height],
            )?;
            if h.high_depth {
                part.finish_band::<10>(h, [0; 3], 0)?;
            } else {
                part.finish_band::<8>(h, [0; 3], 0)?;
            }
            for p in 0..if h.mono { 1 } else { 3 } {
                let a = &part.planes[p];
                let b = &mut out.planes[p];
                let n = (a.height - a.start).min(a.rows);
                let x = c.x >> h.subsampling(p);
                let bytes = 1 + usize::from(h.high_depth);
                let w = a.width * bytes;
                let stride = b.width * bytes;
                rows(
                    &mut b.pixels[stride..],
                    stride,
                    &a.pixels[w..],
                    w,
                    x * bytes,
                    n,
                )?;
                rows(b.widths, b.width / 4, a.widths, a.width / 4, x / 4, n / 4)?;
                rows(b.heights, b.width / 4, a.heights, a.width / 4, x / 4, n / 4)?;
            }
            let n = (h.rows() - local_y / 4).min(h.sb / 4);
            rows(
                out.skip,
                s.header.columns(),
                part.skip,
                h.columns(),
                c.x / 4,
                n,
            )?;
            rows(
                out.cdef,
                s.header.width.div_ceil(64),
                part.cdef,
                h.width.div_ceil(64),
                c.x / 64,
                n.div_ceil(16),
            )?;
            let start = 16 * out.unit_count;
            let bytes = 16 * part.unit_count;
            out.units
                .get_mut(start..start + bytes)
                .ok_or(())?
                .copy_from_slice(&part.units[..bytes]);
            out.unit_count += part.unit_count;
        }
        s.y = (y + s.header.sb).min(s.header.height);
        ACTIVE = Some(s);
        Ok(())
    }
}
