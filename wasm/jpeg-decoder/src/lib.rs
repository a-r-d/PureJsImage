#![no_std]

use core::cell::UnsafeCell;
mod progressive;
const ZIG_ZAG: [usize; BLOCK_VALUES] = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
    13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59,
    52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

// The ABI is intentionally scalar so it works in every modern WASM runtime.
const ABI_VERSION: u32 = 7;
const BLOCK: usize = 8;
const BLOCK_VALUES: usize = BLOCK * BLOCK;
const COMPONENTS: usize = 3;
const HUFFMAN_LENGTHS: usize = 16;
const HUFFMAN_SYMBOLS: usize = 256;
// Valid short AC entries use at most 23 bits. Higher values distinguish
// zero-size symbols and prefixes that need the canonical decoder.
const AC_ZERO_SIZE: u8 = 128;
const AC_MISSING: u8 = u8::MAX;
const AC_EXTRA_PREFIXES: usize = 128;
const PLANE_CAPACITY: usize = 1_048_576;
const OUTPUT_CAPACITY: usize = 1_048_576;
const PAGE_BYTES: usize = 65_536;

const STATUS_OK: u32 = 0;
const HUFFMAN_LOOKAHEAD: usize = 8;
const HUFFMAN_LOOKUP_SIZE: usize = 1 << HUFFMAN_LOOKAHEAD;
const STATUS_DONE: u32 = 1;
const STATUS_NEED_INPUT: u32 = 2;
const ERROR_CONFIGURATION: u32 = 10;
const ERROR_TRUNCATED: u32 = 11;
const ERROR_ENTROPY: u32 = 12;
const ERROR_CAPACITY: u32 = 13;
const ERROR_ARITHMETIC: u32 = 14;
const INTERNAL_UNEXPECTED_RESTART: u32 = 15;

const IDCT_BASIS: [f64; BLOCK_VALUES] = [
    0.35355339059327379,
    0.35355339059327379,
    0.35355339059327379,
    0.35355339059327379,
    0.35355339059327379,
    0.35355339059327379,
    0.35355339059327379,
    0.35355339059327379,
    0.49039264020161522,
    0.41573480615127262,
    0.27778511650980114,
    0.097545161008064166,
    -0.097545161008064096,
    -0.27778511650980098,
    -0.41573480615127267,
    -0.49039264020161522,
    0.46193976625564337,
    0.19134171618254492,
    -0.19134171618254486,
    -0.46193976625564337,
    -0.46193976625564342,
    -0.19134171618254517,
    0.191341716182545,
    0.46193976625564326,
    0.41573480615127262,
    -0.097545161008064096,
    -0.49039264020161522,
    -0.27778511650980109,
    0.27778511650980092,
    0.49039264020161522,
    0.097545161008064388,
    -0.41573480615127256,
    0.35355339059327379,
    -0.35355339059327373,
    -0.35355339059327384,
    0.35355339059327368,
    0.35355339059327384,
    -0.35355339059327334,
    -0.35355339059327356,
    0.35355339059327329,
    0.27778511650980114,
    -0.49039264020161522,
    0.097545161008064152,
    0.41573480615127278,
    -0.41573480615127256,
    -0.097545161008064013,
    0.49039264020161533,
    -0.27778511650980076,
    0.19134171618254492,
    -0.46193976625564342,
    0.46193976625564326,
    -0.19134171618254495,
    -0.19134171618254528,
    0.46193976625564337,
    -0.4619397662556432,
    0.19134171618254478,
    0.097545161008064166,
    -0.27778511650980109,
    0.41573480615127278,
    -0.49039264020161533,
    0.49039264020161522,
    -0.41573480615127251,
    0.27778511650980076,
    -0.097545161008064291,
];

#[derive(Clone, Copy)]
struct Crop444 {
    x: usize,
    y: usize,
    end_y: usize,
    first_column: usize,
    last_column: usize,
}

#[derive(Clone, Copy)]
struct DecoderState {
    input_pointer: usize,
    input_length: usize,
    input_offset: usize,
    input_capacity: usize,
    final_window: bool,
    maximum_mcu_bytes: usize,
    coefficient_stride: usize,
    bits: u32,
    bit_count: u8,
    width: usize,
    height: usize,
    maximum_vertical_sampling: usize,
    block_size: usize,
    crop: Option<Crop444>,
    mcus_per_line: usize,
    mcus_per_column: usize,
    restart_interval: usize,
    next_restart_mcu: usize,
    decoded_mcus: usize,
    restart_index: u8,
    tolerant_decoding: bool,
    entropy_ended: bool,
    unexpected_restart: u8,
    predictors: [i32; COMPONENTS],
    plane_offsets: [usize; COMPONENTS],
    plane_widths: [usize; COMPONENTS],
    plane_core_heights: [usize; COMPONENTS],
    pending_buffer: usize,
    current_buffer: usize,
    pending_row: usize,
    next_row: usize,
    output_y: usize,
    output_height: usize,
    output_stride: usize,
    x_left_pointer: usize,
    x_right_pointer: usize,
    x_weights_pointer: usize,
    planes_pointer: usize,
    plane_buffer_bytes: usize,
    output_pointer: usize,
    output_capacity: usize,
    pending: bool,
    initialized: bool,
    finished: bool,
}

impl DecoderState {
    // The module starts with zeroed linear memory. Keep the idle state in BSS;
    // jpeg_decoder_start initializes the active buffers and geometry.
    const fn empty() -> Self {
        Self {
            input_pointer: 0,
            input_length: 0,
            input_offset: 0,
            input_capacity: 0,
            final_window: false,
            maximum_mcu_bytes: 0,
            coefficient_stride: 0,
            bits: 0,
            bit_count: 0,
            width: 0,
            height: 0,
            maximum_vertical_sampling: 0,
            block_size: 0,
            crop: None,
            mcus_per_line: 0,
            mcus_per_column: 0,
            restart_interval: 0,
            next_restart_mcu: 0,
            decoded_mcus: 0,
            restart_index: 0,
            tolerant_decoding: false,
            entropy_ended: false,
            unexpected_restart: 0,
            predictors: [0; COMPONENTS],
            plane_offsets: [0; COMPONENTS],
            plane_widths: [0; COMPONENTS],
            plane_core_heights: [0; COMPONENTS],
            pending_buffer: 0,
            current_buffer: 0,
            pending_row: 0,
            next_row: 0,
            output_y: 0,
            output_height: 0,
            output_stride: 0,
            x_left_pointer: 0,
            x_right_pointer: 0,
            x_weights_pointer: 0,
            planes_pointer: 0,
            plane_buffer_bytes: 0,
            output_pointer: 0,
            output_capacity: 0,
            pending: false,
            initialized: false,
            finished: false,
        }
    }
}

#[repr(C, align(16))]
struct Scratch {
    quantization: [i32; COMPONENTS * BLOCK_VALUES],
    dc_counts: [u8; COMPONENTS * HUFFMAN_LENGTHS],
    dc_symbols: [u8; COMPONENTS * HUFFMAN_SYMBOLS],
    ac_counts: [u8; COMPONENTS * HUFFMAN_LENGTHS],
    ac_symbols: [u8; COMPONENTS * HUFFMAN_SYMBOLS],
    horizontal_sampling: [u8; COMPONENTS],
    vertical_sampling: [u8; COMPONENTS],
    dc_first_codes: [i32; COMPONENTS * HUFFMAN_LENGTHS],
    dc_first_symbols: [i32; COMPONENTS * HUFFMAN_LENGTHS],
    ac_first_codes: [i32; COMPONENTS * HUFFMAN_LENGTHS],
    ac_first_symbols: [i32; COMPONENTS * HUFFMAN_LENGTHS],
    dc_lookup_lengths: [u8; COMPONENTS * HUFFMAN_LOOKUP_SIZE],
    dc_lookup_symbols: [u8; COMPONENTS * HUFFMAN_LOOKUP_SIZE],
    ac_lookup_bits: [u8; COMPONENTS * HUFFMAN_LOOKUP_SIZE],
    ac_lookup_symbols: [u8; COMPONENTS * HUFFMAN_LOOKUP_SIZE],
    coefficients: [i32; BLOCK_VALUES],
    workspace: [f64; BLOCK_VALUES],
    active_rows: [u8; BLOCK],
    state: DecoderState,
    scan: progressive::Scan,
    #[cfg(all(target_arch = "wasm32", feature = "simd"))]
    spectral_mask: [[u64; 16]; 16],
    ac_extra_start: [usize; COMPONENTS],
    ac_extra: [[u16; AC_EXTRA_PREFIXES]; COMPONENTS],
}

struct SharedScratch(UnsafeCell<Scratch>);

// Each module instance is leased to one synchronous decoder. No reference to
// this fixed scratch storage escapes a WebAssembly export.
unsafe impl Sync for SharedScratch {}

static SCRATCH: SharedScratch = SharedScratch(UnsafeCell::new(Scratch {
    quantization: [0; COMPONENTS * BLOCK_VALUES],
    dc_counts: [0; COMPONENTS * HUFFMAN_LENGTHS],
    dc_symbols: [0; COMPONENTS * HUFFMAN_SYMBOLS],
    ac_counts: [0; COMPONENTS * HUFFMAN_LENGTHS],
    ac_symbols: [0; COMPONENTS * HUFFMAN_SYMBOLS],
    horizontal_sampling: [0; COMPONENTS],
    vertical_sampling: [0; COMPONENTS],
    dc_first_codes: [0; COMPONENTS * HUFFMAN_LENGTHS],
    dc_first_symbols: [0; COMPONENTS * HUFFMAN_LENGTHS],
    ac_first_codes: [0; COMPONENTS * HUFFMAN_LENGTHS],
    ac_first_symbols: [0; COMPONENTS * HUFFMAN_LENGTHS],
    dc_lookup_lengths: [0; COMPONENTS * HUFFMAN_LOOKUP_SIZE],
    dc_lookup_symbols: [0; COMPONENTS * HUFFMAN_LOOKUP_SIZE],
    ac_lookup_bits: [0; COMPONENTS * HUFFMAN_LOOKUP_SIZE],
    ac_lookup_symbols: [0; COMPONENTS * HUFFMAN_LOOKUP_SIZE],
    coefficients: [0; BLOCK_VALUES],
    workspace: [0.0; BLOCK_VALUES],
    active_rows: [0; BLOCK],
    state: DecoderState::empty(),
    scan: progressive::Scan::empty(),
    #[cfg(all(target_arch = "wasm32", feature = "simd"))]
    spectral_mask: [[0; 16]; 16],
    ac_extra_start: [0; COMPONENTS],
    ac_extra: [[0; AC_EXTRA_PREFIXES]; COMPONENTS],
}));

#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

fn scratch() -> &'static mut Scratch {
    // SAFETY: JavaScript enforces a single synchronous lease per instance and
    // all exports finish before control returns to JavaScript.
    unsafe { &mut *SCRATCH.0.get() }
}

#[unsafe(no_mangle)]
pub extern "C" fn jpeg_decoder_abi_version() -> u32 {
    ABI_VERSION
}
#[unsafe(no_mangle)]
pub extern "C" fn jpeg_decoder_simd() -> u32 {
    if cfg!(feature = "simd") { 1 } else { 0 }
}

macro_rules! export_pointer {
    ($name:ident, $field:ident) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn $name() -> u32 {
            unsafe { core::ptr::addr_of_mut!((*SCRATCH.0.get()).$field) as usize as u32 }
        }
    };
}

export_pointer!(jpeg_decoder_quantization_ptr, quantization);
export_pointer!(jpeg_decoder_dc_counts_ptr, dc_counts);
export_pointer!(jpeg_decoder_dc_symbols_ptr, dc_symbols);
export_pointer!(jpeg_decoder_ac_counts_ptr, ac_counts);
export_pointer!(jpeg_decoder_ac_symbols_ptr, ac_symbols);
export_pointer!(jpeg_decoder_horizontal_sampling_ptr, horizontal_sampling);
export_pointer!(jpeg_decoder_vertical_sampling_ptr, vertical_sampling);
#[unsafe(no_mangle)]
pub extern "C" fn jpeg_decoder_plane_capacity() -> u32 {
    PLANE_CAPACITY as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn jpeg_decoder_output_capacity() -> u32 {
    OUTPUT_CAPACITY as u32
}

fn configure_huffman(
    counts: &[u8],
    first_codes: &mut [i32],
    first_symbols: &mut [i32],
) -> Result<(), u32> {
    let mut code = 0i32;
    let mut symbol = 0i32;
    for length in 0..HUFFMAN_LENGTHS {
        let count = i32::from(counts[length]);
        first_codes[length] = code;
        first_symbols[length] = symbol;
        if code.checked_add(count).ok_or(ERROR_ARITHMETIC)? > (1i32 << (length + 1)) {
            return Err(ERROR_CONFIGURATION);
        }
        code = code
            .checked_add(count)
            .and_then(|value| value.checked_mul(2))
            .ok_or(ERROR_ARITHMETIC)?;
        symbol = symbol.checked_add(count).ok_or(ERROR_ARITHMETIC)?;
    }
    if symbol < 1 || symbol as usize > HUFFMAN_SYMBOLS {
        return Err(ERROR_CONFIGURATION);
    }
    Ok(())
}

fn configure_huffman_lookup(
    counts: &[u8],
    symbols: &[u8],
    lengths: &mut [u8],
    lookup_symbols: &mut [u8],
    ac: bool,
) {
    lengths.fill(if ac { AC_MISSING } else { 0 });
    let mut code = 0usize;
    let mut symbol_offset = 0usize;
    for length in 1..=HUFFMAN_LENGTHS {
        let count = usize::from(counts[length - 1]);
        if length <= HUFFMAN_LOOKAHEAD {
            let repetitions = 1usize << (HUFFMAN_LOOKAHEAD - length);
            for relative in 0..count {
                let lookup_start = (code + relative) << (HUFFMAN_LOOKAHEAD - length);
                let symbol = symbols[symbol_offset + relative];
                // An ordinary nonzero AC uses its code and amplitude at once.
                // Flag EOB and zero runs, which are handled outside that path.
                let bits = if !ac {
                    length as u8
                } else if symbol & 15 == 0 {
                    AC_ZERO_SIZE | length as u8
                } else {
                    length as u8 + (symbol & 15)
                };
                for lookup in lookup_start..lookup_start + repetitions {
                    lengths[lookup] = bits;
                    lookup_symbols[lookup] = symbol;
                }
            }
        }
        code = (code + count) << 1;
        symbol_offset += count;
    }
}

fn prepare_table(s: &mut Scratch, c: usize, ac: bool) -> Result<(), u32> {
    let (counts, symbols, codes, indices, lengths, fast_symbols) = if ac {
        (
            &s.ac_counts,
            &s.ac_symbols,
            &mut s.ac_first_codes,
            &mut s.ac_first_symbols,
            &mut s.ac_lookup_bits,
            &mut s.ac_lookup_symbols,
        )
    } else {
        (
            &s.dc_counts,
            &s.dc_symbols,
            &mut s.dc_first_codes,
            &mut s.dc_first_symbols,
            &mut s.dc_lookup_lengths,
            &mut s.dc_lookup_symbols,
        )
    };
    let small = c * HUFFMAN_LENGTHS..(c + 1) * HUFFMAN_LENGTHS;
    let count = &counts[small.clone()];
    let n: usize = count.iter().map(|&v| usize::from(v)).sum();
    if n > HUFFMAN_SYMBOLS {
        return Err(ERROR_CONFIGURATION);
    }
    let symbols = &symbols[c * HUFFMAN_SYMBOLS..c * HUFFMAN_SYMBOLS + n];
    if !ac && symbols.iter().any(|&v| v > 16) {
        return Err(ERROR_CONFIGURATION);
    }
    configure_huffman(count, &mut codes[small.clone()], &mut indices[small])?;
    let fast = c * HUFFMAN_LOOKUP_SIZE..(c + 1) * HUFFMAN_LOOKUP_SIZE;
    configure_huffman_lookup(
        count,
        symbols,
        &mut lengths[fast.clone()],
        &mut fast_symbols[fast],
        ac,
    );
    if ac {
        // Canonical long codes follow the complete eight-bit prefixes. Cover
        // the first stretch with twelve-bit lookahead; all other codes keep
        // the canonical reader, including unassigned prefixes.
        let first = (codes[c * HUFFMAN_LENGTHS + 8] as usize) << 3;
        s.ac_extra_start[c] = first;
        let entries = &mut s.ac_extra[c];
        entries.fill(0);
        for length in 9..=12 {
            let slot = c * HUFFMAN_LENGTHS + length - 1;
            let repetitions = 1 << (12 - length);
            let mut start = codes[slot] as usize * repetitions - first;
            for relative in 0..usize::from(count[length - 1]) {
                if start >= entries.len() {
                    break;
                }
                let symbol = symbols[indices[slot] as usize + relative];
                let size = symbol & 15;
                let used = if size == 0 {
                    AC_ZERO_SIZE | length as u8
                } else {
                    length as u8 + size
                };
                let end = (start + repetitions).min(entries.len());
                entries[start..end].fill(u16::from(symbol) << 8 | u16::from(used));
                start = end;
            }
        }
    }
    Ok(())
}

fn input_byte(scratch: &Scratch, offset: usize) -> Result<u8, u32> {
    if offset >= scratch.state.input_length {
        return Err(ERROR_TRUNCATED);
    }
    // SAFETY: start validates the complete input range against current linear
    // memory and every access is bounded by input_length.
    Ok(unsafe { *((scratch.state.input_pointer + offset) as *const u8) })
}

#[inline(always)]
fn plane_byte(scratch: &Scratch, buffer: usize, offset: usize) -> u8 {
    // SAFETY: start validates both plane buffers and all callers use offsets
    // bounded by the computed per-row plane layout.
    unsafe {
        *((scratch.state.planes_pointer + buffer * scratch.state.plane_buffer_bytes + offset)
            as *const u8)
    }
}

#[inline(always)]
fn set_plane_byte(scratch: &Scratch, buffer: usize, offset: usize, value: u8) {
    unsafe {
        *((scratch.state.planes_pointer + buffer * scratch.state.plane_buffer_bytes + offset)
            as *mut u8) = value;
    }
}

#[inline(always)]
fn set_output_byte(scratch: &Scratch, offset: usize, value: u8) {
    unsafe { *((scratch.state.output_pointer + offset) as *mut u8) = value }
}

fn entropy_byte(scratch: &mut Scratch) -> Result<u8, u32> {
    let value = input_byte(scratch, scratch.state.input_offset)?;
    scratch.state.input_offset += 1;
    if value != 0xff {
        return Ok(value);
    }
    let stuffed = input_byte(scratch, scratch.state.input_offset)?;
    scratch.state.input_offset += 1;
    if stuffed != 0 {
        if scratch.state.tolerant_decoding && (0xd0..=0xd7).contains(&stuffed) {
            scratch.state.unexpected_restart = stuffed;
            return Err(INTERNAL_UNEXPECTED_RESTART);
        }
        return Err(ERROR_ENTROPY);
    }
    Ok(0xff)
}

#[inline(always)]
fn fill_bits(scratch: &mut Scratch, length: u8) -> Result<(), u32> {
    while scratch.state.bit_count < length {
        // Consumers mask the low requested bits. Older consumed bits can
        // shift out of this unsigned register without clearing them first.
        scratch.state.bits = (scratch.state.bits << 8) | u32::from(entropy_byte(scratch)?);
        scratch.state.bit_count += 8;
    }
    Ok(())
}

#[inline(always)]
fn read_bits(scratch: &mut Scratch, length: u8) -> Result<i32, u32> {
    if length > 16 {
        return Err(ERROR_ENTROPY);
    }
    fill_bits(scratch, length)?;
    scratch.state.bit_count -= length;
    let mask = if length == 0 { 0 } else { (1u32 << length) - 1 };
    Ok(((scratch.state.bits >> scratch.state.bit_count) & mask) as i32)
}

#[inline(always)]
fn read_bit(scratch: &mut Scratch) -> Result<u32, u32> {
    Ok(read_bits(scratch, 1)? as u32)
}

#[inline(always)]
fn huffman_lookahead(scratch: &mut Scratch) -> Option<usize> {
    let bits = scratch.state.bits;
    let bit_count = scratch.state.bit_count;
    let input_offset = scratch.state.input_offset;
    if fill_bits(scratch, HUFFMAN_LOOKAHEAD as u8).is_err() {
        scratch.state.bits = bits;
        scratch.state.bit_count = bit_count;
        scratch.state.input_offset = input_offset;
        return None;
    }
    Some(
        ((scratch.state.bits >> (scratch.state.bit_count - HUFFMAN_LOOKAHEAD as u8))
            & (HUFFMAN_LOOKUP_SIZE as u32 - 1)) as usize,
    )
}

#[inline(always)]
fn receive_and_extend(scratch: &mut Scratch, length: u8) -> Result<i32, u32> {
    if length == 0 {
        return Ok(0);
    }
    let value = read_bits(scratch, length)?;
    let threshold = 1i32 << (length - 1);
    Ok(if value >= threshold {
        value
    } else {
        value + (-1i32 << length) + 1
    })
}

#[inline(always)]
fn decode_huffman(scratch: &mut Scratch, component: usize, ac: bool) -> Result<u8, u32> {
    if let Some(lookup) = huffman_lookahead(scratch) {
        let lookup_offset = component * HUFFMAN_LOOKUP_SIZE + lookup;
        if ac {
            let entry = scratch.ac_lookup_bits[lookup_offset];
            if entry != AC_MISSING {
                let symbol = scratch.ac_lookup_symbols[lookup_offset];
                scratch.state.bit_count -= (entry & !AC_ZERO_SIZE) - (symbol & 15);
                return Ok(symbol);
            }
        } else {
            let length = scratch.dc_lookup_lengths[lookup_offset];
            if length != 0 {
                scratch.state.bit_count -= length;
                return Ok(scratch.dc_lookup_symbols[lookup_offset]);
            }
        }
    }
    let mut code = 0i32;
    for length in 0..HUFFMAN_LENGTHS {
        code = (code << 1) | read_bit(scratch)? as i32;
        let table_offset = component * HUFFMAN_LENGTHS + length;
        let count = i32::from(if ac {
            scratch.ac_counts[table_offset]
        } else {
            scratch.dc_counts[table_offset]
        });
        let first_code = if ac {
            scratch.ac_first_codes[table_offset]
        } else {
            scratch.dc_first_codes[table_offset]
        };
        let relative = code - first_code;
        if relative >= 0 && relative < count {
            let first_symbol = if ac {
                scratch.ac_first_symbols[table_offset]
            } else {
                scratch.dc_first_symbols[table_offset]
            };
            let symbol = first_symbol + relative;
            if symbol < 0 || symbol as usize >= HUFFMAN_SYMBOLS {
                return Err(ERROR_ENTROPY);
            }
            return Ok(if ac {
                scratch.ac_symbols[component * HUFFMAN_SYMBOLS + symbol as usize]
            } else {
                scratch.dc_symbols[component * HUFFMAN_SYMBOLS + symbol as usize]
            });
        }
    }
    Err(ERROR_ENTROPY)
}

fn restart(scratch: &mut Scratch) -> Result<u8, u32> {
    scratch.state.bit_count = 0;
    if !scratch.state.tolerant_decoding {
        let mut marker = input_byte(scratch, scratch.state.input_offset)?;
        scratch.state.input_offset += 1;
        while marker == 0xff {
            if scratch.state.input_offset == scratch.state.input_length
                && !scratch.state.final_window
            {
                return Err(STATUS_NEED_INPUT);
            }
            marker = input_byte(scratch, scratch.state.input_offset)?;
            scratch.state.input_offset += 1;
        }
        let expected = 0xd0 + (scratch.state.restart_index & 7);
        if marker != expected {
            return Err(ERROR_ENTROPY);
        }
        return Ok(marker);
    }

    let recovery_end = scratch
        .state
        .input_offset
        .saturating_add(PAGE_BYTES)
        .min(scratch.state.input_length);
    while scratch.state.input_offset < recovery_end {
        if input_byte(scratch, scratch.state.input_offset)? != 0xff {
            scratch.state.input_offset += 1;
            continue;
        }
        scratch.state.input_offset += 1;
        while scratch.state.input_offset < recovery_end
            && input_byte(scratch, scratch.state.input_offset)? == 0xff
        {
            scratch.state.input_offset += 1;
        }
        if scratch.state.input_offset >= recovery_end {
            break;
        }
        let marker = input_byte(scratch, scratch.state.input_offset)?;
        scratch.state.input_offset += 1;
        if marker == 0 {
            continue;
        }
        if marker == 0xd9 || (0xd0..=0xd7).contains(&marker) {
            return Ok(marker);
        }
        return Err(ERROR_ENTROPY);
    }
    Err(ERROR_ENTROPY)
}

fn finish_entropy(scratch: &mut Scratch) -> Result<(), u32> {
    scratch.state.bits = 0;
    scratch.state.bit_count = 0;
    if scratch.state.entropy_ended {
        return Ok(());
    }
    while scratch.state.input_offset < scratch.state.input_length {
        if input_byte(scratch, scratch.state.input_offset)? != 0xff {
            scratch.state.input_offset += 1;
            continue;
        }
        scratch.state.input_offset += 1;
        while scratch.state.input_offset < scratch.state.input_length
            && input_byte(scratch, scratch.state.input_offset)? == 0xff
        {
            scratch.state.input_offset += 1;
        }
        if scratch.state.input_offset >= scratch.state.input_length {
            // Keep the marker prefix when its code lies in the next window.
            scratch.state.input_offset -= 1;
            break;
        }
        let marker = input_byte(scratch, scratch.state.input_offset)?;
        scratch.state.input_offset += 1;
        if marker == 0 {
            continue;
        }
        if marker == 0xd9 {
            return Ok(());
        }
        return Err(ERROR_ENTROPY);
    }
    Err(if scratch.state.final_window {
        ERROR_TRUNCATED
    } else {
        STATUS_NEED_INPUT
    })
}

#[inline(always)]
fn apply_dc_difference(s: &mut Scratch, component: usize, difference: i32) -> Result<(), u32> {
    let predictor = s.state.predictors[component]
        .checked_add(difference)
        .ok_or(ERROR_ARITHMETIC)?;
    s.state.predictors[component] = predictor;
    s.coefficients[0] = predictor;
    Ok(())
}

#[inline(always)]
fn ordinary_word(s: &Scratch, offset: usize) -> Option<u32> {
    if s.state.input_length - offset < 4 {
        return None;
    }
    // SAFETY: start validated the input extent; four bytes fit in the window.
    let word = unsafe { ((s.state.input_pointer + offset) as *const u32).read_unaligned() };
    if (!word).wrapping_sub(0x0101_0101) & word & 0x8080_8080 != 0 {
        return None;
    }
    Some(word.swap_bytes())
}

// From position zero, read the DC difference and following short AC codes
// from the same ordinary (unstuffed) bytes. At other positions resume AC.
// Keep the reservoir in locals across symbols. On an escape, marker or long
// code, return at the exact bit position for the canonical reader.
#[inline(always)]
fn short_block_run<const STORE: bool>(
    s: &mut Scratch,
    component: usize,
    mut k: usize,
    has_ac: &mut bool,
) -> Result<usize, u32> {
    let first = s.state.input_offset;
    let mut offset = first;
    let mut count = s.state.bit_count;
    let mut bits = if count == 0 {
        0
    } else {
        u64::from(s.state.bits) << (64 - count)
    };
    let table = component * HUFFMAN_LOOKUP_SIZE;
    if k == 0 {
        let Some(word) = ordinary_word(s, offset) else {
            return Ok(0);
        };
        bits |= u64::from(word) << (32 - count);
        let prefix = table + (bits >> 56) as usize;
        let code_bits = s.dc_lookup_lengths[prefix];
        if code_bits == 0 {
            return Ok(0);
        }
        let size = s.dc_lookup_symbols[prefix];
        let used = code_bits + size;
        let mask = (1i32 << size) - 1;
        let value = ((bits >> (64 - used)) as i32) & mask;
        let difference = if value <= mask / 2 {
            value - mask
        } else {
            value
        };
        apply_dc_difference(s, component, difference)?;
        bits <<= used;
        count += 32 - used;
        offset += 4;
        k = 1;
    }
    while k < BLOCK_VALUES {
        if count < 16 {
            let Some(word) = ordinary_word(s, offset) else {
                break;
            };
            if STORE {
                // Rotation leaves consumed amplitudes below the live prefix.
                bits &= !(u64::MAX >> count);
            }
            bits |= u64::from(word) << (32 - count);
            count += 32;
            offset += 4;
        }
        let prefix = table + (bits >> 56) as usize;
        let mut used = s.ac_lookup_bits[prefix];
        let mut symbol = s.ac_lookup_symbols[prefix];
        if used > count {
            if used == AC_MISSING {
                let key = ((bits >> 52) as usize).wrapping_sub(s.ac_extra_start[component]);
                if let Some(&entry) = s.ac_extra[component].get(key) {
                    if entry != 0 {
                        used = entry as u8;
                        symbol = (entry >> 8) as u8;
                    }
                }
            }
            if used > count {
                if used < AC_ZERO_SIZE || used == AC_MISSING {
                    break;
                }
                let zero_run = symbol == 0xf0;
                if s.state.crop.is_some() && (!zero_run || k + 16 >= BLOCK_VALUES) {
                    break;
                }
                let code_bits = used & !AC_ZERO_SIZE;
                bits <<= code_bits;
                count -= code_bits;
                if !zero_run {
                    k = BLOCK_VALUES;
                    break;
                }
                k += 16;
                continue;
            }
        }
        let zeros = usize::from(symbol >> 4);
        if s.state.crop.is_some() && k + zeros + 1 >= BLOCK_VALUES {
            // Leave the cropped block's final symbol to canonical lookahead.
            break;
        }
        k += zeros;
        if k >= BLOCK_VALUES {
            return Err(ERROR_ENTROPY);
        }
        if STORE {
            let size = symbol & 15;
            let mask = (1i32 << size) - 1;
            // The rotation advances to the next prefix and places this
            // coefficient's amplitude in the low bits of the same register.
            bits = bits.rotate_left(u32::from(used));
            let raw = (bits as i32) & mask;
            s.coefficients[ZIG_ZAG[k]] = if raw <= mask / 2 { raw - mask } else { raw };
            *has_ac = true;
        } else {
            bits <<= used;
        }
        count -= used;
        k += 1;
    }
    // Only unstuffed bytes have been fetched. Leave whole unused bytes in the
    // input window so a restart, refill or slow decode sees the original position.
    let unread = (offset - first).min(usize::from(count / 8));
    s.state.input_offset = offset - unread;
    let retained = count - (unread * 8) as u8;
    s.state.bits = (bits.wrapping_shr(u32::from(64 - retained))) as u32;
    s.state.bit_count = retained;
    Ok(k)
}

fn decode_block<const STORE: bool>(scratch: &mut Scratch, component: usize) -> Result<bool, u32> {
    if STORE {
        // The reduced transforms read only the upper-left square of the DCT
        // block. The full-size path clears every coefficient on each use.
        match scratch.state.block_size {
            4 => {
                for row in scratch.coefficients[..4 * BLOCK].chunks_exact_mut(BLOCK) {
                    row[..4].fill(0);
                }
            }
            2 => {
                scratch.coefficients[..2].fill(0);
                scratch.coefficients[BLOCK..BLOCK + 2].fill(0);
            }
            _ => scratch.coefficients.fill(0),
        }
    }
    let mut has_ac = false;
    let mut index = if scratch.state.crop.is_none() {
        short_block_run::<STORE>(scratch, component, 0, &mut has_ac)?
    } else {
        // Crops preserve the canonical reader's exact refill position.
        0
    };
    if index == 0 {
        let dc_length = decode_huffman(scratch, component, false)?;
        let difference = receive_and_extend(scratch, dc_length)?;
        apply_dc_difference(scratch, component, difference)?;
        index = 1;
    }
    while index < BLOCK_VALUES {
        index = short_block_run::<STORE>(scratch, component, index, &mut has_ac)?;
        if index >= BLOCK_VALUES {
            break;
        }
        let symbol = decode_huffman(scratch, component, true)?;
        let zeroes = usize::from(symbol >> 4);
        let length = symbol & 15;
        if length == 0 {
            if zeroes != 15 {
                break;
            }
            index = index.checked_add(16).ok_or(ERROR_ARITHMETIC)?;
            continue;
        }
        index = index.checked_add(zeroes).ok_or(ERROR_ARITHMETIC)?;
        if index >= BLOCK_VALUES {
            return Err(ERROR_ENTROPY);
        }

        let value = receive_and_extend(scratch, length)?;
        if STORE {
            scratch.coefficients[ZIG_ZAG[index]] = value;
            has_ac = true;
        }
        index += 1;
    }
    Ok(has_ac)
}

#[inline(always)]
fn idct_sample(value: f64) -> u8 {
    let rounded = value + 128.5;
    if rounded <= 0.0 {
        0
    } else if rounded >= 255.0 {
        255
    } else {
        rounded as u8
    }
}

fn initialize_workspace_row(
    workspace: &mut [f64; BLOCK_VALUES],
    row_offset: usize,
    basis_offset: usize,
    scaled: f64,
) {
    #[cfg(all(target_arch = "wasm32", feature = "simd"))]
    {
        use core::arch::wasm32::*;
        // Both fixed arrays contain eight contiguous validated f64 values.
        unsafe {
            let scale = f64x2_splat(scaled);
            for x in (0..BLOCK).step_by(2) {
                let basis = v128_load(IDCT_BASIS.as_ptr().add(basis_offset + x) as *const v128);
                v128_store(
                    workspace.as_mut_ptr().add(row_offset + x) as *mut v128,
                    f64x2_mul(scale, basis),
                );
            }
        }
    }
    #[cfg(not(all(target_arch = "wasm32", feature = "simd")))]
    {
        for x in 0..BLOCK {
            workspace[row_offset + x] = scaled * IDCT_BASIS[basis_offset + x];
        }
    }
}

fn accumulate_workspace_row(
    workspace: &mut [f64; BLOCK_VALUES],
    row_offset: usize,
    basis_offset: usize,
    scaled: f64,
) {
    #[cfg(all(target_arch = "wasm32", feature = "simd"))]
    {
        use core::arch::wasm32::*;
        // Both fixed arrays contain eight contiguous validated f64 values.
        unsafe {
            let scale = f64x2_splat(scaled);
            for x in (0..BLOCK).step_by(2) {
                let target = workspace.as_mut_ptr().add(row_offset + x);
                let current = v128_load(target as *const v128);
                let basis = v128_load(IDCT_BASIS.as_ptr().add(basis_offset + x) as *const v128);
                v128_store(
                    target as *mut v128,
                    f64x2_add(current, f64x2_mul(scale, basis)),
                );
            }
        }
    }
    #[cfg(not(all(target_arch = "wasm32", feature = "simd")))]
    {
        for x in 0..BLOCK {
            workspace[row_offset + x] += scaled * IDCT_BASIS[basis_offset + x];
        }
    }
}

#[cfg(all(target_arch = "wasm32", feature = "simd"))]
fn render_idct_row(
    scratch: &Scratch,
    buffer: usize,
    target: usize,
    y: usize,
    active_row_count: usize,
) {
    use core::arch::wasm32::*;
    let mut samples = [f64x2_splat(0.0); BLOCK / 2];
    for &active in &scratch.active_rows[..active_row_count] {
        let offset = usize::from(active) * BLOCK;
        let basis = f64x2_splat(IDCT_BASIS[offset + y]);
        for (pair, sample) in samples.iter_mut().enumerate() {
            // SAFETY: each active workspace row has four consecutive pairs.
            let values =
                unsafe { v128_load(scratch.workspace.as_ptr().add(offset + 2 * pair).cast()) };
            *sample = f64x2_add(*sample, f64x2_mul(basis, values));
        }
    }
    // Match idct_sample in binary64. The two saturating narrows clamp to 0..255.
    let round = |v| i32x4_trunc_sat_f64x2_zero(f64x2_add(v, f64x2_splat(128.5)));
    let lo = i32x4_shuffle::<0, 1, 4, 5>(round(samples[0]), round(samples[1]));
    let hi = i32x4_shuffle::<0, 1, 4, 5>(round(samples[2]), round(samples[3]));
    let pixels = u8x16_narrow_i16x8(i16x8_narrow_i32x4(lo, hi), i16x8_splat(0));
    let start = scratch.state.planes_pointer + buffer * scratch.state.plane_buffer_bytes + target;
    // SAFETY: jpeg_decoder_start reserves each complete padded 8x8 block.
    unsafe {
        (start as *mut u64).write_unaligned(u64x2_extract_lane::<0>(pixels));
    }
}

#[cfg(not(all(target_arch = "wasm32", feature = "simd")))]
fn render_idct_row(
    scratch: &Scratch,
    buffer: usize,
    target: usize,
    y: usize,
    active_row_count: usize,
) {
    let mut samples = [0.0; BLOCK];
    for &active in &scratch.active_rows[..active_row_count] {
        let offset = usize::from(active) * BLOCK;
        let basis = IDCT_BASIS[offset + y];
        for (x, sample) in samples.iter_mut().enumerate() {
            *sample += basis * scratch.workspace[offset + x];
        }
    }
    for (x, value) in samples.into_iter().enumerate() {
        set_plane_byte(scratch, buffer, target + x, idct_sample(value));
    }
}

// Reduced IDCT bases from the reference codec. Preserve its f64 evaluation order.
const BASIS_4: [[f64; 4]; 4] = [
    [0.3535533905932738; 4],
    [
        0.46193976625564337,
        0.19134171618254492,
        -0.19134171618254486,
        -0.46193976625564337,
    ],
    [
        0.3535533905932738,
        -0.35355339059327373,
        -0.35355339059327384,
        0.3535533905932737,
    ],
    [
        0.19134171618254492,
        -0.4619397662556434,
        0.46193976625564326,
        -0.19134171618254495,
    ],
];
const BASIS_2: [[f64; 2]; 2] = [
    [0.3535533905932738; 2],
    [0.3535533905932738, -0.35355339059327373],
];

fn inverse_reduced<const N: usize>(
    scratch: &Scratch,
    component: usize,
    buffer: usize,
    block_x: usize,
    block_y: usize,
    basis: &[[f64; N]; N],
) {
    let mut rows = [[0.0; N]; N];
    for v in 0..N {
        for u in 0..N {
            let index = v * BLOCK + u;
            let coefficient = f64::from(scratch.coefficients[index])
                * f64::from(scratch.quantization[component * BLOCK_VALUES + index]);
            for x in 0..N {
                rows[v][x] += coefficient * basis[u][x];
            }
        }
    }
    let stride = scratch.state.plane_widths[component];
    let offset = scratch.state.plane_offsets[component] + (1 + block_y * N) * stride + block_x * N;
    for y in 0..N {
        for x in 0..N {
            let mut sum = 0.0;
            for v in 0..N {
                sum += rows[v][x] * basis[v][y];
            }
            let shifted = sum + 128.0;
            // Doubling is exact in binary64. Keep the half bit through the
            // float-to-integer conversion, then round and saturate the byte.
            let twice = ((shifted * 2.) as i32).clamp(0, 510);
            let sample = ((twice + 1) >> 1) as u8;
            set_plane_byte(scratch, buffer, offset + y * stride + x, sample);
        }
    }
}

// Bound binary32 evaluation of the 4x4 transform before rounding to bytes.
// Only store the result if every channel has a unique rounded byte.
#[cfg(all(target_arch = "wasm32", feature = "simd"))]
fn try_idct4(
    scratch: &Scratch,
    component: usize,
    buffer: usize,
    block_x: usize,
    block_y: usize,
) -> bool {
    use core::arch::wasm32::*;
    let basis = |u: usize| {
        f32x4(
            BASIS_4[u][0] as f32,
            BASIS_4[u][1] as f32,
            BASIS_4[u][2] as f32,
            BASIS_4[u][3] as f32,
        )
    };
    let mut rows = [f32x4_splat(0.); 4];
    let mut largest = f32x4_splat(0.);
    for (v, row) in rows.iter_mut().enumerate() {
        let i = v * BLOCK;
        // SAFETY: each fixed-size table row contains at least four i32 values.
        let coeff = unsafe { v128_load(scratch.coefficients.as_ptr().add(i).cast()) };
        let quant = unsafe {
            v128_load(
                scratch
                    .quantization
                    .as_ptr()
                    .add(component * BLOCK_VALUES + i)
                    .cast(),
            )
        };
        let dequantized = f32x4_mul(f32x4_convert_i32x4(coeff), f32x4_convert_i32x4(quant));
        largest = f32x4_pmax(largest, f32x4_abs(dequantized));
        let dc = f32x4_mul(
            i32x4_shuffle::<0, 0, 0, 0>(dequantized, dequantized),
            basis(0),
        );
        let ac1 = f32x4_mul(
            i32x4_shuffle::<1, 1, 1, 1>(dequantized, dequantized),
            basis(1),
        );
        let ac2 = f32x4_mul(
            i32x4_shuffle::<2, 2, 2, 2>(dequantized, dequantized),
            basis(2),
        );
        let ac3 = f32x4_mul(
            i32x4_shuffle::<3, 3, 3, 3>(dequantized, dequantized),
            basis(3),
        );
        *row = f32x4_add(f32x4_add(f32x4_add(dc, ac1), ac2), ac3);
    }
    let pairs = f32x4_pmax(largest, i32x4_shuffle::<2, 3, 0, 1>(largest, largest));
    let max = f32x4_pmax(pairs, i32x4_shuffle::<1, 0, 3, 2>(pairs, pairs));
    // Four-by-four products each have basis magnitude <= 0.5. Even with
    // separately rounded coefficients, basis terms, two multiplies and both
    // four-term sums, 64 epsilon * (max + 128) covers both arithmetic paths.
    let margin = f32x4_mul(
        f32x4_splat(64. * f32::EPSILON),
        f32x4_add(max, f32x4_splat(128.)),
    );
    let limit = f32x4_sub(f32x4_splat(0.5), margin);
    let mut rounded_rows = [i32x4_splat(0); 4];
    let mut uncertain = i32x4_splat(0);
    // The binary32 basis is symmetric. Share its even and odd terms
    // across mirrored output rows. Uncertain bytes still use binary64.
    let common = f32x4_splat(BASIS_4[0][0] as f32);
    let high = f32x4_splat(BASIS_4[1][0] as f32);
    let low = f32x4_splat(BASIS_4[1][1] as f32);
    let even0 = f32x4_mul(f32x4_add(rows[0], rows[2]), common);
    let even1 = f32x4_mul(f32x4_sub(rows[0], rows[2]), common);
    let odd0 = f32x4_add(f32x4_mul(rows[1], high), f32x4_mul(rows[3], low));
    let odd1 = f32x4_sub(f32x4_mul(rows[1], low), f32x4_mul(rows[3], high));
    let sums = [
        f32x4_add(even0, odd0),
        f32x4_add(even1, odd1),
        f32x4_sub(even1, odd1),
        f32x4_sub(even0, odd0),
    ];
    for (result, sum) in rounded_rows.iter_mut().zip(sums) {
        let v = f32x4_add(sum, f32x4_splat(128.));
        let nearest = f32x4_nearest(v);
        uncertain = v128_or(uncertain, f32x4_ge(f32x4_abs(f32x4_sub(v, nearest)), limit));
        *result = i32x4_trunc_sat_f32x4(nearest);
    }
    if v128_any_true(uncertain) {
        return false;
    }
    let pixels = u8x16_narrow_i16x8(
        i16x8_narrow_i32x4(rounded_rows[0], rounded_rows[1]),
        i16x8_narrow_i32x4(rounded_rows[2], rounded_rows[3]),
    );
    let stride = scratch.state.plane_widths[component];
    let start = scratch.state.planes_pointer
        + buffer * scratch.state.plane_buffer_bytes
        + scratch.state.plane_offsets[component]
        + (1 + block_y * 4) * stride
        + block_x * 4;
    // SAFETY: jpeg_decoder_start reserves the padded MCU plane, including
    // all four columns and rows of this block.
    unsafe {
        (start as *mut u32).write_unaligned(u32x4_extract_lane::<0>(pixels));
        ((start + stride) as *mut u32).write_unaligned(u32x4_extract_lane::<1>(pixels));
        ((start + stride * 2) as *mut u32).write_unaligned(u32x4_extract_lane::<2>(pixels));
        ((start + stride * 3) as *mut u32).write_unaligned(u32x4_extract_lane::<3>(pixels));
    }
    true
}

#[cfg(all(target_arch = "wasm32", feature = "simd"))]
// Like try_idct4, write the block only when every byte is unambiguous.
// A single uncertain sample sends the whole block to the binary64 transform.
fn try_idct8(
    scratch: &Scratch,
    component: usize,
    buffer: usize,
    block_x: usize,
    block_y: usize,
) -> bool {
    use core::arch::wasm32::*;

    #[inline(always)]
    fn transpose([a, b, c, d]: [v128; 4]) -> [v128; 4] {
        let ab0 = i32x4_shuffle::<0, 4, 1, 5>(a, b);
        let ab1 = i32x4_shuffle::<2, 6, 3, 7>(a, b);
        let cd0 = i32x4_shuffle::<0, 4, 1, 5>(c, d);
        let cd1 = i32x4_shuffle::<2, 6, 3, 7>(c, d);
        [
            i32x4_shuffle::<0, 1, 4, 5>(ab0, cd0),
            i32x4_shuffle::<2, 3, 6, 7>(ab0, cd0),
            i32x4_shuffle::<0, 1, 4, 5>(ab1, cd1),
            i32x4_shuffle::<2, 3, 6, 7>(ab1, cd1),
        ]
    }
    // Four independent 1D transforms. In binary32 the basis rounds to
    // symmetric even and antisymmetric odd frequencies at mirrored positions.
    #[inline(always)]
    fn idct(x: [v128; 8]) -> [v128; 8] {
        let basis = |k: usize, i: usize| f32x4_splat(IDCT_BASIS[k * BLOCK + i] as f32);
        let a0 = f32x4_mul(f32x4_add(x[0], x[4]), basis(0, 0));
        let a1 = f32x4_mul(f32x4_sub(x[0], x[4]), basis(0, 0));
        let a2 = f32x4_add(f32x4_mul(x[2], basis(2, 0)), f32x4_mul(x[6], basis(2, 1)));
        let a3 = f32x4_sub(f32x4_mul(x[2], basis(2, 1)), f32x4_mul(x[6], basis(2, 0)));
        let even0 = f32x4_add(a0, a2);
        let even1 = f32x4_add(a1, a3);
        let even2 = f32x4_sub(a1, a3);
        let even3 = f32x4_sub(a0, a2);
        let odd = |i: usize| {
            f32x4_add(
                f32x4_add(f32x4_mul(x[1], basis(1, i)), f32x4_mul(x[3], basis(3, i))),
                f32x4_add(f32x4_mul(x[5], basis(5, i)), f32x4_mul(x[7], basis(7, i))),
            )
        };
        let odd0 = odd(0);
        let odd1 = odd(1);
        let odd2 = odd(2);
        let odd3 = odd(3);
        [
            f32x4_add(even0, odd0),
            f32x4_add(even1, odd1),
            f32x4_add(even2, odd2),
            f32x4_add(even3, odd3),
            f32x4_sub(even3, odd3),
            f32x4_sub(even2, odd2),
            f32x4_sub(even1, odd1),
            f32x4_sub(even0, odd0),
        ]
    }
    // Transpose four rows at a time, transform horizontally, then transpose
    // back so each vector holds four adjacent columns for the vertical pass.
    let mut sum = f32x4_splat(0.);
    let mut rows = [[f32x4_splat(0.); 8]; 2];
    for top in [0, 4] {
        let mut x = [f32x4_splat(0.); 8];
        for left in [0, 4] {
            let mut values = [f32x4_splat(0.); 4];
            for (i, value) in values.iter_mut().enumerate() {
                let offset = (top + i) * BLOCK + left;
                // SAFETY: component is a validated plane index. Both tables
                // contain a full 8x8 block, and offset is in 0..=60.
                let coeff = unsafe { v128_load(scratch.coefficients.as_ptr().add(offset).cast()) };
                let quant = unsafe {
                    v128_load(
                        scratch
                            .quantization
                            .as_ptr()
                            .add(component * BLOCK_VALUES + offset)
                            .cast(),
                    )
                };
                *value = f32x4_mul(f32x4_convert_i32x4(coeff), f32x4_convert_i32x4(quant));
                sum = f32x4_add(sum, f32x4_abs(*value));
            }
            x[left..left + 4].copy_from_slice(&transpose(values));
        }
        let [a, b, c, d, e, f, g, h] = idct(x);
        rows[0][top..top + 4].copy_from_slice(&transpose([a, b, c, d]));
        rows[1][top..top + 4].copy_from_slice(&transpose([e, f, g, h]));
    }
    // Each basis magnitude is below 1/2, so the sum of absolute terms is
    // bounded by total / 4. A term sees at most 14 roundings: three for
    // dequantization, five per pass (basis, product and three sums), and the
    // level shift. Each costs at most epsilon / 2 in relative error. Use
    // 16 * epsilon * (total / 4 + 128) to cover both paths, including rounding
    // of the bound. A nonpositive limit forces binary64 for large coefficients.
    let pairs = f32x4_add(sum, i32x4_shuffle::<2, 3, 0, 1>(sum, sum));
    let total = f32x4_add(pairs, i32x4_shuffle::<1, 0, 3, 2>(pairs, pairs));
    let margin = f32x4_mul(
        f32x4_splat(4. * f32::EPSILON),
        f32x4_add(total, f32x4_splat(512.)),
    );
    let limit = f32x4_sub(f32x4_splat(0.5), margin);
    let mut uncertain = i32x4_splat(0);
    for col in &mut rows {
        *col = idct(*col);
        for value in col {
            let v = f32x4_add(*value, f32x4_splat(128.));
            let nearest = f32x4_nearest(v);
            uncertain = v128_or(uncertain, f32x4_ge(f32x4_abs(f32x4_sub(v, nearest)), limit));
            *value = i32x4_trunc_sat_f32x4(nearest);
        }
    }
    if v128_any_true(uncertain) {
        return false;
    }
    let stride = scratch.state.plane_widths[component];
    let start = scratch.state.planes_pointer
        + buffer * scratch.state.plane_buffer_bytes
        + scratch.state.plane_offsets[component]
        + (1 + block_y * BLOCK) * stride
        + block_x * BLOCK;
    for y in (0..BLOCK).step_by(2) {
        let pixels = u8x16_narrow_i16x8(
            i16x8_narrow_i32x4(rows[0][y], rows[1][y]),
            i16x8_narrow_i32x4(rows[0][y + 1], rows[1][y + 1]),
        );
        // SAFETY: jpeg_decoder_start reserves the complete padded 8x8 block.
        // The two writes each cover eight bytes, with y + 1 at most seven.
        unsafe {
            ((start + y * stride) as *mut u64).write_unaligned(u64x2_extract_lane::<0>(pixels));
            ((start + (y + 1) * stride) as *mut u64)
                .write_unaligned(u64x2_extract_lane::<1>(pixels));
        }
    }
    true
}

fn inverse_dct(
    scratch: &mut Scratch,
    component: usize,
    buffer: usize,
    block_x: usize,
    block_y: usize,
    has_ac: bool,
) {
    #[cfg(all(target_arch = "wasm32", feature = "simd"))]
    if scratch.state.block_size == 4 && try_idct4(scratch, component, buffer, block_x, block_y) {
        return;
    }
    match scratch.state.block_size {
        4 => return inverse_reduced(scratch, component, buffer, block_x, block_y, &BASIS_4),
        2 => return inverse_reduced(scratch, component, buffer, block_x, block_y, &BASIS_2),
        _ => {}
    }
    let stride = scratch.state.plane_widths[component];
    let plane_offset = scratch.state.plane_offsets[component];
    if !has_ac {
        let scaled = f64::from(scratch.coefficients[0])
            * f64::from(scratch.quantization[component * BLOCK_VALUES]);
        // Match the TypeScript basis-matrix path exactly at half-integer
        // rounding boundaries. Multiplying the stored basis value twice is
        // observably different from replacing it with the exact 1/8 value.
        let sample = idct_sample(scaled * IDCT_BASIS[0] * IDCT_BASIS[0]);
        for y in 0..BLOCK {
            let target = plane_offset + (1 + block_y * BLOCK + y) * stride + block_x * BLOCK;
            for x in 0..BLOCK {
                set_plane_byte(scratch, buffer, target + x, sample);
            }
        }
        return;
    }
    #[cfg(all(target_arch = "wasm32", feature = "simd"))]
    if try_idct8(scratch, component, buffer, block_x, block_y) {
        return;
    }
    let mut active_row_count = 0usize;
    let quantization_offset = component * BLOCK_VALUES;
    for vertical in 0..BLOCK {
        let row_offset = vertical * BLOCK;
        let mut row_active = false;
        for horizontal in 0..BLOCK {
            let index = row_offset + horizontal;
            let coefficient = scratch.coefficients[index];
            if coefficient == 0 {
                continue;
            }
            let scaled = f64::from(coefficient)
                * f64::from(scratch.quantization[quantization_offset + index]);
            if !row_active {
                scratch.active_rows[active_row_count] = vertical as u8;
                active_row_count += 1;
                row_active = true;
                initialize_workspace_row(
                    &mut scratch.workspace,
                    row_offset,
                    horizontal * BLOCK,
                    scaled,
                );
            } else {
                accumulate_workspace_row(
                    &mut scratch.workspace,
                    row_offset,
                    horizontal * BLOCK,
                    scaled,
                );
            }
        }
    }

    for y in 0..BLOCK {
        let target = plane_offset + (1 + block_y * BLOCK + y) * stride + block_x * BLOCK;
        render_idct_row(scratch, buffer, target, y, active_row_count);
    }
}

fn decode_mcu_row(scratch: &mut Scratch, row: usize, buffer: usize) -> Result<(), u32> {
    let first_x = scratch.state.decoded_mcus % scratch.state.mcus_per_line;
    if first_x == 0 && scratch.state.tolerant_decoding {
        // SAFETY: start validates both complete plane buffers against WASM memory.
        unsafe {
            core::ptr::write_bytes(
                (scratch.state.planes_pointer + buffer * scratch.state.plane_buffer_bytes)
                    as *mut u8,
                0,
                scratch.state.plane_buffer_bytes,
            );
        }
    }
    for mcu_x in first_x..scratch.state.mcus_per_line {
        // Cropped output can stop mid-scan. Match the reference reader's
        // pre-MCU refill point to avoid fetching bytes beyond its last window.
        if scratch.state.crop.is_some()
            && !scratch.state.final_window
            && scratch.state.input_length - scratch.state.input_offset < 8192
        {
            return Err(STATUS_NEED_INPUT);
        }
        if !scratch.state.entropy_ended
            && scratch.state.restart_interval > 0
            && scratch.state.decoded_mcus == scratch.state.next_restart_mcu
        {
            if scratch.state.crop.is_none()
                && !scratch.state.final_window
                && scratch.state.input_length - scratch.state.input_offset < PAGE_BYTES
            {
                return Err(STATUS_NEED_INPUT);
            }
            let marker = restart(scratch)?;
            if marker == 0xd9 {
                scratch.state.entropy_ended = true;
            } else {
                scratch.state.restart_index = marker - 0xd0 + 1;
                scratch.state.predictors = [0; COMPONENTS];
                scratch.state.next_restart_mcu = scratch
                    .state
                    .next_restart_mcu
                    .saturating_add(scratch.state.restart_interval);
            }
        }
        if !scratch.state.entropy_ended {
            if !scratch.state.final_window
                && scratch.state.input_length - scratch.state.input_offset
                    < scratch.state.maximum_mcu_bytes
            {
                return Err(STATUS_NEED_INPUT);
            }
            let reconstruct = scratch.state.crop.is_none_or(|crop| {
                mcu_x >= crop.first_column
                    && mcu_x <= crop.last_column
                    && row >= crop.y / scratch.state.block_size
                    && row <= (crop.end_y - 1) / scratch.state.block_size
            });
            let mut recovered_restart = false;
            'components: for component in 0..COMPONENTS {
                let horizontal = usize::from(scratch.horizontal_sampling[component]);
                let vertical = usize::from(scratch.vertical_sampling[component]);
                for block_y in 0..vertical {
                    for block_x in 0..horizontal {
                        // Blocks outside the crop still update DC predictors and
                        // validate every symbol. Their AC values are never read.
                        let block = if reconstruct {
                            decode_block::<true>(scratch, component)
                        } else {
                            decode_block::<false>(scratch, component)
                        };
                        match block {
                            Ok(_) if !reconstruct => {}
                            Ok(has_ac) => inverse_dct(
                                scratch,
                                component,
                                buffer,
                                mcu_x * horizontal + block_x,
                                block_y,
                                has_ac,
                            ),
                            Err(INTERNAL_UNEXPECTED_RESTART) => {
                                recovered_restart = true;
                                break 'components;
                            }
                            Err(status) => return Err(status),
                        }
                    }
                }
            }
            if recovered_restart {
                if scratch.state.restart_interval == 0 {
                    return Err(ERROR_ENTROPY);
                }
                scratch.state.bits = 0;
                scratch.state.bit_count = 0;
                scratch.state.restart_index = scratch.state.unexpected_restart - 0xd0 + 1;
                scratch.state.predictors = [0; COMPONENTS];
                scratch.state.next_restart_mcu = scratch
                    .state
                    .decoded_mcus
                    .saturating_add(1)
                    .saturating_add(scratch.state.restart_interval);
            }
        }
        scratch.state.decoded_mcus += 1;
    }
    scratch.state.next_row = row + 1;
    Ok(())
}

fn copy_row(
    scratch: &mut Scratch,
    component: usize,
    source_buffer: usize,
    source_row: usize,
    target_buffer: usize,
    target_row: usize,
) {
    let offset = scratch.state.plane_offsets[component];
    let width = scratch.state.plane_widths[component];
    for x in 0..width {
        let value = plane_byte(scratch, source_buffer, offset + source_row * width + x);
        set_plane_byte(
            scratch,
            target_buffer,
            offset + target_row * width + x,
            value,
        );
    }
}

fn link_rows(scratch: &mut Scratch) {
    for component in 0..COMPONENTS {
        let last_core = scratch.state.plane_core_heights[component];
        copy_row(
            scratch,
            component,
            scratch.state.current_buffer,
            1,
            scratch.state.pending_buffer,
            last_core + 1,
        );
        copy_row(
            scratch,
            component,
            scratch.state.pending_buffer,
            last_core,
            scratch.state.current_buffer,
            0,
        );
    }
}

fn replicate_top(scratch: &mut Scratch, buffer: usize) {
    for component in 0..COMPONENTS {
        copy_row(scratch, component, buffer, 1, buffer, 0);
    }
}

fn replicate_bottom(scratch: &mut Scratch, buffer: usize) {
    for component in 0..COMPONENTS {
        let last_core = scratch.state.plane_core_heights[component];
        copy_row(scratch, component, buffer, last_core, buffer, last_core + 1);
    }
}

fn rounded_weight(value: f64) -> usize {
    (value * 256.0 + 0.5) as usize
}

#[inline(always)]
fn x_map_index(scratch: &Scratch, component: usize, output_x: usize) -> usize {
    component * scratch.state.width + output_x
}

#[inline(always)]
fn x_left(scratch: &Scratch, component: usize, output_x: usize) -> usize {
    let index = x_map_index(scratch, component, output_x);
    // SAFETY: start validates the complete map ranges and initializes every
    // entry before decoding begins.
    unsafe { *((scratch.state.x_left_pointer + index * 4) as *const u32) as usize }
}

#[inline(always)]
fn x_right(scratch: &Scratch, component: usize, output_x: usize) -> usize {
    let index = x_map_index(scratch, component, output_x);
    unsafe { *((scratch.state.x_right_pointer + index * 4) as *const u32) as usize }
}

#[inline(always)]
fn x_weight(scratch: &Scratch, component: usize, output_x: usize) -> usize {
    let index = x_map_index(scratch, component, output_x);
    unsafe { *((scratch.state.x_weights_pointer + index * 2) as *const u16) as usize }
}

#[inline(always)]
fn component_sample(
    scratch: &Scratch,
    component: usize,
    buffer: usize,
    output_x: usize,
    top_y: usize,
    bottom_y: usize,
    y_weight: usize,
) -> i32 {
    let width = scratch.state.plane_widths[component];
    let left_x = x_left(scratch, component, output_x);
    let right_x = x_right(scratch, component, output_x);
    let x_weight = x_weight(scratch, component, output_x);
    let offset = scratch.state.plane_offsets[component];
    let top = i32::from(plane_byte(scratch, buffer, offset + top_y * width + left_x))
        * (256 - x_weight) as i32
        + i32::from(plane_byte(
            scratch,
            buffer,
            offset + top_y * width + right_x,
        )) * x_weight as i32;
    let bottom = i32::from(plane_byte(
        scratch,
        buffer,
        offset + bottom_y * width + left_x,
    )) * (256 - x_weight) as i32
        + i32::from(plane_byte(
            scratch,
            buffer,
            offset + bottom_y * width + right_x,
        )) * x_weight as i32;
    (top * (256 - y_weight) as i32 + bottom * y_weight as i32 + 32_768) >> 16
}

#[inline(always)]
fn half_resolution_coordinates(output_x: usize, width: usize) -> (usize, usize, usize) {
    if output_x == 0 {
        return (0, 0, 0);
    }
    let left = (output_x - 1) >> 1;
    if left >= width - 1 {
        return (width - 1, width - 1, 0);
    }
    (left, left + 1, if output_x & 1 == 0 { 192 } else { 64 })
}

#[inline(always)]
fn sample_half_horizontal(
    scratch: &Scratch,
    component: usize,
    buffer: usize,
    left: usize,
    right: usize,
    weight: usize,
    row: usize,
) -> i32 {
    let width = scratch.state.plane_widths[component];
    let offset = scratch.state.plane_offsets[component] + row * width;
    (i32::from(plane_byte(scratch, buffer, offset + left)) * (256 - weight) as i32
        + i32::from(plane_byte(scratch, buffer, offset + right)) * weight as i32
        + 128)
        >> 8
}

#[inline(always)]
fn sample_half_bilinear(
    scratch: &Scratch,
    component: usize,
    buffer: usize,
    left: usize,
    right: usize,
    x_weight: usize,
    top_y: usize,
    bottom_y: usize,
    y_weight: usize,
) -> i32 {
    let width = scratch.state.plane_widths[component];
    let offset = scratch.state.plane_offsets[component];
    let top_offset = offset + top_y * width;
    let bottom_offset = offset + bottom_y * width;
    let top = i32::from(plane_byte(scratch, buffer, top_offset + left)) * (256 - x_weight) as i32
        + i32::from(plane_byte(scratch, buffer, top_offset + right)) * x_weight as i32;
    let bottom = i32::from(plane_byte(scratch, buffer, bottom_offset + left))
        * (256 - x_weight) as i32
        + i32::from(plane_byte(scratch, buffer, bottom_offset + right)) * x_weight as i32;
    (top * (256 - y_weight) as i32 + bottom * y_weight as i32 + 32_768) >> 16
}

#[inline(always)]
fn sample_half_pair_numerators(
    scratch: &Scratch,
    component: usize,
    buffer: usize,
    output_x: usize,
    row: usize,
) -> (i32, i32) {
    let width = scratch.state.plane_widths[component];
    let offset = scratch.state.plane_offsets[component] + row * width;
    let middle = output_x >> 1;
    if output_x == 0 {
        let first = i32::from(plane_byte(scratch, buffer, offset));
        let second = if width == 1 {
            first << 8
        } else {
            let right = i32::from(plane_byte(scratch, buffer, offset + 1));
            first * 192 + right * 64
        };
        return (first << 8, second);
    }
    let left = i32::from(plane_byte(scratch, buffer, offset + middle - 1));
    let center = i32::from(plane_byte(scratch, buffer, offset + middle));
    let first = left * 64 + center * 192;
    let second = if middle >= width - 1 {
        center << 8
    } else {
        let right = i32::from(plane_byte(scratch, buffer, offset + middle + 1));
        center * 192 + right * 64
    };
    (first, second)
}

#[inline(always)]
fn sample_half_vertical(top: i32, bottom: i32, weight: i32) -> i32 {
    ((top * (256 - weight) + bottom * weight + 32_768) >> 16) - 128
}

#[inline(always)]
fn sample_420_pixel(
    scratch: &Scratch,
    buffer: usize,
    output_x: usize,
    y_row: usize,
    top: usize,
    bottom: usize,
    y_weight: usize,
) -> (i32, i32, i32) {
    let y = i32::from(plane_byte(
        scratch,
        buffer,
        scratch.state.plane_offsets[0] + y_row * scratch.state.plane_widths[0] + output_x,
    ));
    let (left, right, x_weight) =
        half_resolution_coordinates(output_x, scratch.state.plane_widths[1]);
    let cb = sample_half_bilinear(
        scratch, 1, buffer, left, right, x_weight, top, bottom, y_weight,
    ) - 128;
    let cr = sample_half_bilinear(
        scratch, 2, buffer, left, right, x_weight, top, bottom, y_weight,
    ) - 128;
    (y, cb, cr)
}

#[inline(always)]
fn write_rgb(scratch: &Scratch, target: usize, y: i32, cb: i32, cr: i32) {
    // The reference truncates each channel. At 22 fractional bits the
    // integer offsets match all 256 x 256 chroma pairs for every luma byte.
    let r = y + ((5_880_414 * cr) >> 22);
    let g = y + ((-1_443_412 * cb - 2_995_305 * cr) >> 22);
    let b = y + ((7_432_307 * cb) >> 22);
    set_output_byte(scratch, target, r.clamp(0, 255) as u8);
    set_output_byte(scratch, target + 1, g.clamp(0, 255) as u8);
    set_output_byte(scratch, target + 2, b.clamp(0, 255) as u8);
}

fn render_420(scratch: &Scratch, height: usize, stride: usize) {
    let buffer = scratch.state.pending_buffer;
    let y_offset = scratch.state.plane_offsets[0];
    let y_width = scratch.state.plane_widths[0];
    for local_y in 0..height {
        let top = (local_y + 1) >> 1;
        let bottom = top + 1;
        let weight = if local_y & 1 == 0 { 192 } else { 64 };
        let y_row_offset = y_offset + (1 + local_y) * y_width;
        let mut x = 0;
        #[cfg(all(target_arch = "wasm32", feature = "simd"))]
        if scratch.state.width >= 17 {
            let pixel = |x| sample_420_pixel(scratch, buffer, x, local_y + 1, top, bottom, weight);
            let first = pixel(0);
            write_rgb(scratch, local_y * stride, first.0, first.1, first.2);
            let (near, far) = if weight == 192 {
                (bottom, top)
            } else {
                (top, bottom)
            };
            // SAFETY: the band includes one replicated or linked chroma row at each end.
            x = unsafe {
                render_half_width_interior::<true>(scratch, buffer, local_y + 1, stride, near, far)
            };
            // The scalar pair loop below starts at an even luma column.
            if x < scratch.state.width {
                let next = pixel(x);
                write_rgb(scratch, local_y * stride + 3 * x, next.0, next.1, next.2);
                x += 1;
            }
        }
        while x + 1 < scratch.state.width {
            let (cb_top_first, cb_top_second) =
                sample_half_pair_numerators(scratch, 1, buffer, x, top);
            let (cb_bottom_first, cb_bottom_second) =
                sample_half_pair_numerators(scratch, 1, buffer, x, bottom);
            let (cr_top_first, cr_top_second) =
                sample_half_pair_numerators(scratch, 2, buffer, x, top);
            let (cr_bottom_first, cr_bottom_second) =
                sample_half_pair_numerators(scratch, 2, buffer, x, bottom);
            let weight = weight as i32;
            let first = (
                i32::from(plane_byte(scratch, buffer, y_row_offset + x)),
                sample_half_vertical(cb_top_first, cb_bottom_first, weight),
                sample_half_vertical(cr_top_first, cr_bottom_first, weight),
            );
            let second = (
                i32::from(plane_byte(scratch, buffer, y_row_offset + x + 1)),
                sample_half_vertical(cb_top_second, cb_bottom_second, weight),
                sample_half_vertical(cr_top_second, cr_bottom_second, weight),
            );
            let target = local_y * stride + x * 3;
            write_rgb(scratch, target, first.0, first.1, first.2);
            write_rgb(scratch, target + 3, second.0, second.1, second.2);
            x += 2;
        }
        if x < scratch.state.width {
            let tail = sample_420_pixel(scratch, buffer, x, 1 + local_y, top, bottom, weight);
            write_rgb(scratch, local_y * stride + x * 3, tail.0, tail.1, tail.2);
        }
    }
}

#[inline(always)]
fn sample_422_pixel(
    scratch: &Scratch,
    buffer: usize,
    output_x: usize,
    row: usize,
) -> (i32, i32, i32) {
    let (left, right, weight) =
        half_resolution_coordinates(output_x, scratch.state.plane_widths[1]);
    (
        i32::from(plane_byte(
            scratch,
            buffer,
            scratch.state.plane_offsets[0] + row * scratch.state.plane_widths[0] + output_x,
        )),
        sample_half_horizontal(scratch, 1, buffer, left, right, weight, row) - 128,
        sample_half_horizontal(scratch, 2, buffer, left, right, weight, row) - 128,
    )
}

// Eight adjacent chroma intervals produce sixteen RGB pixels. At odd luma x,
// the first pair has weights (3, 1) and (1, 3) in the two chroma samples.
#[cfg(all(target_arch = "wasm32", feature = "simd"))]
unsafe fn render_half_width_interior<const VERTICAL: bool>(
    s: &Scratch,
    buffer: usize,
    row: usize,
    stride: usize,
    near: usize,
    far: usize,
) -> usize {
    use core::arch::wasm32::*;

    #[inline(always)]
    unsafe fn chroma<const VERTICAL: bool>(p: *const u8, q: *const u8) -> (v128, v128) {
        // SAFETY: the caller checks that nine consecutive chroma bytes fit.
        let left = i16x8_extend_low_u8x16(unsafe { v128_load64_zero(p.cast()) });
        let right = i16x8_extend_low_u8x16(unsafe { v128_load64_zero(p.add(1).cast()) });
        // Keep both axes at full precision until the last rounding. The nearer
        // chroma row has three quarters of the vertical weight in 4:2:0.
        let (left, right, shift) = if VERTICAL {
            // SAFETY: both chroma rows have the same validated extent.
            let far_left = i16x8_extend_low_u8x16(unsafe { v128_load64_zero(q.cast()) });
            let far_right = i16x8_extend_low_u8x16(unsafe { v128_load64_zero(q.add(1).cast()) });
            (
                i16x8_add(i16x8_mul(left, i16x8_splat(3)), far_left),
                i16x8_add(i16x8_mul(right, i16x8_splat(3)), far_right),
                4,
            )
        } else {
            (left, right, 2)
        };
        let bias = (1 << (shift - 1)) - (128 << shift);
        let middle = i16x8_add(i16x8_add(left, right), i16x8_splat(bias));
        let a = i16x8_shr(i16x8_add(middle, i16x8_shl(left, 1)), shift);
        let b = i16x8_shr(i16x8_add(middle, i16x8_shl(right, 1)), shift);
        (
            i16x8_shuffle::<0, 8, 1, 9, 2, 10, 3, 11>(a, b),
            i16x8_shuffle::<4, 12, 5, 13, 6, 14, 7, 15>(a, b),
        )
    }

    #[inline(always)]
    fn channels(y: v128, cb: v128, cr: v128) -> [v128; 3] {
        let r = i32x4_mul(cr, i32x4_splat(5_880_414));
        let g = i32x4_add(
            i32x4_mul(cb, i32x4_splat(-1_443_412)),
            i32x4_mul(cr, i32x4_splat(-2_995_305)),
        );
        let b = i32x4_mul(cb, i32x4_splat(7_432_307));
        [r, g, b].map(|v| i32x4_add(y, i32x4_shr(v, 22)))
    }

    #[inline(always)]
    fn eight(y: v128, cb: v128, cr: v128) -> [v128; 3] {
        let a = channels(
            i32x4_extend_low_i16x8(y),
            i32x4_extend_low_i16x8(cb),
            i32x4_extend_low_i16x8(cr),
        );
        let b = channels(
            i32x4_extend_high_i16x8(y),
            i32x4_extend_high_i16x8(cb),
            i32x4_extend_high_i16x8(cr),
        );
        core::array::from_fn(|c| i16x8_narrow_i32x4(a[c], b[c]))
    }

    let base = s.state.planes_pointer + buffer * s.state.plane_buffer_bytes;
    let plane = |c: usize, y: usize| base + s.state.plane_offsets[c] + y * s.state.plane_widths[c];
    let mut x = 1;
    while x + 16 <= s.state.width
        && (x >> 1) + 9 <= s.state.plane_widths[1]
        && (x >> 1) + 9 <= s.state.plane_widths[2]
    {
        // SAFETY: start validates each row's plane extent and output stride;
        // this loop bounds the sixteen luma and nine chroma samples it reads.
        let y = unsafe { v128_load((plane(0, row) + x) as *const v128) };
        let interpolate = |c| unsafe {
            chroma::<VERTICAL>(
                (plane(c, near) + (x >> 1)) as *const u8,
                (plane(c, far) + (x >> 1)) as *const u8,
            )
        };
        let cb = interpolate(1);
        let cr = interpolate(2);
        let a = eight(i16x8_extend_low_u8x16(y), cb.0, cr.0);
        let b = eight(i16x8_extend_high_u8x16(y), cb.1, cr.1);
        let [r, g, b]: [v128; 3] = core::array::from_fn(|c| u8x16_narrow_i16x8(a[c], b[c]));
        let rg0 = i8x16_shuffle::<0, 16, 1, 17, 2, 18, 3, 19, 4, 20, 5, 21, 6, 22, 7, 23>(r, g);
        let rg1 =
            i8x16_shuffle::<8, 24, 9, 25, 10, 26, 11, 27, 12, 28, 13, 29, 14, 30, 15, 31>(r, g);
        let mid = i8x16_shuffle::<11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26>(
            rg0, rg1,
        );
        let p0 = i8x16_shuffle::<0, 1, 16, 2, 3, 17, 4, 5, 18, 6, 7, 19, 8, 9, 20, 10>(rg0, b);
        let p1 = i8x16_shuffle::<0, 21, 1, 2, 22, 3, 4, 23, 5, 6, 24, 7, 8, 25, 9, 10>(mid, b);
        let p2 =
            i8x16_shuffle::<26, 6, 7, 27, 8, 9, 28, 10, 11, 29, 12, 13, 30, 14, 15, 31>(rg1, b);
        let dest = s.state.output_pointer + (row - 1) * stride + x * 3;
        // SAFETY: sixteen packed RGB pixels occupy exactly these 48 bytes.
        unsafe {
            v128_store(dest as *mut v128, p0);
            v128_store((dest + 16) as *mut v128, p1);
            v128_store((dest + 32) as *mut v128, p2);
        }
        x += 16;
    }
    x
}

fn render_422(scratch: &Scratch, height: usize, stride: usize) {
    let buffer = scratch.state.pending_buffer;
    let y_offset = scratch.state.plane_offsets[0];
    let y_width = scratch.state.plane_widths[0];
    for local_y in 0..height {
        let row = local_y + 1;
        let y_row_offset = y_offset + row * y_width;
        let mut x = 0;
        #[cfg(all(target_arch = "wasm32", feature = "simd"))]
        if scratch.state.width >= 17 {
            let first = sample_422_pixel(scratch, buffer, 0, row);
            write_rgb(scratch, local_y * stride, first.0, first.1, first.2);
            // SAFETY: render_pending has validated the output extent and layout.
            x = unsafe {
                render_half_width_interior::<false>(scratch, buffer, row, stride, row, row)
            };
            if x < scratch.state.width {
                let odd = sample_422_pixel(scratch, buffer, x, row);
                write_rgb(scratch, local_y * stride + x * 3, odd.0, odd.1, odd.2);
                x += 1;
            }
        }
        while x + 1 < scratch.state.width {
            let (cb_first, cb_second) = sample_half_pair_numerators(scratch, 1, buffer, x, row);
            let (cr_first, cr_second) = sample_half_pair_numerators(scratch, 2, buffer, x, row);
            let first = (
                i32::from(plane_byte(scratch, buffer, y_row_offset + x)),
                ((cb_first + 128) >> 8) - 128,
                ((cr_first + 128) >> 8) - 128,
            );
            let second = (
                i32::from(plane_byte(scratch, buffer, y_row_offset + x + 1)),
                ((cb_second + 128) >> 8) - 128,
                ((cr_second + 128) >> 8) - 128,
            );
            let target = local_y * stride + x * 3;
            write_rgb(scratch, target, first.0, first.1, first.2);
            write_rgb(scratch, target + 3, second.0, second.1, second.2);
            x += 2;
        }
        if x < scratch.state.width {
            let tail = sample_422_pixel(scratch, buffer, x, row);
            write_rgb(scratch, local_y * stride + x * 3, tail.0, tail.1, tail.2);
        }
    }
}

fn render_444(scratch: &Scratch, height: usize, stride: usize, x_start: usize, y_start: usize) {
    let buffer = scratch.state.pending_buffer;
    let widths = scratch.state.plane_widths;
    let offsets = scratch.state.plane_offsets;
    for local_y in 0..height {
        let row = y_start + local_y + 1;
        for x in 0..stride / 3 {
            let y = i32::from(plane_byte(
                scratch,
                buffer,
                offsets[0] + row * widths[0] + x_start + x,
            ));
            let cb = i32::from(plane_byte(
                scratch,
                buffer,
                offsets[1] + row * widths[1] + x_start + x,
            )) - 128;
            let cr = i32::from(plane_byte(
                scratch,
                buffer,
                offsets[2] + row * widths[2] + x_start + x,
            )) - 128;
            write_rgb(scratch, local_y * stride + x * 3, y, cb, cr);
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Sampling {
    Yuv420,
    Yuv422,
    Yuv444,
    Mapped,
}

fn sampling(scratch: &Scratch) -> Sampling {
    match (scratch.horizontal_sampling, scratch.vertical_sampling) {
        ([2, 1, 1], [2, 1, 1]) => Sampling::Yuv420,
        ([2, 1, 1], [1, 1, 1]) => Sampling::Yuv422,
        ([1, 1, 1], [1, 1, 1]) => Sampling::Yuv444,
        _ => Sampling::Mapped,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn jpeg_decoder_needs_x_map() -> u32 {
    (sampling(scratch()) == Sampling::Mapped) as u32
}

fn render_pending(scratch: &mut Scratch) -> Result<(), u32> {
    let row_start = scratch
        .state
        .pending_row
        .checked_mul(scratch.state.maximum_vertical_sampling)
        .and_then(|value| value.checked_mul(scratch.state.block_size))
        .ok_or(ERROR_ARITHMETIC)?;
    let row_end = row_start
        .checked_add(scratch.state.maximum_vertical_sampling * scratch.state.block_size)
        .ok_or(ERROR_ARITHMETIC)?
        .min(scratch.state.height);
    if row_start >= row_end {
        return Err(ERROR_CONFIGURATION);
    }
    let height = row_end - row_start;
    let stride = scratch.state.output_stride;
    let required = height.checked_mul(stride).ok_or(ERROR_ARITHMETIC)?;
    if required > scratch.state.output_capacity {
        return Err(ERROR_CAPACITY);
    }
    let sampling = sampling(scratch);
    if sampling == Sampling::Yuv420 {
        render_420(scratch, height, stride);
        scratch.state.output_y = row_start;
        scratch.state.output_height = height;
        return Ok(());
    }
    if sampling == Sampling::Yuv422 {
        render_422(scratch, height, stride);
        scratch.state.output_y = row_start;
        scratch.state.output_height = height;
        return Ok(());
    }
    if sampling == Sampling::Yuv444 {
        if let Some(crop) = scratch.state.crop {
            let first = row_start.max(crop.y);
            let last = row_end.min(crop.end_y);
            let count = last.saturating_sub(first);
            scratch.state.output_height = count;
            if count > 0 {
                render_444(scratch, count, stride, crop.x, first - row_start);
                scratch.state.output_y = first - crop.y;
                scratch.state.finished = last == crop.end_y;
            }
            return Ok(());
        }
        render_444(scratch, height, stride, 0, 0);
        scratch.state.output_y = row_start;
        scratch.state.output_height = height;
        return Ok(());
    }
    for local_y in 0..height {
        let output_y = row_start + local_y;
        let mut top_rows = [0usize; COMPONENTS];
        let mut bottom_rows = [0usize; COMPONENTS];
        let mut y_weights = [0usize; COMPONENTS];
        for component in 0..COMPONENTS {
            let vertical = usize::from(scratch.vertical_sampling[component]);
            let y_position = ((output_y as f64 + 0.5) * vertical as f64)
                / scratch.state.maximum_vertical_sampling as f64
                - 0.5
                - (row_start * vertical) as f64 / scratch.state.maximum_vertical_sampling as f64
                + 1.0;
            top_rows[component] = y_position as usize;
            bottom_rows[component] = top_rows[component] + 1;
            y_weights[component] = rounded_weight(y_position - top_rows[component] as f64);
        }
        for x in 0..scratch.state.width {
            let y = component_sample(
                scratch,
                0,
                scratch.state.pending_buffer,
                x,
                top_rows[0],
                bottom_rows[0],
                y_weights[0],
            );
            let cb = component_sample(
                scratch,
                1,
                scratch.state.pending_buffer,
                x,
                top_rows[1],
                bottom_rows[1],
                y_weights[1],
            ) - 128;
            let cr = component_sample(
                scratch,
                2,
                scratch.state.pending_buffer,
                x,
                top_rows[2],
                bottom_rows[2],
                y_weights[2],
            ) - 128;
            let target = local_y * stride + x * 3;
            write_rgb(scratch, target, y, cb, cr);
        }
    }
    scratch.state.output_y = row_start;
    scratch.state.output_height = height;
    Ok(())
}

#[unsafe(no_mangle)]
pub extern "C" fn jpeg_decoder_start(
    input_pointer: u32,
    input_length: u32,
    x_map_pointer: u32,
    x_map_length: u32,
    planes_pointer: u32,
    planes_length: u32,
    output_pointer: u32,
    output_length: u32,
    final_window: u32,
    width: u32,
    height: u32,
    maximum_horizontal_sampling: u32,
    maximum_vertical_sampling: u32,
    mcus_per_line: u32,
    mcus_per_column: u32,
    restart_interval: u32,
    tolerant_decoding: u32,
    block_size: u32,
    coefficient_rows: u32,
) -> u32 {
    let scratch = scratch();
    let pointer = input_pointer as usize;
    let length = input_length as usize;
    let memory_bytes = core::arch::wasm32::memory_size(0) * PAGE_BYTES;
    let scratch_start = SCRATCH.0.get() as usize;
    let Some(scratch_end) = scratch_start.checked_add(core::mem::size_of::<Scratch>()) else {
        return ERROR_ARITHMETIC;
    };
    let Some(input_end) = pointer.checked_add(length) else {
        return ERROR_ARITHMETIC;
    };
    let map_pointer = x_map_pointer as usize;
    let map_length = x_map_length as usize;
    let Some(map_end) = map_pointer.checked_add(map_length) else {
        return ERROR_ARITHMETIC;
    };
    let map_width = if sampling(scratch) == Sampling::Mapped {
        width as usize
    } else {
        0
    };
    let Some(map_entries) = map_width.checked_mul(COMPONENTS) else {
        return ERROR_ARITHMETIC;
    };
    let Some(left_bytes) = map_entries.checked_mul(4) else {
        return ERROR_ARITHMETIC;
    };
    let Some(right_bytes) = map_entries.checked_mul(4) else {
        return ERROR_ARITHMETIC;
    };
    let Some(weight_bytes) = map_entries.checked_mul(2) else {
        return ERROR_ARITHMETIC;
    };
    let Some(required_map_bytes) = left_bytes
        .checked_add(right_bytes)
        .and_then(|value| value.checked_add(weight_bytes))
    else {
        return ERROR_ARITHMETIC;
    };
    let x_left_pointer = map_pointer;
    let x_right_pointer = x_left_pointer + left_bytes;
    let x_weights_pointer = x_right_pointer + right_bytes;
    let planes_pointer = planes_pointer as usize;
    let planes_length = planes_length as usize;
    let output_pointer = output_pointer as usize;
    let output_length = output_length as usize;
    let Some(planes_end) = planes_pointer.checked_add(planes_length) else {
        return ERROR_ARITHMETIC;
    };
    let Some(output_end) = output_pointer.checked_add(output_length) else {
        return ERROR_ARITHMETIC;
    };
    if length == 0
        || pointer < scratch_end
        || input_end > memory_bytes
        || map_pointer < input_end
        || map_pointer & 3 != 0
        || map_length < required_map_bytes
        || map_end > memory_bytes
        || planes_pointer < map_end
        || planes_end > memory_bytes
        || output_pointer < planes_end
        || output_end > memory_bytes
        || final_window > 1
        || width == 0
        || height == 0
        || maximum_horizontal_sampling == 0
        || maximum_vertical_sampling == 0
        || maximum_horizontal_sampling > 4
        || maximum_vertical_sampling > 4
        || mcus_per_line == 0
        || mcus_per_column == 0
        || coefficient_rows > 2
        || (coefficient_rows != 0 && ((pointer | length) & 1 != 0 || length > isize::MAX as usize))
        || tolerant_decoding > 1
    {
        return ERROR_CONFIGURATION;
    }

    if !matches!(block_size, 2 | 4 | 8)
        || width.div_ceil(maximum_horizontal_sampling * block_size) != mcus_per_line
        || height.div_ceil(maximum_vertical_sampling * block_size) != mcus_per_column
        || u32::from(*scratch.horizontal_sampling.iter().max().unwrap_or(&0))
            != maximum_horizontal_sampling
        || u32::from(*scratch.vertical_sampling.iter().max().unwrap_or(&0))
            != maximum_vertical_sampling
    {
        return ERROR_CONFIGURATION;
    }
    let block_size = block_size as usize;
    let mut plane_bytes = 0usize;
    let mut plane_offsets = [0usize; COMPONENTS];
    let mut plane_widths = [0usize; COMPONENTS];
    let mut plane_core_heights = [0usize; COMPONENTS];
    for component in 0..COMPONENTS {
        let horizontal = usize::from(scratch.horizontal_sampling[component]);
        let vertical = usize::from(scratch.vertical_sampling[component]);
        if horizontal == 0
            || vertical == 0
            || horizontal > maximum_horizontal_sampling as usize
            || vertical > maximum_vertical_sampling as usize
        {
            return ERROR_CONFIGURATION;
        }
        let Some(plane_width) = (mcus_per_line as usize)
            .checked_mul(horizontal)
            .and_then(|value| value.checked_mul(block_size))
        else {
            return ERROR_ARITHMETIC;
        };
        let plane_core_height = vertical * block_size;
        let Some(bytes) = plane_width.checked_mul(plane_core_height + 2) else {
            return ERROR_ARITHMETIC;
        };
        plane_offsets[component] = plane_bytes;
        plane_widths[component] = plane_width;
        plane_core_heights[component] = plane_core_height;
        let Some(next_bytes) = plane_bytes.checked_add(bytes) else {
            return ERROR_ARITHMETIC;
        };
        plane_bytes = next_bytes;
    }
    let Some(output_stride) = (width as usize).checked_mul(3) else {
        return ERROR_ARITHMETIC;
    };
    let Some(maximum_output) = output_stride
        .checked_mul(maximum_vertical_sampling as usize)
        .and_then(|value| value.checked_mul(block_size))
    else {
        return ERROR_ARITHMETIC;
    };
    if plane_bytes > PLANE_CAPACITY || maximum_output > OUTPUT_CAPACITY {
        return ERROR_CAPACITY;
    }
    let Some(required_plane_bytes) = plane_bytes.checked_mul(2) else {
        return ERROR_ARITHMETIC;
    };
    if planes_length < required_plane_bytes || output_length < maximum_output {
        return ERROR_CAPACITY;
    }

    for component in 0..COMPONENTS {
        let horizontal = usize::from(scratch.horizontal_sampling[component]);
        let component_width = plane_widths[component];
        for x in 0..map_width {
            let position =
                ((x as f64 + 0.5) * horizontal as f64) / maximum_horizontal_sampling as f64 - 0.5;
            let left = if position < 0.0 {
                -1
            } else {
                position as isize
            };
            let index = component * width as usize + x;
            let (left_value, right_value, weight_value) = if left < 0 {
                (0, 0, 0)
            } else if left as usize >= component_width - 1 {
                (
                    (component_width - 1) as u32,
                    (component_width - 1) as u32,
                    0,
                )
            } else {
                (
                    left as u32,
                    left as u32 + 1,
                    rounded_weight(position - left as f64) as u16,
                )
            };
            // SAFETY: the map ranges were checked above and index is bounded by
            // COMPONENTS * width.
            unsafe {
                *((x_left_pointer + index * 4) as *mut u32) = left_value;
                *((x_right_pointer + index * 4) as *mut u32) = right_value;
                *((x_weights_pointer + index * 2) as *mut u16) = weight_value;
            }
        }
    }

    if coefficient_rows == 0 {
        for c in 0..COMPONENTS {
            if let Err(status) =
                prepare_table(scratch, c, false).and_then(|()| prepare_table(scratch, c, true))
            {
                return status;
            }
        }
    }
    scratch.scan = progressive::Scan::empty();
    scratch.state = DecoderState {
        input_pointer: pointer,
        input_length: length,
        input_offset: if coefficient_rows != 0 { length } else { 0 },
        coefficient_stride: match coefficient_rows {
            0 => 0,          // compressed baseline stream
            1 => BLOCK,      // full progressive blocks, possibly rendered at a smaller scale
            _ => block_size, // compact progressive blocks
        },
        input_capacity: length,
        final_window: final_window != 0,
        // Each block has at most 64 symbols of 16 bits plus 16 amplitude
        // bits each. Byte stuffing can double that length. Allow lookahead.
        maximum_mcu_bytes: (0..COMPONENTS)
            .map(|c| {
                usize::from(scratch.horizontal_sampling[c])
                    * usize::from(scratch.vertical_sampling[c])
                    * 512
            })
            .sum::<usize>()
            + 2,
        bits: 0,
        bit_count: 0,
        width: width as usize,
        height: height as usize,
        maximum_vertical_sampling: maximum_vertical_sampling as usize,
        block_size,
        crop: None,
        mcus_per_line: mcus_per_line as usize,
        mcus_per_column: mcus_per_column as usize,
        restart_interval: restart_interval as usize,
        next_restart_mcu: restart_interval as usize,
        decoded_mcus: 0,
        restart_index: 0,
        tolerant_decoding: tolerant_decoding != 0,
        entropy_ended: false,
        unexpected_restart: 0,
        predictors: [0; COMPONENTS],
        plane_offsets,
        plane_widths,
        plane_core_heights,
        pending_buffer: 0,
        current_buffer: 1,
        pending_row: 0,
        next_row: 0,
        output_y: 0,
        output_height: 0,
        output_stride,
        x_left_pointer,
        x_right_pointer,
        x_weights_pointer,
        planes_pointer,
        plane_buffer_bytes: plane_bytes,
        output_pointer,
        output_capacity: output_length,
        pending: false,
        initialized: true,
        finished: false,
    };
    STATUS_OK
}

// A 4:4:4 MCU is one block per component. Cropping it needs no
// neighboring chroma samples. Start at a row-aligned restart if available.
#[unsafe(no_mangle)]
pub extern "C" fn jpeg_decoder_crop_444(
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    initial_mcu: u32,
    restart_index: u32,
) -> u32 {
    let scratch = scratch();
    let state = &mut scratch.state;
    let first_mcu = initial_mcu as usize;
    let (Some(end_x), Some(end_y)) = (x.checked_add(width), y.checked_add(height)) else {
        return ERROR_CONFIGURATION;
    };
    if !state.initialized
        || state.next_row != 0
        || state.decoded_mcus != 0
        || state.coefficient_stride != 0
        || width == 0
        || height == 0
        || end_x as usize > state.width
        || end_y as usize > state.height
        || scratch.horizontal_sampling != [1, 1, 1]
        || scratch.vertical_sampling != [1, 1, 1]
        || !first_mcu.is_multiple_of(state.mcus_per_line)
        || restart_index > 8
        || (first_mcu != 0
            && (state.restart_interval == 0 || !first_mcu.is_multiple_of(state.restart_interval)))
        || first_mcu / state.mcus_per_line > y as usize / state.block_size
    {
        return ERROR_CONFIGURATION;
    }
    state.crop = Some(Crop444 {
        x: x as usize,
        y: y as usize,
        end_y: end_y as usize,
        first_column: x as usize / state.block_size,
        last_column: (end_x as usize - 1) / state.block_size,
    });
    state.decoded_mcus = first_mcu;
    state.next_row = first_mcu / state.mcus_per_line;
    state.next_restart_mcu = first_mcu.saturating_add(state.restart_interval);
    state.restart_index = restart_index as u8;
    state.output_stride = width as usize * 3;
    STATUS_OK
}

#[unsafe(no_mangle)]
pub extern "C" fn jpeg_decoder_next() -> u32 {
    let scratch = scratch();
    if !scratch.state.initialized {
        return ERROR_CONFIGURATION;
    }
    if scratch.state.finished {
        return STATUS_DONE;
    }
    loop {
        if scratch.state.next_row < scratch.state.mcus_per_column {
            let row = scratch.state.next_row;
            let current = scratch.state.current_buffer;
            let result = if scratch.state.coefficient_stride != 0 {
                progressive::reconstruct(scratch, current)
            } else {
                decode_mcu_row(scratch, row, current)
            };
            if let Err(status) = result {
                return status;
            }
            if !scratch.state.pending {
                replicate_top(scratch, current);
                scratch.state.pending = true;
                scratch.state.pending_buffer = current;
                scratch.state.current_buffer = 1 - current;
                scratch.state.pending_row = row;
                continue;
            }
            link_rows(scratch);
            if let Err(status) = render_pending(scratch) {
                return status;
            }
            let previous_pending = scratch.state.pending_buffer;
            scratch.state.pending_buffer = scratch.state.current_buffer;
            scratch.state.current_buffer = previous_pending;
            scratch.state.pending_row = row;
            if scratch.state.output_height == 0 {
                continue;
            }
            return STATUS_OK;
        }
        if scratch.state.pending {
            if scratch.state.coefficient_stride == 0 {
                if let Err(status) = finish_entropy(scratch) {
                    return status;
                }
            }
            let pending = scratch.state.pending_buffer;
            replicate_bottom(scratch, pending);
            if let Err(status) = render_pending(scratch) {
                return status;
            }
            scratch.state.pending = false;
            scratch.state.finished = true;
            return STATUS_OK;
        }
        scratch.state.finished = true;
        return STATUS_DONE;
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn jpeg_decoder_consumed() -> u32 {
    scratch().state.input_offset as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn jpeg_decoder_refill(length: u32, final_window: u32) -> u32 {
    let state = &mut scratch().state;
    let valid = length as usize;
    if !state.initialized
        || state.final_window
        || final_window > 1
        || valid > state.input_capacity
        || (state.coefficient_stride != 0 && valid != state.input_capacity)
        || valid <= state.input_length - state.input_offset
    {
        return ERROR_CONFIGURATION;
    }
    state.input_offset = 0;
    state.input_length = valid;
    state.final_window = final_window != 0;
    STATUS_OK
}

#[unsafe(no_mangle)]
pub extern "C" fn jpeg_decoder_output_y() -> u32 {
    scratch().state.output_y as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn jpeg_decoder_output_height() -> u32 {
    scratch().state.output_height as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn jpeg_decoder_output_stride() -> u32 {
    scratch().state.output_stride as u32
}
