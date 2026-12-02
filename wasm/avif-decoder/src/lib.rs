#![no_std]

mod cdef;
mod deblock;
mod self_guided;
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
) -> u32 {
    if plane_width == 0
        || plane_width > MAX_WIDTH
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
    let (params, rest) = workspace.split_at_mut(units * RECORD_BYTES);
    let (input, rest) = rest.split_at_mut(stride * (height + 6));
    let output = &mut rest[..width * height];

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
                    output[to..to + count].copy_from_slice(&input[from..from + count]);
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
                wiener::restore(
                    &input[col..],
                    stride,
                    &mut output[col..],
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
                self_guided::restore(
                    &input[col..],
                    stride,
                    &mut output[col..],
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
