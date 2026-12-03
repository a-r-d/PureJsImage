use crate::transform::TransformScratch;
use crate::{
    pixels::{DIRECTORY_WORDS, Output, arena_bytes},
    tile::{Header, Tile},
};
use core::arch::wasm32::{memory_grow, memory_size};

const PAGE: usize = 65536;
const MAX_PAGES: usize = 14 * 1024 * 1024 / PAGE;
const PARAMS: usize = 37;
static mut HEADER: [u32; PARAMS] = [0; PARAMS];
static mut DIRECTORY: [u32; DIRECTORY_WORDS] = [0; DIRECTORY_WORDS];
static mut SESSION: Option<Tile> = None;
// This module has no allocator, imports, threads or reentrant callbacks. Reserve
// whole linear-memory pages following its static storage and reuse them for all
// images. Never accept caller-supplied pointers or lengths into arbitrary memory.
static mut TRANSFORMS: TransformScratch = TransformScratch::new();
static mut START: usize = 0;
#[derive(Clone, Copy)]
struct BandSession {
    header: Header,
    length: usize,
    arena_size: usize,
    y: usize,
    levels: [u8; 3],
    sharpness: u32,
    multi: bool,
}
static mut RESERVED: Option<BandSession> = None;

#[unsafe(no_mangle)]
pub extern "C" fn avif_tile_header() -> *mut u32 {
    (&raw mut HEADER).cast()
}
#[unsafe(no_mangle)]
pub extern "C" fn avif_tile_directory() -> *const u32 {
    (&raw const DIRECTORY).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn avif_tile_prepare(length: usize, streamed: u32) -> usize {
    prepare(length, streamed, false, false, MAX_PAGES)
}

#[unsafe(no_mangle)]
pub extern "C" fn avif_tile_prepare_10(length: usize, streamed: u32) -> usize {
    prepare(length, streamed, true, false, MAX_PAGES)
}

#[unsafe(no_mangle)]
pub extern "C" fn avif_tile_prepare_10_sgr(length: usize, streamed: u32) -> usize {
    prepare(length, streamed, true, true, MAX_PAGES)
}

// Each private color or alpha reader receives a share of the aggregate decoder budget.
// Enforce that bound at allocation, including pages retained by earlier cells.
#[unsafe(no_mangle)]
pub extern "C" fn avif_bounded_tile_prepare(
    length: usize,
    streamed: u32,
    depth: u32,
    pages: usize,
) -> usize {
    if streamed > 2 || !matches!(depth, 8 | 10) || pages == 0 || pages > MAX_PAGES {
        return 0;
    }
    let guided = depth == 10 && unsafe { HEADER }[16..19].iter().any(|&t| t > 1);
    prepare(length, streamed, depth == 10, guided, pages)
}

fn prepare(
    length: usize,
    streamed: u32,
    high_depth: bool,
    guided: bool,
    page_limit: usize,
) -> usize {
    // SAFETY: only this synchronous call owns the single-session state.
    unsafe {
        RESERVED = None;
        crate::stream::reset();
        crate::multi::reset();
    }
    let v = unsafe { HEADER }.map(|n| n as usize);
    if [3, 5, 6, 7, 8, 11, 13, 14, 15, 31, 32]
        .into_iter()
        .any(|i| v[i] > 1)
    {
        return 0;
    }
    // Word 31 carries tolerantDecoding. Both readers use identical arithmetic
    // and tile termination for strict and tolerant still-image input.
    let h = Header {
        width: v[0],
        height: v[1],
        sb: v[2],
        screen: v[32] != 0,
        mono: v[3] != 0,
        high_depth,
        shift: v[4],
        update: v[5] != 0,
        filter_intra: v[6] != 0,
        edge_filter: v[7] != 0,
        cdef: v[8] != 0,
        cdef_bits: v[9],
        base_q: v[10],
        delta_q: v[11] != 0,
        delta_q_resolution: v[12],
        tx_select: v[13] != 0,
        lossless: v[14] != 0,
        reduced_tx: v[15] != 0,
        restore: [v[16], v[17], v[18]],
        units: [v[19], v[20], v[21]],
        q_dc: [v[22] as i32, v[23] as i32, v[24] as i32],
        q_ac: [v[25] as i32, v[26] as i32, v[27] as i32],
        qm: [v[28], v[29], v[30]],
    };
    if v[33..36].iter().any(|&level| level > 63)
        || v[36] > 7
        || !h.valid()
        || length == 0
        || length > 8192 + 4 * h.width * h.sb
    {
        return 0;
    }
    let multi = streamed == 2;
    if guided && (streamed == 0 || h.shift != 0 || !h.restore.iter().any(|&t| t > 1)) {
        return 0;
    }
    if high_depth
        && ((h.mono && h.shift != 0)
            || h.screen
            || (streamed != 0 && h.width > 2048)
            || (!guided && h.restore.iter().any(|&t| t > 1)))
    {
        return 0;
    }
    if streamed > 2 {
        return 0;
    }
    let bytes = arena_bytes(h);
    let pipeline = if streamed != 0 {
        let Some(stream) =
            crate::stream::Pipeline::new(h, [v[34] as u8, v[35] as u8], v[36] as u32)
        else {
            return 0;
        };
        Some(stream)
    } else {
        None
    };
    // SAFETY: START is initialized once to the first byte beyond the loader's
    // linear memory. Subsequent calls reuse or extend that disjoint region.
    unsafe {
        if START == 0 {
            START = memory_size::<0>() * PAGE;
        }
        let columns = length;
        let length = if multi { 0 } else { length };
        let stream_base =
            (START + length + bytes + usize::from(high_depth)) & !usize::from(high_depth);
        let end = stream_base + pipeline.map_or(0, |s| s.bytes);
        let end = if multi {
            let Some(end) = crate::multi::layout(h, columns, end) else {
                return 0;
            };
            end
        } else {
            end
        };
        let pages = end.div_ceil(PAGE);
        // The host counts the same ceiling on later decodes because WASM memory
        // cannot shrink after a wide tile has completed.
        let current = memory_size::<0>();
        if pages > page_limit || current > page_limit {
            crate::multi::reset();
            return 0;
        }
        if pages > current && memory_grow::<0>(pages - current) == usize::MAX {
            crate::multi::reset();
            return 0;
        }
        if let Some(stream) = pipeline {
            crate::stream::install(stream, stream_base);
        }
        DIRECTORY[13] = (&raw mut TRANSFORMS.matrices).cast::<u8>() as u32;
        RESERVED = Some(BandSession {
            header: h,
            length,
            arena_size: bytes,
            y: 0,
            levels: [v[33] as u8, v[34] as u8, v[35] as u8],
            sharpness: v[36] as u32,
            multi,
        });
        START
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn avif_tile_band(y: usize) -> u32 {
    // SAFETY: prepare reserved both slices inside linear memory; HEADER and
    // DIRECTORY lie in the disjoint static segment. Neither the tile nor the
    // filter kernels call the host or retain these slices between calls.
    unsafe {
        let Some(band) = RESERVED else {
            return 1;
        };
        RESERVED = None;
        let BandSession {
            header,
            length,
            arena_size: size,
            ..
        } = band;
        if y != band.y || y >= header.height || y % header.sb != 0 {
            return 1;
        }
        let data = core::slice::from_raw_parts(START as *const u8, length);
        let arena = core::slice::from_raw_parts_mut((START + length) as *mut u8, size);
        let dir = &mut *(&raw mut DIRECTORY);
        let Ok(mut out) = Output::band(header, y, arena, &mut *(&raw mut TRANSFORMS), dir) else {
            return 2;
        };
        if band.multi {
            if crate::multi::band(y, &mut out).is_err() {
                return 3;
            }
        } else {
            let session = (&mut *(&raw mut SESSION)).get_or_insert_with(Tile::new);
            if y == 0 && session.start(header, data).is_err() {
                return 2;
            }
            if session.next_y * 4 != y {
                return 2;
            }
            if session.band(data, &mut out).is_err() {
                return 3;
            }
        }
        if (if header.high_depth {
            out.finish_band::<10>(header, band.levels, band.sharpness)
        } else {
            out.finish_band::<8>(header, band.levels, band.sharpness)
        })
        .is_err()
        {
            return 4;
        }
        dir[12] = out.unit_count as u32;
        if crate::stream::receive(y, &out).is_err() {
            return 5;
        }
        if y + header.sb < header.height {
            RESERVED = Some(BandSession {
                y: y + header.sb,
                ..band
            });
        }
        0
    }
}
