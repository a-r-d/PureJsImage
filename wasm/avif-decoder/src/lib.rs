#![no_std]

mod cdef;
mod coeff;
mod color;
mod deblock;
mod mode_cdf;
mod multi;
mod palette;
mod pixels;
mod predict;
mod self_guided;
mod stream;
mod symbol;
mod tile;
mod tile_abi;
mod transform;
mod wiener;

const MAX_WIDTH: usize = 4096;
const MAX_ROWS: usize = 32;
const TILE: usize = 128;
const RECORD_BYTES: usize = 8;
const CAPACITY: usize =
    MAX_WIDTH / 32 * RECORD_BYTES + (MAX_WIDTH + 6) * (MAX_ROWS + 6) + MAX_WIDTH * MAX_ROWS;

// All filters share this fixed arena. Calls are synchronous, and only a complete
// successful band is published to the reconstruction planes.
static mut WORKSPACE: [u8; CAPACITY] = [0; CAPACITY];

#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

#[unsafe(no_mangle)]
pub extern "C" fn avif_restoration_abi() -> u32 {
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn avif_band_workspace() -> *mut u8 {
    (&raw mut WORKSPACE).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn avif_restore_band(
    plane_width: usize,
    x: usize,
    width: usize,
    height: usize,
    unit_size: usize,
    streamed: u32,
) -> u32 {
    if streamed == 1 {
        return stream::restore(x, width, unit_size, height);
    }
    if streamed != 0 {
        return 1;
    }
    restore_packed::<8>(plane_width, x, width, height, unit_size)
}

fn restore_packed<const D: u32>(
    plane_width: usize,
    x: usize,
    width: usize,
    height: usize,
    unit_size: usize,
) -> u32 {
    if plane_width == 0
        || plane_width > MAX_WIDTH / (1 + usize::from(D > 8))
        || width == 0
        || x >= plane_width
        || width > plane_width - x
        || height == 0
        || height > MAX_ROWS
        || !matches!(unit_size, 32 | 64 | 128 | 256)
    {
        return 1;
    }
    let units = ((plane_width + unit_size / 2) / unit_size).max(1);
    let stride = width + 6;
    // SAFETY: this scalar module has no imports, threads or callbacks. The host
    // cannot re-enter it while these disjoint slices of its fixed workspace are live.
    let workspace = unsafe { &mut *(&raw mut WORKSPACE) };
    let bytes = 1 + usize::from(D > 8);
    let (params, rest) = workspace.split_at_mut(units * RECORD_BYTES);
    let (input, rest) = rest.split_at_mut(stride * (height + 6) * bytes);
    let output = &mut rest[..width * height * bytes];

    let mut col = 0;
    while col < width {
        let unit = ((x + col) / unit_size).min(units - 1);
        let end = if unit + 1 == units {
            plane_width
        } else {
            (unit + 1) * unit_size
        };
        let count = TILE.min(end - (x + col)).min(width - col);
        let record = &params[unit * RECORD_BYTES..][..RECORD_BYTES];
        match record[0] {
            0 => {
                for row in 0..height {
                    let from = (row + 3) * stride + col + 3;
                    let to = row * width + col;
                    output[to * bytes..(to + count) * bytes]
                        .copy_from_slice(&input[from * bytes..(from + count) * bytes]);
                }
            }
            1 => {
                for pass in [&record[1..4], &record[4..7]] {
                    if !(-5..=10).contains(&(pass[0] as i8))
                        || !(-23..=8).contains(&(pass[1] as i8))
                        || !(-17..=46).contains(&(pass[2] as i8))
                    {
                        return 2;
                    }
                }
                wiener::restore::<D>(
                    &input[col * bytes..],
                    stride,
                    &mut output[col * bytes..],
                    width,
                    count,
                    height,
                    record,
                );
            }
            2 => {
                let set = usize::from(record[1]);
                let w0 = record[2] as i8;
                let w1 = record[3] as i8;
                if set >= 16
                    || !(-96..=31).contains(&w0)
                    || !(-32..=95).contains(&w1)
                    || ((10..14).contains(&set) && w0 != 0)
                    || (set >= 14 && w1 != 95)
                {
                    return 2;
                }
                self_guided::restore::<D>(
                    &input[col * bytes..],
                    stride,
                    &mut output[col * bytes..],
                    width,
                    count,
                    height,
                    set,
                    i32::from(w0),
                    i32::from(w1),
                );
            }
            _ => return 2,
        }
        col += count;
    }
    0
}

// The host packs complete RGBA pixels followed by one monochrome
// sample per pixel. Both slices belong to the fixed filter workspace.
#[unsafe(no_mangle)]
pub extern "C" fn avif_merge_alpha(count: usize, full_range: u32, premultiplied: u32) -> u32 {
    merge_alpha::<8>(count, full_range, premultiplied)
}
#[unsafe(no_mangle)]
pub extern "C" fn avif_merge_alpha_10(count: usize, full_range: u32, premultiplied: u32) -> u32 {
    merge_alpha::<10>(count, full_range, premultiplied)
}

fn merge_alpha<const D: u32>(count: usize, full_range: u32, premultiplied: u32) -> u32 {
    let bytes = 1 + usize::from(D > 8);
    if count == 0 || count > CAPACITY / (4 + bytes) || full_range > 1 || premultiplied > 1 {
        return 1;
    }
    // SAFETY: the synchronous kernel has no imports or callbacks. The count
    // check keeps both disjoint slices inside WORKSPACE.
    let workspace = unsafe { &mut *(&raw mut WORKSPACE) };
    let (rgba, samples) = workspace.split_at_mut(4 * count);
    let max = (1 << D) - 1;
    let min = 16 << (D - 8);
    let range = 219 << (D - 8);
    for (i, pixel) in rgba.chunks_exact_mut(4).enumerate() {
        let sample = pixels::read_sample::<D>(samples, i) as u32;
        if D > 8 && sample > max {
            return 1;
        }
        let alpha = if full_range != 0 {
            ((sample * 255 + max / 2) / max) as u8
        } else {
            ((sample.saturating_sub(min) * 255 + range / 2) / range).min(255) as u8
        };
        pixel[3] = alpha;
        if premultiplied != 0 && alpha != 255 {
            if alpha == 0 {
                pixel[..3].fill(0);
            } else {
                let a = u32::from(alpha);
                for v in &mut pixel[..3] {
                    *v = ((u32::from(*v) * 255 + a / 2) / a).min(255) as u8;
                }
            }
        }
    }
    0
}

// Box average the packed monochrome rectangle in place before merging scaled
// color pixels. Right and bottom edge samples repeat to complete partial boxes.
#[unsafe(no_mangle)]
pub extern "C" fn avif_average_alpha(
    width: usize,
    height: usize,
    scale: usize,
    source_width: usize,
    source_height: usize,
) -> u32 {
    average_alpha::<8>(width, height, scale, source_width, source_height)
}
#[unsafe(no_mangle)]
pub extern "C" fn avif_average_alpha_10(
    width: usize,
    height: usize,
    scale: usize,
    source_width: usize,
    source_height: usize,
) -> u32 {
    average_alpha::<10>(width, height, scale, source_width, source_height)
}
fn average_alpha<const D: u32>(
    width: usize,
    height: usize,
    scale: usize,
    source_width: usize,
    source_height: usize,
) -> u32 {
    if width == 0
        || width > MAX_WIDTH
        || height == 0
        || height > MAX_ROWS
        || !matches!(scale, 2 | 4 | 8)
        || source_width > MAX_WIDTH
        || source_width.div_ceil(scale) != width
        || source_height.div_ceil(scale) != height
    {
        return 1;
    }
    let offset = 4 * width * height;
    let count = source_width * source_height * (1 + usize::from(D > 8));
    if offset + count > CAPACITY {
        return 1;
    }
    // SAFETY: the checked geometry fits the fixed synchronous workspace. Each
    // output element precedes the first input element needed by the next box.
    let data = unsafe { &mut (&mut *(&raw mut WORKSPACE))[offset..offset + count] };
    for y in 0..height {
        for x in 0..width {
            let mut total = 0u32;
            for dy in 0..scale {
                let row = (y * scale + dy).min(source_height - 1) * source_width;
                for dx in 0..scale {
                    let sample = pixels::read_sample::<D>(
                        data,
                        row + (x * scale + dx).min(source_width - 1),
                    ) as u32;
                    if D > 8 && sample >= 1 << D {
                        return 1;
                    }
                    total += sample;
                }
            }
            let area = (scale * scale) as u32;
            pixels::write_sample::<D>(data, y * width + x, ((total + area / 2) / area) as i32);
        }
    }
    0
}
