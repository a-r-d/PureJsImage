import { describe, expect, it } from 'vitest'

import { inspectAv1Bitstream, parseAv1Obus, readAv1Leb128 } from '../src/codecs/av1.ts'
import { Av1CoefficientDecoder } from '../src/codecs/av1-coeff.ts'
import { Av1CoefficientEncoder, loadEncoderCdfs } from '../src/codecs/av1-coeff-encode.ts'
import { Av1SymbolDecoder } from '../src/codecs/av1-symbol.ts'
import { Av1SymbolEncoder } from '../src/codecs/av1-symbol-encode.ts'

describe('AV1 tile arithmetic decoder', () => {
  it('refills across word boundaries without counting lookahead as consumed bits', () => {
    for (let length = 1; length <= 32; length += 1) {
      const encoder = new Av1SymbolEncoder()
      const cdf = Uint16Array.of(80, 8192, 32768, 0)
      const initial = cdf.slice()
      for (let i = 0; i < length; i += 1) {
        encoder.writeSymbol(cdf, i % 3)
        encoder.writeBoolean(i & 1)
      }
      const bytes = encoder.finish()
      const decoder = new Av1SymbolDecoder(bytes, true)
      expect(decoder.bitPosition).toBe(Math.min(15, bytes.length * 8))
      for (let i = 0; i < length; i += 1) {
        expect(decoder.readSymbol(initial)).toBe(i % 3)
        expect(decoder.readBoolean()).toBe(i & 1)
      }
      expect(initial).toEqual(cdf)
      expect(decoder.bitPosition).toBe(bytes.length * 8)
      decoder.finish()
    }
  })

  it('keeps coefficient contexts synchronized across DC-only and sparse transforms', async () => {
    for (const context of [0, 1, 2, 3] as const) {
      const bits = new Av1SymbolEncoder()
      const writer = new Av1CoefficientEncoder(bits, await loadEncoderCdfs(context))
      const blocks = []
      for (const width of [4, 8, 16, 32] as const) {
        for (const plane of [0, 1, 2] as const) {
          for (const dc of [1, -3, 14, -15, 63, -257]) {
            const coefficients = new Int32Array(width * width)
            coefficients[0] = dc
            const row = dc < 0 ? width - 1 : 0
            if (row) coefficients[row * width + 1] = dc + 2
            const expected = writer.write(plane, width, width, 0, coefficients, plane)
            blocks.push({ plane, width, expected, rows: row + 1 })
          }
        }
      }
      const symbols = new Av1SymbolDecoder(bits.finish(), true)
      const reader = new Av1CoefficientDecoder(symbols, context)
      const scratch = new Int32Array(32 * 32)
      for (const { plane, width, expected, rows } of blocks) {
        scratch.fill(0)
        const result = reader.read(plane, width, width, 0, plane, Math.log2(width) - 2, scratch)
        expect(result.activeRows).toBe(rows)
        expect(result.dcCategory).toBe(expected.dcCategory)
        expect(result.levelContext).toBe(expected.levelContext)
        expect(result.eob).toBe(expected.eob)
        expect(expected.coefficients.every((value, index) => value === scratch[index])).toBe(true)
      }
      symbols.finish()
    }
  })

  it('rejects over-read even when the last refill contains padding', () => {
    const decoder = new Av1SymbolDecoder(Uint8Array.of(128), false)
    decoder.readLiteral(32)
    expect(decoder.bitPosition).toBe(8)
    expect(() => decoder.finish()).toThrow('over-read')
  })
})

class BitWriter {
  readonly #bits: number[] = []

  bit(value: number | boolean): void {
    this.#bits.push(value ? 1 : 0)
  }

  bits(value: number, count: number): void {
    for (let shift = count - 1; shift >= 0; shift -= 1) this.bit((value >>> shift) & 1)
  }

  finish(): Uint8Array {
    const output = new Uint8Array(Math.ceil(this.#bits.length / 8))
    for (const [index, bit] of this.#bits.entries()) {
      const byteIndex = index >>> 3
      if (bit === 1) output[byteIndex] = (output[byteIndex] ?? 0) | (1 << (7 - (index & 7)))
    }
    return output
  }
}

const reducedSequenceHeader = (): Uint8Array => {
  const writer = new BitWriter()
  writer.bits(0, 3) // profile
  writer.bit(true) // still_picture
  writer.bit(true) // reduced_still_picture_header
  writer.bits(0, 5) // level
  writer.bits(3, 4) // frame_width_bits_minus_1
  writer.bits(3, 4) // frame_height_bits_minus_1
  writer.bits(15, 4) // max_frame_width_minus_1
  writer.bits(7, 4) // max_frame_height_minus_1
  writer.bit(false) // use_128x128_superblock
  writer.bit(true) // enable_filter_intra
  writer.bit(true) // enable_intra_edge_filter
  writer.bit(false) // enable_superres
  writer.bit(true) // enable_cdef
  writer.bit(true) // enable_restoration
  writer.bit(false) // high_bitdepth
  writer.bit(false) // monochrome
  writer.bit(false) // color_description_present
  writer.bit(true) // color_range
  writer.bits(0, 2) // chroma_sample_position
  writer.bit(false) // separate_uv_delta_q
  writer.bit(false) // film_grain_params_present
  writer.bit(true) // trailing_one_bit
  return writer.finish()
}

const sequenceObu = (): Uint8Array => {
  const sequence = reducedSequenceHeader()
  return Uint8Array.of(0x0a, sequence.byteLength, ...sequence)
}

describe('AV1 low-overhead bitstreams', () => {
  it('parses a reduced still-picture sequence header', () => {
    const inspection = inspectAv1Bitstream(sequenceObu())

    expect(inspection.obus).toHaveLength(1)
    expect(inspection.sequence).toMatchObject({
      profile: 0,
      stillPicture: true,
      reducedStillPictureHeader: true,
      maxFrameWidth: 16,
      maxFrameHeight: 8,
      bitDepth: 8,
      monochrome: false,
      chromaSubsampling: '420',
      fullRange: true,
    })
  })

  it('accepts non-canonical LEB128 and rejects values beyond 32 bits', () => {
    expect(readAv1Leb128(Uint8Array.of(0x81, 0x00), 0)).toEqual({ value: 1, bytes: 2 })
    expect(() => readAv1Leb128(Uint8Array.of(0x80, 0x80, 0x80, 0x80, 0x10), 0)).toThrow(
      /exceeds 32 bits/,
    )
  })

  it('requires explicit OBU sizes and validates reserved fields', () => {
    expect(() => parseAv1Obus(Uint8Array.of(0x08))).toThrow(/explicit size field/)
    expect(() => parseAv1Obus(Uint8Array.of(0x8a, 0x00))).toThrow(/forbidden bit/)
    expect(() => parseAv1Obus(Uint8Array.of(0x0b, 0x00))).toThrow(/reserved bit/)
    expect(() => parseAv1Obus(Uint8Array.of(0x0e))).toThrow(/extension is truncated/)
    expect(() => parseAv1Obus(Uint8Array.of(0x0e, 0x01, 0x00))).toThrow(/extension reserved bits/)
  })

  it('requires exactly one sequence header and strict trailing bits', () => {
    expect(() => inspectAv1Bitstream(Uint8Array.of(0x12, 0x00))).toThrow(
      /exactly one sequence header/,
    )
    const duplicate = sequenceObu()
    expect(() => inspectAv1Bitstream(Uint8Array.of(...duplicate, ...duplicate))).toThrow(/found 2/)
    const invalidTrailing = sequenceObu()
    invalidTrailing[invalidTrailing.length - 1] = 0
    expect(() => inspectAv1Bitstream(invalidTrailing)).toThrow(/trailing one bit/)
  })
})
