//! Progressive entropy scans. The host owns the compact coefficient planes and
//! stages one MCU row at a time. Only the entropy register, restart counters,
//! predictors and end-of-band run survive a call.
use super::*;

#[derive(Clone, Copy, Default)]
pub(super) struct Scan {
    start: usize,
    end: usize,
    high: u8,
    low: u8,
    count: usize,
    eob: u32,
    stride: usize,
    minimum_mask: bool,
    band: u64,
    across: [usize; COMPONENTS],
    down: [usize; COMPONENTS],
}

impl Scan {
    pub(super) const fn empty() -> Self {
        Self {
            start: 0,
            end: 0,
            high: 0,
            low: 0,
            count: 0,
            eob: 0,
            stride: 0,
            minimum_mask: false,
            band: 0,
            across: [0; COMPONENTS],
            down: [0; COMPONENTS],
        }
    }
}

// The host has installed the selected Huffman tables in scan-selector order.
#[unsafe(no_mangle)]
pub extern "C" fn jpeg_progressive_scan(
    start: u32,
    end: u32,
    high: u32,
    low: u32,
    count: usize,
    interval: u32,
    tolerant: u32,
    stride: usize,
    minimum_mask: u32,
) -> u32 {
    let s = scratch();
    s.state.initialized = false;
    s.scan.count = 0;
    if count == 0
        || count > COMPONENTS
        || end > 63
        || start > end
        || (start == 0 && end != 0)
        || (start != 0 && count != 1)
        || low > 13
        || high > 13
        || (high != 0 && high != low + 1)
        || interval > 65535
        || tolerant > 1
        || !matches!(stride, 1 | 2 | 4 | 8)
        || minimum_mask > 1
        || (minimum_mask != 0 && (start == 0 || stride == BLOCK))
        || (stride < BLOCK && start != 0 && high == 0 && low >= 6 && minimum_mask == 0)
    {
        return ERROR_CONFIGURATION;
    }
    let mut scan = Scan {
        start: start as usize,
        end: end as usize,
        high: high as u8,
        low: low as u8,
        stride,
        minimum_mask: minimum_mask != 0,
        band: (u64::MAX << start) & (u64::MAX >> (63 - end)),
        count,
        ..Default::default()
    };
    let mut blocks = 0;
    for c in 0..count {
        let h = usize::from(s.horizontal_sampling[c]);
        let v = usize::from(s.vertical_sampling[c]);
        if !(1..=4).contains(&h) || !(1..=4).contains(&v) {
            return ERROR_CONFIGURATION;
        }
        scan.across[c] = if count == 1 { 1 } else { h };
        scan.down[c] = if count == 1 { 1 } else { v };
        blocks += scan.across[c] * scan.down[c];
        if start != 0 || high == 0 {
            if let Err(status) = prepare_table(s, c, start != 0) {
                return status;
            }
        }
    }
    if blocks > 10 {
        return ERROR_CONFIGURATION;
    }
    #[cfg(all(target_arch = "wasm32", feature = "simd"))]
    if scan.stride == BLOCK && scan.high != 0 && scan.end - scan.start >= 16 {
        prepare_spectral_mask(&mut s.spectral_mask, scan);
    }
    s.scan = scan;
    s.state.bit_count = 0;
    s.state.bits = 0;
    s.state.predictors = [0; COMPONENTS];
    s.state.decoded_mcus = 0;
    s.state.restart_index = 0;
    s.state.restart_interval = interval as usize;
    s.state.next_restart_mcu = interval as usize;
    s.state.tolerant_decoding = tolerant != 0;
    // Two stuffed bytes per entropy byte. A single AC block has at most
    // 64 Huffman symbols and 64 amplitude or correction fields.
    s.state.maximum_mcu_bytes = if start == 0 { blocks * 8 + 4 } else { 514 };
    STATUS_OK
}

#[inline]
fn narrow(value: i32) -> Result<i16, u32> {
    i16::try_from(value).map_err(|_| ERROR_ENTROPY)
}

#[inline]
fn correct(s: &mut Scratch, coefficient: &mut i16, bit: i32) -> Result<(), u32> {
    let v = i32::from(*coefficient);
    // A correction sets a bit in the magnitude without changing the sign.
    let magnitude = v.abs() | ((read_bit(s)? as i32) * bit);
    *coefficient = narrow(if v < 0 { -magnitude } else { magnitude })?;
    Ok(())
}

// Only AC refinement needs this map. Prepare the selected spectral band once
// per scan, leaving baseline decoding independent of the lookup table.
#[cfg(all(target_arch = "wasm32", feature = "simd"))]
fn prepare_spectral_mask(table: &mut [[u64; 16]; 16], scan: Scan) {
    for (group, masks) in table.iter_mut().enumerate() {
        masks.fill(0);
        for (k, &natural) in ZIG_ZAG
            .iter()
            .enumerate()
            .take(scan.end + 1)
            .skip(scan.start)
        {
            if natural / 4 == group {
                let bit = 1 << (natural % 4);
                for (nibble, entry) in masks.iter_mut().enumerate() {
                    if nibble & bit != 0 {
                        *entry |= 1u64 << k;
                    }
                }
            }
        }
    }
}

#[cfg(all(target_arch = "wasm32", feature = "simd"))]
fn refinement_mask(block: &[i16], table: &[[u64; 16]; 16]) -> u64 {
    use core::arch::wasm32::*;
    let mut nonzero = 0;
    for (r, row) in block.as_chunks::<8>().0.iter().enumerate() {
        // SAFETY: each chunk is one complete row of eight coefficients.
        let values = unsafe { v128_load(row.as_ptr().cast()) };
        let mask = i16x8_bitmask(i16x8_ne(values, i16x8_splat(0))) as usize;
        nonzero |= table[2 * r][mask & 15] | table[2 * r + 1][mask >> 4];
    }
    nonzero
}

// A reduced IDCT uses only the upper-left square. Even a discarded AC
// participates in run lengths and consumes a bit in every refinement.
struct AcBlock<'a, const COMPACT: bool> {
    values: &'a mut [i16],
    stride: usize,
    nonzero: u64,
    minimum: u64,
}

impl<const COMPACT: bool> AcBlock<'_, COMPACT> {
    #[inline(always)]
    fn position(&self, k: usize) -> Option<usize> {
        let n = ZIG_ZAG[k];
        if !COMPACT {
            return Some(n);
        }
        let (x, y) = (n % BLOCK, n / BLOCK);
        (x.max(y) < self.stride).then_some(y * self.stride + x)
    }

    #[inline(always)]
    fn store(&mut self, k: usize, value: i16) {
        if COMPACT {
            self.nonzero |= 1 << k;
        }
        if let Some(index) = self.position(k) {
            self.values[index] = value;
        } else if value == i16::MIN {
            self.minimum |= 1 << k;
        }
    }

    #[inline(always)]
    fn refine(&mut self, s: &mut Scratch, k: usize, bit: i32) -> Result<(), u32> {
        if let Some(index) = self.position(k) {
            return correct(s, &mut self.values[index], bit);
        }
        // Only -32768 can overflow when a lower magnitude bit is added.
        if read_bit(s)? != 0 && self.minimum & (1 << k) != 0 {
            return Err(ERROR_ENTROPY);
        }
        Ok(())
    }
}

fn decode_ac<const COMPACT: bool>(
    s: &mut Scratch,
    block: &mut AcBlock<COMPACT>,
    scan: Scan,
) -> Result<(), u32> {
    #[cfg(all(target_arch = "wasm32", feature = "simd"))]
    let full_mask = (!COMPACT && scan.high != 0 && scan.end - scan.start >= 16)
        .then(|| refinement_mask(block.values, &s.spectral_mask));
    #[cfg(not(all(target_arch = "wasm32", feature = "simd")))]
    let full_mask = None;
    let mut occupied = if COMPACT {
        Some(block.nonzero & scan.band)
    } else {
        full_mask
    };
    let bit = 1i32 << scan.low;
    let mut k = scan.start;
    if s.scan.eob == 0 {
        while k <= scan.end {
            let symbol = decode_huffman(s, 0, true)?;
            let mut zeros = usize::from(symbol >> 4);
            let size = symbol & 15;
            if size == 0 && zeros < 15 {
                s.scan.eob = (1 << zeros) + read_bits(s, zeros as u8)? as u32;
                break;
            }
            if scan.high == 0 {
                if size == 0 {
                    k += 16;
                    continue;
                }
                k += zeros;
                if size > 10 || k > scan.end {
                    return Err(ERROR_ENTROPY);
                }
                block.store(k, narrow(receive_and_extend(s, size)? * bit)?);
                k += 1;
                continue;
            }
            let new_value = match size {
                0 => {
                    zeros = 16;
                    0
                }
                1 => {
                    if read_bit(s)? != 0 {
                        bit
                    } else {
                        -bit
                    }
                }
                _ => return Err(ERROR_ENTROPY),
            };
            if let Some(mask) = &mut occupied {
                loop {
                    let next = mask.trailing_zeros() as usize;
                    let gap = next - k;
                    if zeros < gap || (size == 0 && zeros == gap) {
                        k += zeros;
                        break;
                    }
                    if next > scan.end {
                        k = scan.end + 1;
                        break;
                    }
                    zeros -= gap;
                    block.refine(s, next, bit)?;
                    *mask &= *mask - 1;
                    k = next + 1;
                }
            } else {
                while k <= scan.end {
                    let coef = &mut block.values[ZIG_ZAG[k]];
                    if *coef != 0 {
                        correct(s, coef, bit)?;
                    } else if zeros == 0 {
                        break;
                    } else {
                        zeros -= 1;
                    }
                    k += 1;
                    if size == 0 && zeros == 0 {
                        break;
                    }
                }
            }
            if size != 0 {
                if k > scan.end {
                    return Err(ERROR_ENTROPY);
                }
                block.store(k, new_value as i16);
                k += 1;
            }
        }
    }
    if s.scan.eob != 0 {
        if let Some(mut mask) = occupied {
            while mask != 0 {
                let k = mask.trailing_zeros() as usize;
                block.refine(s, k, bit)?;
                mask &= mask - 1;
            }
        } else if scan.high != 0 {
            for &idx in &ZIG_ZAG[k..=scan.end] {
                if block.values[idx] != 0 {
                    correct(s, &mut block.values[idx], bit)?;
                }
            }
        }
        s.scan.eob -= 1;
    }
    Ok(())
}

fn decode_dc(s: &mut Scratch, c: usize, dc: &mut i16, scan: Scan) -> Result<(), u32> {
    if scan.high != 0 {
        *dc |= (read_bit(s)? as i16) << scan.low;
    } else {
        let size = decode_huffman(s, c, false)?;
        if size > 11 {
            return Err(ERROR_ENTROPY);
        }
        let value = s.state.predictors[c] + receive_and_extend(s, size)?;
        *dc = narrow(value * (1 << scan.low))?;
        s.state.predictors[c] = value;
    }
    Ok(())
}

// The mask plane follows the coefficients and may start at a two-byte
// boundary. Keep the same alignment as the coefficient row.
#[inline(always)]
fn mask_at(words: &[i16]) -> u64 {
    u64::from(words[0] as u16)
        | (u64::from(words[1] as u16) << 16)
        | (u64::from(words[2] as u16) << 32)
        | (u64::from(words[3] as u16) << 48)
}

#[inline(always)]
fn put_mask(words: &mut [i16], mask: u64) {
    words[0] = mask as i16;
    words[1] = (mask >> 16) as i16;
    words[2] = (mask >> 32) as i16;
    words[3] = (mask >> 48) as i16;
}

// Positive results count completed MCUs. A short batch asks for more input.
// A negative result declines the accelerated scan before any pixels are emitted.
#[unsafe(no_mangle)]
pub extern "C" fn jpeg_progressive_batch(
    input: usize,
    length: usize,
    final_window: u32,
    row: usize,
    values: usize,
    columns: usize,
    first: usize,
) -> i32 {
    let s = scratch();
    let scan = s.scan;
    let memory = core::arch::wasm32::memory_size(0) * PAGE_BYTES;
    let scratch_end = SCRATCH.0.get() as usize + core::mem::size_of::<Scratch>();
    if scan.count == 0
        || columns == 0
        || columns > 8192
        || first >= columns
        || length > PAGE_BYTES
        || final_window > 1
        || input < scratch_end
        || input.checked_add(length).is_none_or(|end| end > row)
        || row & 1 != 0
        || values > 8192 * 10 * 64
        || row
            .checked_add(values * 2)
            .is_none_or(|end| end > memory || end > isize::MAX as usize)
    {
        return -(ERROR_CONFIGURATION as i32);
    }
    let mut starts = [0; COMPONENTS];
    let mut required = 0;
    let block_length = scan.stride * scan.stride;
    for (c, start) in starts.iter_mut().enumerate().take(scan.count) {
        *start = required;
        required += columns * scan.across[c] * scan.down[c] * block_length;
    }
    let mask_words = if scan.start != 0 && scan.stride < BLOCK {
        columns * 4
    } else {
        0
    };
    if required + mask_words * (1 + usize::from(scan.minimum_mask)) != values {
        return -(ERROR_CAPACITY as i32);
    }
    // SAFETY: range, alignment and separation from the module, input, and
    // static scratch are checked above. JS cannot re-enter a synchronous batch.
    let tile = unsafe { core::slice::from_raw_parts_mut(row as *mut i16, values) };
    let (tile, masks) = tile.split_at_mut(required);
    let (nonzero, minimum) = masks.split_at_mut(mask_words);
    s.state.input_pointer = input;
    s.state.input_length = length;
    s.state.input_offset = 0;
    s.state.final_window = final_window != 0;
    for x in first..columns {
        if !s.state.final_window && length - s.state.input_offset < s.state.maximum_mcu_bytes {
            return (x - first) as i32;
        }
        if s.state.restart_interval != 0 && s.state.decoded_mcus == s.state.next_restart_mcu {
            // Let the reference handle long or damaged restart gaps when the
            // next marker is outside this window.
            match restart(s) {
                Ok(0xd0..=0xd7) => (),
                _ => return -(ERROR_ENTROPY as i32),
            }
            s.state.restart_index = s.state.restart_index.wrapping_add(1);
            s.state.next_restart_mcu += s.state.restart_interval;
            s.state.predictors = [0; COMPONENTS];
            s.scan.eob = 0;
        }
        if scan.start != 0 {
            let values = &mut tile[x * block_length..(x + 1) * block_length];
            let result = if scan.stride == BLOCK {
                let mut block = AcBlock::<false> {
                    values,
                    stride: BLOCK,
                    nonzero: 0,
                    minimum: 0,
                };
                decode_ac(s, &mut block, scan)
            } else {
                let flags = &mut nonzero[4 * x..];
                let mut block = AcBlock::<true> {
                    values,
                    stride: scan.stride,
                    nonzero: mask_at(flags),
                    minimum: if scan.minimum_mask {
                        mask_at(&minimum[4 * x..])
                    } else {
                        0
                    },
                };
                let result = decode_ac(s, &mut block, scan);
                put_mask(flags, block.nonzero);
                if scan.minimum_mask {
                    put_mask(&mut minimum[4 * x..], block.minimum);
                }
                result
            };
            if let Err(status) = result {
                return -(status as i32);
            }
        } else {
            for (c, &start) in starts.iter().enumerate().take(scan.count) {
                let h = scan.across[c];
                for by in 0..scan.down[c] {
                    let base = start + (by * columns + x) * h * block_length;
                    for bx in 0..h {
                        if let Err(status) =
                            decode_dc(s, c, &mut tile[base + bx * block_length], scan)
                        {
                            return -(status as i32);
                        }
                    }
                }
            }
        }
        s.state.decoded_mcus += 1;
    }
    (columns - first) as i32
}

pub(super) fn reconstruct(s: &mut Scratch, buffer: usize) -> Result<(), u32> {
    if s.state.input_offset == s.state.input_length {
        return Err(STATUS_NEED_INPUT);
    }
    let size = s.state.block_size;
    // SAFETY: start checks that this aligned row is wholly inside linear
    // memory, past static scratch and disjoint from both reconstruction planes.
    let values = unsafe {
        core::slice::from_raw_parts(
            s.state.input_pointer as *const i16,
            s.state.input_length / 2,
        )
    };
    let stride = s.state.coefficient_stride;
    let mut blocks = values.chunks_exact(stride * stride);
    for c in 0..COMPONENTS {
        let columns = s.state.plane_widths[c] / size;
        let rows = s.state.plane_core_heights[c] / size;
        for y in 0..rows {
            for x in 0..columns {
                let block = blocks.next().ok_or(ERROR_CAPACITY)?;
                // A fixed-length copy lets LLVM widen contiguous i16s in SIMD.
                // Reduced strides still need the row gaps in the IDCT scratch.
                if cfg!(all(target_arch = "wasm32", feature = "simd"))
                    && let Ok(full) = <&[i16; BLOCK_VALUES]>::try_from(block)
                {
                    s.coefficients = full.map(i32::from);
                } else {
                    for v in 0..size {
                        for u in 0..size {
                            s.coefficients[8 * v + u] = i32::from(block[stride * v + u]);
                        }
                    }
                }
                inverse_dct(s, c, buffer, x, y, true);
            }
        }
    }
    s.state.input_offset = s.state.input_length;
    s.state.next_row += 1;
    Ok(())
}
