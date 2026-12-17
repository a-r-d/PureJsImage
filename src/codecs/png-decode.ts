import type {
  DecodeRequest,
  DecoderOptions,
  ImageAnimationDecoder,
  ImageDecoder,
} from '../codec.ts'
import type { PixelColorSemantics } from '../color.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../errors.ts'
import { type ImageLimits, validateAnimationPixels } from '../limits.ts'
import { renderSrgb } from '../pipeline-color.ts'
import { type PixelBlock, type PixelFormat, resumePixelBlocks } from '../pixel.ts'
import { type ImageSource, readExactly, stableSourceBuffers } from '../source.ts'
import { updateCrc32 } from './crc32.ts'
import {
  ColorManagedDecoder,
  ColorManagedDecoder16,
  createNclxSrgbTransform,
  createPngColorTransform,
  createPngGrayTransform,
  createPngGrayTransform16,
  type DeepColorTransform,
  GrayColorManagedDecoder,
  parseGrayIccAsRgbTransform,
  parseGrayIccTransform16,
  parseRgbIccTransform16,
} from './icc.ts'
import type { PngAcceleration, PngColorType, PngInflater, PngRegion } from './png.ts'
import { bytesPerPixel, decodeBlockRows, paeth, scanlineBlockRows } from './png-common.ts'
import { inflateWebPng } from './png-inflate.ts'
import { defaultDecoding, type PngDecoding } from './png-input.ts'
import {
  type ChunkRange,
  isGrayProfile,
  type PngDescription,
  parsePng,
  sourceReadSize,
} from './png-metadata.ts'
import { getPaethOffsets, paethByte } from './png-paeth.ts'

const idatType = Uint8Array.of(73, 68, 65, 84)
interface Adam7Pass {
  readonly startX: number
  readonly startY: number
  readonly stepX: number
  readonly stepY: number
}

interface Adam7RuntimePass extends Adam7Pass {
  readonly width: number
  readonly height: number
  readonly rowBytes: number
}

const adam7Passes: readonly Adam7Pass[] = Object.freeze([
  { startX: 0, startY: 0, stepX: 8, stepY: 8 },
  { startX: 4, startY: 0, stepX: 8, stepY: 8 },
  { startX: 0, startY: 4, stepX: 4, stepY: 8 },
  { startX: 2, startY: 0, stepX: 4, stepY: 4 },
  { startX: 0, startY: 2, stepX: 2, stepY: 4 },
  { startX: 1, startY: 0, stepX: 2, stepY: 2 },
  { startX: 0, startY: 1, stepX: 1, stepY: 2 },
])

const channelsForColorType = (colorType: PngColorType): number => {
  if (colorType === 0 || colorType === 3) return 1
  if (colorType === 2) return 3
  if (colorType === 4) return 2
  return 4
}

const grayOnly = (description: PngDescription) =>
  description.colorType === 0 && !description.hasAlpha

const outputFormat = ({ bitDepth, colorType, hasAlpha }: PngDescription): PixelFormat => {
  const deep = bitDepth === 16
  if (hasAlpha) return deep ? 'rgba16' : 'rgba8'
  if (colorType === 0) return deep ? 'gray16' : 'gray8'
  return deep ? 'rgb16' : 'rgb8'
}

const pngRenderingIntents = ['perceptual', 'relative', 'saturation', 'absolute'] as const

const pngRenderingIntent = (value: number): (typeof pngRenderingIntents)[number] => {
  const intent = pngRenderingIntents[value]
  if (intent === undefined) throw invalidInput('PNG sRGB rendering intent is invalid')
  return intent
}

const pngColorSemantics = (description: PngDescription): PixelColorSemantics => {
  const signal = description.colorSignal
  const common = {
    family: grayOnly(description) ? ('gray' as const) : ('rgb' as const),
    matrix: 'identity' as const,
    range: 'full' as const,
    alpha: description.hasAlpha ? ('straight' as const) : ('none' as const),
  }
  if (signal.kind === 'icc') {
    return Object.freeze({
      ...common,
      primaries: 'source-profile',
      transfer: Object.freeze({ kind: 'source-profile' as const }),
      provenance: 'icc',
      // This decoder emits unconverted samples; ColorManagedDecoder reports converted ones.
      icc: Object.freeze({ relevance: 'emitted-pixels' as const }),
    })
  }
  if (signal.kind === 'srgb') {
    return Object.freeze({
      ...common,
      primaries: 'srgb',
      transfer: Object.freeze({ kind: 'srgb' as const }),
      provenance: 'container-signaled',
      renderingIntent: pngRenderingIntent(signal.intent),
    })
  }
  if (signal.kind === 'gamma') {
    return Object.freeze({
      ...common,
      primaries: 'unspecified',
      transfer: Object.freeze({ kind: 'gamma' as const, exponent: 100_000 / signal.encoded }),
      provenance: 'container-signaled',
    })
  }
  if (signal.kind === 'chromaticities') {
    // cHRM specifies coordinates only. Without gAMA the transfer curve is unknown.
    const c = signal.value
    const point = (x: number, y: number) => Object.freeze({ x, y })
    return Object.freeze({
      ...common,
      primaries: 'unspecified',
      chromaticities: Object.freeze({
        whitePoint: point(c.whiteX, c.whiteY),
        primaries: Object.freeze([
          point(c.redX, c.redY),
          point(c.greenX, c.greenY),
          point(c.blueX, c.blueY),
        ] as const),
      }),
      transfer:
        description.gamma === undefined
          ? Object.freeze({ kind: 'unspecified' as const })
          : Object.freeze({ kind: 'gamma' as const, exponent: 1 / description.gamma }),
      provenance: 'container-signaled',
    })
  }
  if (signal.kind === 'unspecified') {
    return Object.freeze({
      ...common,
      primaries: 'unspecified',
      transfer: Object.freeze({ kind: 'unspecified' as const }),
      provenance: 'unspecified',
    })
  }
  // parsePng has already validated the supported full-range cICP combinations.
  return Object.freeze({
    ...common,
    primaries: signal.value[0] === 1 ? 'srgb' : 'display-p3',
    transfer:
      signal.value[1] === 8
        ? Object.freeze({ kind: 'linear' as const })
        : Object.freeze({ kind: 'srgb' as const }),
    provenance: 'container-signaled',
  })
}

const readCompressedChunks = async function* (
  source: ImageSource,
  chunks: readonly ChunkRange[],
  reuseInput: boolean,
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const stable = stableSourceBuffers in source && source[stableSourceBuffers] === true
  let scratch: Uint8Array<ArrayBuffer> | undefined
  for (const chunk of chunks) {
    let crc = chunk.crcSeed ?? updateCrc32(0xffffffff, idatType)
    let position = 0
    while (position < chunk.length) {
      const data = await readExactly(
        source,
        chunk.offset + position,
        Math.min(sourceReadSize, chunk.length - position),
      )
      // Concurrent reads may invalidate a custom source's previous view. Check the CRC on
      // the same bytes the inflater will receive, including when shared memory backs the input.
      let bytes: Uint8Array<ArrayBuffer>
      if (!reuseInput) {
        // The web stream can retain its input after its write promise resolves.
        bytes = Uint8Array.from(data)
      } else if (stable && data.buffer instanceof ArrayBuffer) {
        bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      } else {
        // The Node adapter drains its write before advancing. A single bounded snapshot
        // protects caller-owned buffers across concurrent reads, mutations and transfers.
        if (!scratch || scratch.length < data.length) scratch = new Uint8Array(data.length)
        bytes = scratch.length === data.length ? scratch : scratch.subarray(0, data.length)
        bytes.set(data)
      }
      crc = updateCrc32(crc, bytes)
      position += bytes.byteLength
      yield bytes
    }
    if ((crc ^ 0xffffffff) >>> 0 !== chunk.expectedCrc) {
      throw invalidInput(
        chunk.crcSeed === undefined
          ? 'PNG IDAT checksum does not match its data'
          : 'APNG fdAT checksum does not match its data',
      )
    }
  }
}

// Consume the entire stream, including the inflater's zlib and IDAT checks,
// but pass only the declared scanlines to the TypeScript and WASM decoders.
const scanlineChunks = async function* (
  chunks: AsyncIterable<Uint8Array>,
  remaining: number,
  maxExtraInflatedBytes: number,
): AsyncGenerator<Uint8Array> {
  let extra = 0
  for await (const chunk of chunks) {
    const used = Math.min(remaining, chunk.byteLength)
    remaining -= used
    extra += chunk.byteLength - used
    if (extra > maxExtraInflatedBytes)
      throw limitExceeded(`PNG image data exceeds maxExtraInflatedBytes ${maxExtraInflatedBytes}`)
    if (used > 0) yield used === chunk.byteLength ? chunk : chunk.subarray(0, used)
  }
}

// Masking the high bits prevents carries across lanes. Restore the high
// bits modulo 256 using parity, including the carry from the low seven bits.
const addBytes = (a: number, b: number): number =>
  ((a & 0x7f7f7f7f) + (b & 0x7f7f7f7f)) ^ ((a ^ b) & 0x80808080)

const unfilterSub4 = (pixels: DataView): void => {
  let left = pixels.getUint32(0, true)
  for (let offset = 4; offset < pixels.byteLength; offset += 4) {
    const delta = pixels.getUint32(offset, true)
    left = addBytes(left, delta)
    pixels.setUint32(offset, left, true)
  }
}

const unfilterUp = (
  scanline: Uint8Array,
  previous: Uint8Array,
  currentWords?: DataView,
  previousWords?: DataView,
): void => {
  let index = 0
  if (currentWords && previousWords) {
    for (; index + 4 <= previous.length; index += 4) {
      const sum = addBytes(
        currentWords.getUint32(index, true),
        previousWords.getUint32(index, true),
      )
      currentWords.setUint32(index, sum, true)
    }
  }
  for (; index < previous.byteLength; index += 1) {
    scanline[index + 1] = ((scanline[index + 1] ?? 0) + (previous[index] ?? 0)) & 0xff
  }
}

const unfilter = (
  scanline: Uint8Array,
  previous: Uint8Array,
  filterBytesPerPixel: number,
  currentWords?: DataView,
  previousWords?: DataView,
): void => {
  const filterType = scanline[0]
  if (filterType === undefined || filterType > 4)
    throw invalidInput(`PNG filter ${filterType ?? -1} is invalid`)
  if (filterType === 0) return
  if (filterType === 1 && filterBytesPerPixel === 4) {
    const pixels =
      currentWords ?? new DataView(scanline.buffer, scanline.byteOffset + 1, previous.byteLength)
    unfilterSub4(pixels)
    return
  }
  if (filterType === 1) {
    for (let index = filterBytesPerPixel; index < previous.byteLength; index += 1) {
      scanline[index + 1] =
        ((scanline[index + 1] ?? 0) + (scanline[index + 1 - filterBytesPerPixel] ?? 0)) & 0xff
    }
    return
  }
  if (filterType === 2) {
    unfilterUp(scanline, previous, currentWords, previousWords)
    return
  }
  for (let index = 0; index < filterBytesPerPixel; index += 1) {
    const encoded = scanline[index + 1] ?? 0
    const up = previous[index] ?? 0
    scanline[index + 1] = filterType === 3 ? (encoded + (up >>> 1)) & 0xff : (encoded + up) & 0xff
  }
  if (filterType === 3) {
    for (let index = filterBytesPerPixel; index < previous.byteLength; index += 1) {
      const left = scanline[index + 1 - filterBytesPerPixel] ?? 0
      const up = previous[index] ?? 0
      scanline[index + 1] = ((scanline[index + 1] ?? 0) + ((left + up) >>> 1)) & 0xff
    }
    return
  }
  // Interleave independent RGB and RGBA histories. The first pixel was
  // reconstructed above. Keep the scalar predictor for short rows and Adam7.
  if (currentWords && previous.length >= 192) {
    if (filterBytesPerPixel === 3) {
      const table = getPaethOffsets()
      let left0 = scanline[1] ?? 0
      let corner0 = previous[0] ?? 0
      let left1 = scanline[2] ?? 0
      let corner1 = previous[1] ?? 0
      let left2 = scanline[3] ?? 0
      let corner2 = previous[2] ?? 0
      for (let i = 3; i < previous.length; i += 3) {
        const up0 = previous[i] ?? 0
        const up1 = previous[i + 1] ?? 0
        const up2 = previous[i + 2] ?? 0
        left0 = ((scanline[i + 1] ?? 0) + paethByte(table, left0, up0, corner0)) & 255
        corner0 = up0
        scanline[i + 1] = left0
        left1 = ((scanline[i + 2] ?? 0) + paethByte(table, left1, up1, corner1)) & 255
        corner1 = up1
        scanline[i + 2] = left1
        left2 = ((scanline[i + 3] ?? 0) + paethByte(table, left2, up2, corner2)) & 255
        corner2 = up2
        scanline[i + 3] = left2
      }
      return
    }
    if (filterBytesPerPixel === 4) {
      const table = getPaethOffsets()
      let left0 = scanline[1] ?? 0
      let corner0 = previous[0] ?? 0
      let left1 = scanline[2] ?? 0
      let corner1 = previous[1] ?? 0
      let left2 = scanline[3] ?? 0
      let corner2 = previous[2] ?? 0
      let left3 = scanline[4] ?? 0
      let corner3 = previous[3] ?? 0
      for (let i = 4; i < previous.length; i += 4) {
        const up0 = previous[i] ?? 0
        const up1 = previous[i + 1] ?? 0
        const up2 = previous[i + 2] ?? 0
        const up3 = previous[i + 3] ?? 0
        left0 = ((scanline[i + 1] ?? 0) + paethByte(table, left0, up0, corner0)) & 255
        corner0 = up0
        scanline[i + 1] = left0
        left1 = ((scanline[i + 2] ?? 0) + paethByte(table, left1, up1, corner1)) & 255
        corner1 = up1
        scanline[i + 2] = left1
        left2 = ((scanline[i + 3] ?? 0) + paethByte(table, left2, up2, corner2)) & 255
        corner2 = up2
        scanline[i + 3] = left2
        left3 = ((scanline[i + 4] ?? 0) + paethByte(table, left3, up3, corner3)) & 255
        corner3 = up3
        scanline[i + 4] = left3
      }
      return
    }
  }
  // Within a byte lane the previous iteration already has both left neighbors.
  for (let lane = 0; lane < filterBytesPerPixel; lane += 1) {
    let left = scanline[lane + 1] ?? 0
    let upperLeft = previous[lane] ?? 0
    for (
      let index = lane + filterBytesPerPixel;
      index < previous.length;
      index += filterBytesPerPixel
    ) {
      const up = previous[index] ?? 0
      const predictor =
        up === upperLeft ? left : left === upperLeft ? up : paeth(left, up, upperLeft)
      left = ((scanline[index + 1] ?? 0) + predictor) & 255
      scanline[index + 1] = left
      upperLeft = up
    }
  }
}

const sample = (row: Uint8Array, sampleIndex: number, bitDepth: number): number => {
  if (bitDepth === 16) {
    const offset = sampleIndex * 2
    const high = row[offset]
    const low = row[offset + 1]
    if (high === undefined || low === undefined)
      throw truncatedInput('PNG scanline sample is truncated')
    return high * 256 + low
  }
  if (bitDepth === 8) {
    const value = row[sampleIndex]
    if (value === undefined) throw truncatedInput('PNG scanline sample is truncated')
    return value
  }
  const bitOffset = sampleIndex * bitDepth
  const packed = row[Math.floor(bitOffset / 8)]
  if (packed === undefined) throw truncatedInput('PNG packed scanline sample is truncated')
  return (packed >>> (8 - bitDepth - (bitOffset % 8))) & ((1 << bitDepth) - 1)
}

const sampleToByte = (value: number, bitDepth: number): number => {
  if (bitDepth === 16) return value >>> 8
  if (bitDepth === 8) return value
  return Math.round((value * 255) / ((1 << bitDepth) - 1))
}

const writeSample = (
  row: Uint8Array,
  sampleIndex: number,
  bitDepth: number,
  value: number,
): void => {
  if (bitDepth === 16) {
    const offset = sampleIndex * 2
    row[offset] = value >>> 8
    row[offset + 1] = value & 0xff
    return
  }
  if (bitDepth === 8) {
    row[sampleIndex] = value
    return
  }
  const bitOffset = sampleIndex * bitDepth
  const byteOffset = Math.floor(bitOffset / 8)
  const shift = 8 - bitDepth - (bitOffset % 8)
  const mask = ((1 << bitDepth) - 1) << shift
  row[byteOffset] = ((row[byteOffset] ?? 0) & ~mask) | (value << shift)
}

const passLength = (size: number, start: number, step: number): number =>
  start >= size ? 0 : Math.floor((size - start + step - 1) / step)

const adam7RuntimePasses = (
  width: number,
  height: number,
  bitsPerPixel: number,
): readonly Adam7RuntimePass[] => {
  const passes: Adam7RuntimePass[] = []
  for (const pass of adam7Passes) {
    const passWidth = passLength(width, pass.startX, pass.stepX)
    const passHeight = passLength(height, pass.startY, pass.stepY)
    if (passWidth === 0 || passHeight === 0) continue
    passes.push({
      ...pass,
      width: passWidth,
      height: passHeight,
      rowBytes: Math.ceil((passWidth * bitsPerPixel) / 8),
    })
  }
  return passes
}

const scatterAdam7Row = (
  passRow: Uint8Array,
  pass: Adam7RuntimePass,
  description: PngDescription,
  cropX: number,
  cropWidth: number,
  output: Uint8Array,
): void => {
  const channels = channelsForColorType(description.colorType)
  const cropEnd = cropX + cropWidth
  for (let passX = 0; passX < pass.width; passX += 1) {
    const sourceX = pass.startX + passX * pass.stepX
    if (sourceX < cropX || sourceX >= cropEnd) continue
    const outputX = sourceX - cropX
    for (let channel = 0; channel < channels; channel += 1) {
      writeSample(
        output,
        outputX * channels + channel,
        description.bitDepth,
        sample(passRow, passX * channels + channel, description.bitDepth),
      )
    }
  }
}

const uint16 = (data: Uint8Array, offset: number): number => {
  const high = data[offset]
  const low = data[offset + 1]
  if (high === undefined || low === undefined)
    throw invalidInput('PNG transparency data is truncated')
  return high * 256 + low
}

// RGB occupies the low 24 bits so adjacent colors can be joined without
// masking off alpha. Recovery, if enabled, has already padded the palette.
const packedPalette = ({
  colorType,
  bitDepth,
  palette,
  transparency,
}: PngDescription): Uint32Array | undefined => {
  if (colorType !== 3 || bitDepth !== 8 || !palette) return undefined
  const colors = new Uint32Array(palette.length / 3)
  for (let i = 0; i < colors.length; i++) {
    const p = i * 3
    const alpha = transparency ? (transparency[i] ?? 255) : 0
    colors[i] =
      (palette[p] ?? 0) |
      ((palette[p + 1] ?? 0) << 8) |
      ((palette[p + 2] ?? 0) << 16) |
      (alpha << 24)
  }
  return colors
}

const expandPaletteRow = (
  row: Uint8Array,
  colors: Uint32Array,
  alpha: boolean,
  start: number,
  width: number,
  dest: DataView,
  offset: number,
): void => {
  const end = start + width
  let x = start
  if (!alpha) {
    // Four RGB pixels exactly fill three words. Never store a fourth
    // byte past a row. On failure restart at the group's first index
    // so the scalar check reports the first bad pixel in scan order.
    const count = colors.length
    for (; x + 4 <= end; x += 4, offset += 12) {
      const i = row[x] ?? 0
      const j = row[x + 1] ?? 0
      const k = row[x + 2] ?? 0
      const l = row[x + 3] ?? 0
      if (count < 256 && Math.max(i, j, k, l) >= count) break
      const a = colors[i] ?? 0
      const b = colors[j] ?? 0
      const c = colors[k] ?? 0
      const d = colors[l] ?? 0
      dest.setUint32(offset, a | (b << 24), true)
      dest.setUint32(offset + 4, (b >>> 8) | (c << 16), true)
      dest.setUint32(offset + 8, (c >>> 16) | (d << 8), true)
    }
  }
  for (; x < end; x++) {
    const index = row[x] ?? 0
    const color = colors[index]
    if (color === undefined) throw invalidInput(`PNG palette index ${index} is out of range`)
    if (alpha) {
      dest.setUint32(offset, color, true)
      offset += 4
    } else {
      dest.setUint16(offset, color, true)
      dest.setUint8(offset + 2, color >>> 16)
      offset += 3
    }
  }
}

const convertRow = (
  row: Uint8Array,
  description: PngDescription,
  cropX: number,
  width: number,
  output: Uint8Array,
  outputOffset: number,
): void => {
  const { bitDepth, colorType, palette, transparency } = description
  if (bitDepth === 16) {
    if (colorType === 0 && transparency === undefined) {
      output.set(row.subarray(cropX * 2, (cropX + width) * 2), outputOffset)
      return
    }
    if (colorType === 2 && transparency === undefined) {
      output.set(row.subarray(cropX * 6, (cropX + width) * 6), outputOffset)
      return
    }
    if (colorType === 6) {
      output.set(row.subarray(cropX * 8, (cropX + width) * 8), outputOffset)
      return
    }
    let nativeTarget = outputOffset
    for (let x = cropX; x < cropX + width; x += 1) {
      if (colorType === 0) {
        const source = x * 2
        const gray = uint16(row, source)
        output[nativeTarget++] = row[source] ?? 0
        output[nativeTarget++] = row[source + 1] ?? 0
        output[nativeTarget++] = row[source] ?? 0
        output[nativeTarget++] = row[source + 1] ?? 0
        output[nativeTarget++] = row[source] ?? 0
        output[nativeTarget++] = row[source + 1] ?? 0
        const transparent = gray === uint16(transparency ?? new Uint8Array(), 0)
        output[nativeTarget++] = transparent ? 0 : 0xff
        output[nativeTarget++] = transparent ? 0 : 0xff
        continue
      }
      if (colorType === 2) {
        const source = x * 6
        output.set(row.subarray(source, source + 6), nativeTarget)
        nativeTarget += 6
        const transparent =
          uint16(row, source) === uint16(transparency ?? new Uint8Array(), 0) &&
          uint16(row, source + 2) === uint16(transparency ?? new Uint8Array(), 2) &&
          uint16(row, source + 4) === uint16(transparency ?? new Uint8Array(), 4)
        output[nativeTarget++] = transparent ? 0 : 0xff
        output[nativeTarget++] = transparent ? 0 : 0xff
        continue
      }
      if (colorType === 4) {
        const source = x * 4
        output[nativeTarget++] = row[source] ?? 0
        output[nativeTarget++] = row[source + 1] ?? 0
        output[nativeTarget++] = row[source] ?? 0
        output[nativeTarget++] = row[source + 1] ?? 0
        output[nativeTarget++] = row[source] ?? 0
        output[nativeTarget++] = row[source + 1] ?? 0
        output[nativeTarget++] = row[source + 2] ?? 0
        output[nativeTarget++] = row[source + 3] ?? 0
      }
    }
    return
  }
  if (
    bitDepth === 8 &&
    transparency === undefined &&
    (colorType === 0 || colorType === 2 || colorType === 6)
  ) {
    const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : 4
    output.set(row.subarray(cropX * channels, (cropX + width) * channels), outputOffset)
    return
  }
  let target = outputOffset

  for (let x = cropX; x < cropX + width; x += 1) {
    if (colorType === 0) {
      const gray = sample(row, x, bitDepth)
      const byte = sampleToByte(gray, bitDepth)
      if (transparency === undefined) output[target++] = byte
      else {
        output[target++] = byte
        output[target++] = byte
        output[target++] = byte
        output[target++] = gray === uint16(transparency, 0) ? 0 : 255
      }
      continue
    }

    if (colorType === 2) {
      const source = x * 3
      const red = sample(row, source, bitDepth)
      const green = sample(row, source + 1, bitDepth)
      const blue = sample(row, source + 2, bitDepth)
      output[target++] = sampleToByte(red, bitDepth)
      output[target++] = sampleToByte(green, bitDepth)
      output[target++] = sampleToByte(blue, bitDepth)
      if (transparency !== undefined) {
        output[target++] =
          red === uint16(transparency, 0) &&
          green === uint16(transparency, 2) &&
          blue === uint16(transparency, 4)
            ? 0
            : 255
      }
      continue
    }

    if (colorType === 3) {
      const paletteIndex = sample(row, x, bitDepth)
      const paletteOffset = paletteIndex * 3
      const red = palette?.[paletteOffset]
      const green = palette?.[paletteOffset + 1]
      const blue = palette?.[paletteOffset + 2]
      if (red === undefined || green === undefined || blue === undefined)
        throw invalidInput(`PNG palette index ${paletteIndex} is out of range`)
      output[target++] = red
      output[target++] = green
      output[target++] = blue
      if (transparency !== undefined) output[target++] = transparency[paletteIndex] ?? 255
      continue
    }

    if (colorType === 4) {
      const source = x * 2
      const gray = sampleToByte(sample(row, source, bitDepth), bitDepth)
      output[target++] = gray
      output[target++] = gray
      output[target++] = gray
      output[target++] = sampleToByte(sample(row, source + 1, bitDepth), bitDepth)
      continue
    }

    const source = x * 4
    output[target++] = sampleToByte(sample(row, source, bitDepth), bitDepth)
    output[target++] = sampleToByte(sample(row, source + 1, bitDepth), bitDepth)
    output[target++] = sampleToByte(sample(row, source + 2, bitDepth), bitDepth)
    output[target++] = sampleToByte(sample(row, source + 3, bitDepth), bitDepth)
  }
}

const cropRegion = (width: number, height: number, request: DecodeRequest = {}): PngRegion => {
  const x = request.x ?? 0
  const y = request.y ?? 0
  const cropWidth = request.width ?? width - x
  const cropHeight = request.height ?? height - y
  for (const [name, value] of Object.entries({ x, y, width: cropWidth, height: cropHeight })) {
    const minimum = name === 'x' || name === 'y' ? 0 : 1
    if (!Number.isSafeInteger(value) || value < minimum)
      throw invalidInput(`Decode ${name} is invalid`)
  }
  if (x + cropWidth > width || y + cropHeight > height) {
    throw invalidInput(
      `Decode region ${x},${y} ${cropWidth}x${cropHeight} exceeds ${width}x${height}`,
    )
  }
  return { x, y, width: cropWidth, height: cropHeight }
}

class PngDecoder implements ImageDecoder {
  readonly expandedGrayMax?: number
  readonly width: number
  readonly height: number
  readonly pixelFormat: PixelFormat
  readonly colorSemantics: PixelColorSemantics
  readonly capabilities = Object.freeze({
    sequential: true,
    regionDecode: false,
    scaledDecode: false,
    progressive: false,
  })
  readonly #source: ImageSource
  readonly #description: PngDescription
  readonly #limits: ImageLimits
  readonly #maxExtraInflatedBytes: number
  readonly #inflate: PngInflater
  readonly #accelerations: readonly PngAcceleration[]

  constructor(
    source: ImageSource,
    description: PngDescription,
    limits: ImageLimits,
    accelerations: readonly PngAcceleration[],
    inflate: PngInflater | undefined,
    maxExtraInflatedBytes: number,
  ) {
    this.#source = source
    this.#description = description
    this.#limits = limits
    this.#maxExtraInflatedBytes = maxExtraInflatedBytes
    this.#inflate = inflate ?? inflateWebPng
    this.#accelerations = accelerations
    this.width = description.width
    this.height = description.height
    this.pixelFormat = outputFormat(description)
    // Packed gray expands to full-range bytes in both JS and accelerated decoders.
    if (this.pixelFormat === 'gray8' && description.bitDepth < 8)
      this.expandedGrayMax = 2 ** description.bitDepth - 1
    this.colorSemantics = pngColorSemantics(description)
  }

  #inflatedChunks(scanlineBytes: number): AsyncIterable<Uint8Array> {
    const chunks = this.#inflate(
      readCompressedChunks(this.#source, this.#description.idat, this.#inflate !== inflateWebPng),
      this.#limits.maxDecodedBytes,
    )
    return this.#maxExtraInflatedBytes > 0
      ? scanlineChunks(chunks, scanlineBytes, this.#maxExtraInflatedBytes)
      : chunks
  }

  async *decode(request: DecodeRequest = {}): AsyncGenerator<PixelBlock> {
    const region = cropRegion(this.width, this.height, request)
    const sourceChannels = channelsForColorType(this.#description.colorType)
    const bitsPerPixel = sourceChannels * this.#description.bitDepth
    const passes =
      this.#description.interlace === 1
        ? adam7RuntimePasses(this.width, this.height, bitsPerPixel)
        : undefined
    let inflatedBytes = 0n
    if (passes) {
      for (const pass of passes) inflatedBytes += BigInt(pass.rowBytes + 1) * BigInt(pass.height)
    } else {
      const rowBytes = Math.ceil((this.width * bitsPerPixel) / 8)
      inflatedBytes = BigInt(rowBytes + 1) * BigInt(this.height)
    }
    if (inflatedBytes > BigInt(this.#limits.maxDecodedBytes)) {
      throw limitExceeded(
        `PNG ${passes ? 'Adam7 ' : ''}scanlines require ${inflatedBytes} bytes; maxDecodedBytes is ${this.#limits.maxDecodedBytes}`,
      )
    }
    let firstOutputRow = 0
    for (const acceleration of this.#accelerations) {
      if (!acceleration.decode) continue
      let accelerated: AsyncIterable<PixelBlock> | undefined
      try {
        accelerated = await acceleration.decode({
          width: this.width,
          height: this.height,
          bitDepth: this.#description.bitDepth,
          colorType: this.#description.colorType,
          interlace: this.#description.interlace,
          frames: this.#description.frames,
          transparency: this.#description.transparency !== undefined,
          pixelFormat: this.pixelFormat,
          region,
          inflated: this.#inflatedChunks(Number(inflatedBytes)),
        })
      } catch {
        continue
      }
      if (!accelerated) continue

      const iterator = accelerated[Symbol.asyncIterator]()
      let finished = false
      try {
        while (true) {
          let result: IteratorResult<PixelBlock>
          try {
            result = await iterator.next()
          } catch {
            break
          }
          if (result.done) {
            finished = true
            return
          }
          const block = result.value
          firstOutputRow = Math.max(firstOutputRow, block.y + block.height)
          yield block
        }
      } finally {
        // Closing a partial render releases the inflater and the accelerator's kernel lease.
        if (!finished) {
          try {
            await iterator.return?.()
          } catch {}
        }
      }
      break
    }
    const chunks = this.#inflatedChunks(Number(inflatedBytes))
    const blocks = passes
      ? this.#decodeAdam7(region, bitsPerPixel, passes, chunks)
      : this.#decodeRows(region, bitsPerPixel, chunks)
    yield* firstOutputRow === 0 ? blocks : resumePixelBlocks(blocks, firstOutputRow)
  }

  async *#decodeRows(
    region: PngRegion,
    bitsPerPixel: number,
    chunks: AsyncIterable<Uint8Array>,
  ): AsyncGenerator<PixelBlock> {
    const rowBytes = Math.ceil((this.width * bitsPerPixel) / 8)
    const filterBytesPerPixel = Math.max(1, Math.ceil(bitsPerPixel / 8))
    const createRow = () => {
      const scanline = new Uint8Array(rowBytes + 1)
      return { scanline, pixels: scanline.subarray(1), words: new DataView(scanline.buffer, 1) }
    }
    let current = createRow()
    let previous = createRow()
    const outputStride = region.width * bytesPerPixel(this.pixelFormat)
    const rowsPerBlock = Math.min(region.height, decodeBlockRows(outputStride))
    let block = new Uint8Array(outputStride * rowsPerBlock)
    const colors = packedPalette(this.#description)
    let packed = colors ? new DataView(block.buffer) : undefined
    let blockHeight = 0
    let outputY = 0
    let filled = 0
    let row = 0

    const outputBlock = (): PixelBlock => ({
      x: 0,
      y: outputY,
      width: region.width,
      height: blockHeight,
      stride: outputStride,
      format: this.pixelFormat,
      data: block,
    })

    for await (const chunk of chunks) {
      let chunkOffset = 0
      while (chunkOffset < chunk.byteLength) {
        if (row >= this.height) throw invalidInput('PNG image data contains extra scanlines')
        const scanline = current.scanline
        const length = Math.min(scanline.byteLength - filled, chunk.byteLength - chunkOffset)
        scanline.set(chunk.subarray(chunkOffset, chunkOffset + length), filled)
        filled += length
        chunkOffset += length
        if (filled !== scanline.byteLength) continue

        unfilter(scanline, previous.pixels, filterBytesPerPixel, current.words, previous.words)
        if (row >= region.y && row < region.y + region.height) {
          const offset = blockHeight * outputStride
          if (colors && packed) {
            expandPaletteRow(
              current.pixels,
              colors,
              this.#description.hasAlpha,
              region.x,
              region.width,
              packed,
              offset,
            )
          } else {
            convertRow(current.pixels, this.#description, region.x, region.width, block, offset)
          }
          blockHeight += 1
          if (blockHeight === rowsPerBlock) {
            // A late release must never authorize reuse of a newer block.
            let released = false
            yield {
              ...outputBlock(),
              release: () => {
                released = true
              },
            }
            outputY += blockHeight
            blockHeight = 0
            const remainingRows = region.height - outputY
            if (remainingRows > 0 && (!released || remainingRows < rowsPerBlock)) {
              block = new Uint8Array(outputStride * Math.min(rowsPerBlock, remainingRows))
              if (colors) packed = new DataView(block.buffer)
            }
          }
        }
        const finished = current
        current = previous
        previous = finished
        filled = 0
        row += 1
      }
    }

    if (filled !== 0 || row !== this.height)
      throw truncatedInput(`PNG ended after ${row} of ${this.height} scanlines`)
    if (blockHeight > 0) yield outputBlock()
  }

  async *#decodeAdam7(
    region: PngRegion,
    bitsPerPixel: number,
    passes: readonly Adam7RuntimePass[],
    chunks: AsyncIterable<Uint8Array>,
  ): AsyncGenerator<PixelBlock> {
    const evenRowBytes = Math.ceil((region.width * bitsPerPixel) / 8)
    const regionEndY = region.y + region.height
    const firstEvenY = region.y % 2 === 0 ? region.y : region.y + 1
    const evenRowCount =
      firstEvenY < regionEndY ? Math.floor((regionEndY - 1 - firstEvenY) / 2) + 1 : 0
    const retainedBytes = BigInt(evenRowBytes) * BigInt(evenRowCount)
    if (retainedBytes > BigInt(this.#limits.maxDecodedBytes)) {
      throw limitExceeded(
        `PNG Adam7 retained rows require ${retainedBytes} bytes; maxDecodedBytes is ${this.#limits.maxDecodedBytes}`,
      )
    }
    const evenRows = new Uint8Array(Number(retainedBytes))

    const outputChannels = bytesPerPixel(this.pixelFormat)
    const outputStride = region.width * outputChannels
    const rowsPerBlock = Math.min(scanlineBlockRows, region.height)
    let block = new Uint8Array(outputStride * rowsPerBlock)
    let blockHeight = 0
    let outputY = 0
    let nextOutputSourceY = region.y

    const appendRow = (row: Uint8Array, cropX: number): PixelBlock | undefined => {
      convertRow(row, this.#description, cropX, region.width, block, blockHeight * outputStride)
      blockHeight += 1
      if (blockHeight !== rowsPerBlock) return undefined
      const completed: PixelBlock = {
        x: 0,
        y: outputY,
        width: region.width,
        height: blockHeight,
        stride: outputStride,
        format: this.pixelFormat,
        data: block,
      }
      outputY += blockHeight
      blockHeight = 0
      const remainingRows = region.height - outputY
      if (remainingRows > 0) {
        block = new Uint8Array(outputStride * Math.min(rowsPerBlock, remainingRows))
      }
      return completed
    }

    const appendEvenRow = (sourceY: number): PixelBlock | undefined => {
      const rowIndex = (sourceY - firstEvenY) / 2
      const offset = rowIndex * evenRowBytes
      return appendRow(evenRows.subarray(offset, offset + evenRowBytes), 0)
    }

    let passIndex = 0
    let pass = passes[passIndex]
    let passRow = 0
    let filled = 0
    let scanline = new Uint8Array((pass?.rowBytes ?? 0) + 1)
    let previous = new Uint8Array(pass?.rowBytes ?? 0)

    for await (const chunk of chunks) {
      let chunkOffset = 0
      while (chunkOffset < chunk.byteLength) {
        if (pass === undefined) throw invalidInput('PNG Adam7 image data contains extra scanlines')
        const length = Math.min(scanline.byteLength - filled, chunk.byteLength - chunkOffset)
        scanline.set(chunk.subarray(chunkOffset, chunkOffset + length), filled)
        filled += length
        chunkOffset += length
        if (filled !== scanline.byteLength) continue

        unfilter(scanline, previous, Math.max(1, Math.ceil(bitsPerPixel / 8)))
        const sourceY = pass.startY + passRow * pass.stepY
        const isFinalPass =
          pass.startX === 0 && pass.startY === 1 && pass.stepX === 1 && pass.stepY === 2
        if (!isFinalPass) {
          if (sourceY >= region.y && sourceY < regionEndY) {
            const rowIndex = (sourceY - firstEvenY) / 2
            const offset = rowIndex * evenRowBytes
            scatterAdam7Row(
              scanline.subarray(1),
              pass,
              this.#description,
              region.x,
              region.width,
              evenRows.subarray(offset, offset + evenRowBytes),
            )
          }
        } else if (sourceY >= region.y && sourceY < regionEndY) {
          while (nextOutputSourceY < sourceY) {
            if (nextOutputSourceY % 2 !== 0) throw invalidInput('PNG Adam7 rows are not sequential')
            const completed = appendEvenRow(nextOutputSourceY)
            nextOutputSourceY += 1
            if (completed) yield completed
          }
          if (nextOutputSourceY === sourceY) {
            const completed = appendRow(scanline.subarray(1), region.x)
            nextOutputSourceY += 1
            if (completed) yield completed
          }
        }

        previous.set(scanline.subarray(1))
        passRow += 1
        filled = 0
        if (passRow === pass.height) {
          passIndex += 1
          pass = passes[passIndex]
          passRow = 0
          scanline = new Uint8Array((pass?.rowBytes ?? 0) + 1)
          previous = new Uint8Array(pass?.rowBytes ?? 0)
        }
      }
    }

    if (filled !== 0 || pass !== undefined)
      throw truncatedInput('PNG Adam7 image data is truncated')
    while (nextOutputSourceY < regionEndY) {
      if (nextOutputSourceY % 2 !== 0) throw truncatedInput('PNG Adam7 image data is missing a row')
      const completed = appendEvenRow(nextOutputSourceY)
      nextOutputSourceY += 1
      if (completed) yield completed
    }
    if (blockHeight > 0) {
      yield {
        x: 0,
        y: outputY,
        width: region.width,
        height: blockHeight,
        stride: outputStride,
        format: this.pixelFormat,
        data: block.subarray(0, outputStride * blockHeight),
      }
    }
  }
}

/**
 * 16-bit ICC profiles and cHRM plus gAMA convert to sRGB like 8-bit samples. 16-bit gAMA-only,
 * sRGB and cICP samples stay native unless the destination needs sRGB pixels.
 */
const deepPngColorTransform = (
  description: PngDescription,
  srgb: boolean,
): DeepColorTransform | undefined => {
  const gray = grayOnly(description)
  const signal = description.colorSignal
  if (signal.kind === 'icc' && description.iccProfile)
    return gray
      ? { kind: 'gray', table: parseGrayIccTransform16(description.iccProfile) }
      : {
          kind: 'rgb',
          transform:
            (description.colorType === 0 || description.colorType === 4) &&
            isGrayProfile(description.iccProfile)
              ? parseGrayIccAsRgbTransform(description.iccProfile, 65_536)
              : parseRgbIccTransform16(description.iccProfile),
        }
  if (srgb && signal.kind === 'cicp' && signal.value[0] === 12)
    return { kind: 'rgb', transform: createNclxSrgbTransform(12, 13, 65_536) }
  if (signal.kind === 'chromaticities' && description.gamma !== undefined && !gray)
    return {
      kind: 'rgb',
      transform: createPngColorTransform(description.gamma, signal.value, 65_536),
    }
  // A single curve suffices when no change of RGB primaries is required.
  let gamma: number | undefined
  if (signal.kind === 'chromaticities' || (srgb && signal.kind === 'gamma'))
    gamma = description.gamma
  if (srgb && signal.kind === 'cicp' && signal.value[1] === 8) gamma = 1
  return gamma === undefined
    ? undefined
    : { kind: gray ? 'gray' : 'rgb', table: createPngGrayTransform16(gamma) }
}

// APNG frames share the same color chunks. Build any conversion tables once per image.
const pngColorRenderer = (
  description: PngDescription,
  options: Readonly<DecoderOptions>,
): ((decoder: ImageDecoder) => ImageDecoder) | undefined => {
  const { outputFormat } = options
  const signal = description.colorSignal
  const keep = options.preserveIcc && description.iccProfile
  if (keep && signal.kind === 'cicp' && outputFormat && outputFormat !== 'png')
    throw unsupportedOperation(
      'Only PNG output can keep both PNG cICP and its fallback ICC profile',
    )
  if (keep || (options.displayWindow && grayOnly(description))) return
  const srgb = renderSrgb(options)
  if (description.bitDepth === 16) {
    const deep = deepPngColorTransform(description, srgb)
    return deep && ((decoder) => new ColorManagedDecoder16(decoder, deep))
  }
  let rgb = description.colorTransform
  let gray = description.grayTransform
  if (srgb && signal.kind === 'cicp' && signal.value[1] === 8) {
    if (grayOnly(description)) gray = createPngGrayTransform(1)
    else rgb = createPngColorTransform(1)
  }
  if (rgb) return (decoder) => new ColorManagedDecoder(decoder, rgb)
  if (gray) return (decoder) => new GrayColorManagedDecoder(decoder, gray)
}

const rasterReader =
  (
    source: ImageSource,
    limits: ImageLimits,
    options: Readonly<DecoderOptions>,
    decoding: PngDecoding,
    inflate?: PngInflater,
  ) =>
  (raster: PngDescription, render?: (decoder: ImageDecoder) => ImageDecoder): ImageDecoder => {
    const decoder = new PngDecoder(
      source,
      raster,
      limits,
      decoding.accelerations,
      inflate,
      options.tolerantDecoding === false ? 0 : decoding.maxExtraInflatedBytes,
    )
    return render ? render(decoder) : decoder
  }

const animationDecoder = async (
  source: ImageSource,
  description: PngDescription,
  limits: ImageLimits,
  options: Readonly<DecoderOptions>,
  decoding: PngDecoding,
  inflate?: PngInflater,
  lastIndex?: number,
): Promise<ImageAnimationDecoder> => {
  const { animation, width, height } = description
  if (animation && lastIndex === undefined)
    validateAnimationPixels(width, height, animation.frames.length, limits)
  const read = rasterReader(source, limits, options, decoding, inflate)
  const render = pngColorRenderer(description, options)
  if (!animation) {
    const still = read(description, render)
    return {
      width,
      height,
      pixelFormat: still.pixelFormat,
      ...(still.colorSemantics && { colorSemantics: still.colorSemantics }),
      frameCount: 1,
      isStill: true,
      loop: 1,
      async *frames() {
        yield { index: 0, durationMs: 0, decode: (request) => still.decode(request) }
      },
    }
  }
  const { composePngAnimation } = await import('./png-animation.ts')
  // OVER needs the previous pixel in the source color space. For replacement-only
  // frames we can still convert just the changed rectangles as they arrive.
  const renderCanvas =
    render && description.hasAlpha && animation.frames.some((frame) => frame.over)
      ? render
      : undefined
  return composePngAnimation(
    width,
    height,
    description.bitDepth === 16,
    animation,
    limits,
    (frame) =>
      read(
        {
          ...description,
          width: frame.width,
          height: frame.height,
          idat: frame.data,
          frames: 1,
          animation: undefined,
        },
        renderCanvas ? undefined : render,
      ),
    renderCanvas,
    lastIndex,
  )
}

export const createPngAnimationDecoder = async (
  source: ImageSource,
  limits: ImageLimits,
  options: Readonly<DecoderOptions> = {},
  decoding: PngDecoding = defaultDecoding,
  inflate?: PngInflater,
): Promise<ImageAnimationDecoder> =>
  animationDecoder(
    source,
    await parsePng(
      source,
      limits,
      true,
      decoding.recoverPalette && options.tolerantDecoding !== false,
    ),
    limits,
    options,
    decoding,
    inflate,
  )

export const createPngDecoder = async (
  source: ImageSource,
  limits: ImageLimits,
  options: Readonly<DecoderOptions> = {},
  decoding: PngDecoding = defaultDecoding,
  inflate?: PngInflater,
): Promise<ImageDecoder> => {
  const description = await parsePng(
    source,
    limits,
    true,
    decoding.recoverPalette && options.tolerantDecoding !== false,
  )
  const { frame } = options
  if (frame !== undefined) {
    if (!Number.isSafeInteger(frame) || frame < 0 || frame >= description.frames)
      throw invalidInput(`PNG frame ${frame} does not exist`)
    if (description.animation) {
      const { selectPngFrame } = await import('./png-animation.ts')
      return selectPngFrame(
        await animationDecoder(source, description, limits, options, decoding, inflate, frame),
        frame,
      )
    }
  }
  // Without a selection, retain the default image even when it is a separate poster.
  const read = rasterReader(source, limits, options, decoding, inflate)
  // Scientific measurements must retain the original 16-bit sample values.
  if (decoding.native16 && description.bitDepth === 16) return read(description)
  return read(description, pngColorRenderer(description, options))
}
