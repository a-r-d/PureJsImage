import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { RasterBlock } from '../../raster.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { NormalizedScientificPlaneReadRequest } from '../dataset.ts'
import { type gribGrid, gribSignedShort } from './grib2-metadata.ts'

export const gribPacking = (section: DataView) => {
  const template = section.getUint16(9)
  const count = section.getUint32(5)
  if (template === 4 && section.byteLength === 12) {
    const precision = section.getUint8(11)
    if (precision !== 1 && precision !== 2)
      throw unsupportedOperation('Unsupported GRIB2 IEEE precision')
    return {
      template,
      count,
      bits: precision * 32,
      reference: 0,
      binary: 1,
      decimal: 1,
      binaryScaleFactor: 0,
      decimalScaleFactor: 0,
    }
  }
  if (
    ![0, 2, 3, 40, 41].includes(template) ||
    section.byteLength !== (template === 2 ? 47 : template === 3 ? 49 : template === 40 ? 23 : 21)
  )
    throw unsupportedOperation('Unsupported GRIB2 simple packing or representation template')
  const reference = section.getFloat32(11)
  const binaryScaleFactor = gribSignedShort(section.getUint16(15))
  const decimalScaleFactor = gribSignedShort(section.getUint16(17))
  const bits = section.getUint8(19)
  if (bits > 32 || section.getUint8(20) > 1)
    throw unsupportedOperation('GRIB2 requires simple integer codes up to 32 bits')
  if (template === 40 && bits)
    throw unsupportedOperation('JPEG 2000 GRIB2 is limited to constant fields')
  if (template === 41 && bits !== 0 && bits !== 8 && bits !== 16)
    throw unsupportedOperation('Expected 8 or 16 bit GRIB2 PNG')
  // Complex packing can omit group references but still have residual bits.
  const scaled = bits !== 0 || template === 3
  const binary = scaled ? 2 ** binaryScaleFactor : 1
  const decimal = scaled ? 10 ** -decimalScaleFactor : 1
  if (
    !binary ||
    !decimal ||
    !Number.isFinite(reference * decimal) ||
    !Number.isFinite((reference + (2 ** bits - 1) * binary) * decimal)
  )
    throw invalidInput('Invalid GRIB2 reference or scale factor')
  return {
    template,
    count,
    bits,
    reference,
    binary,
    decimal,
    binaryScaleFactor,
    decimalScaleFactor,
  }
}

const ones = new Uint8Array(256)
for (let n = 1; n < 256; n++) ones[n] = (ones[n >>> 1] ?? 0) + (n & 1)

// Store one cumulative count per 1024 points. This keeps the bitmap packed
// while avoiding a full prefix scan before each selected scanline.
export const gribBitmap = (input: Uint8Array, points: number) => {
  const bytes = Uint8Array.from(input)
  const prefix = new Uint32Array(Math.floor(bytes.length / 128) + 1)
  const padding = bytes.length * 8 - points
  if ((bytes[bytes.length - 1] ?? 0) & ((1 << padding) - 1))
    throw invalidInput('Nonzero GRIB2 bitmap padding')
  let count = 0
  for (let i = 0; i < bytes.length; i++) {
    count += ones[bytes[i] ?? 0] ?? 0
    if ((i & 127) === 127) prefix[(i + 1) >>> 7] = count
  }
  return { bytes, prefix, count }
}

type Bitmap = ReturnType<typeof gribBitmap>
type Packing = ReturnType<typeof gribPacking>

const rank = (bitmap: Bitmap | undefined, index: number) => {
  if (!bitmap) return index
  const octet = index >>> 3
  const page = octet >>> 7
  let count = bitmap.prefix[page] ?? 0
  for (let i = page * 128; i < octet; i++) count += ones[bitmap.bytes[i] ?? 0] ?? 0
  return count + (ones[(bitmap.bytes[octet] ?? 0) >>> (8 - (index & 7))] ?? 0)
}

const unpack = (
  input: Uint8Array,
  skip: number,
  total: number,
  packing: Packing,
  mask: Uint8Array | undefined,
  start: number,
  reverse: boolean,
) => {
  const { bits, reference, binary, decimal } = packing
  const output = new Uint8Array(total * 8)
  const view = new DataView(output.buffer)
  const step = reverse ? -8 : 8
  let dest = reverse ? output.length - 8 : 0
  if (packing.template === 4) {
    const values = new DataView(input.buffer, input.byteOffset, input.byteLength)
    let byte = 0
    for (let i = start; i < start + total; i++, dest += step) {
      if (mask && !((mask[i >>> 3] ?? 0) & (128 >>> (i & 7)))) {
        view.setFloat64(dest, Number.NaN)
        continue
      }
      view.setFloat64(dest, bits === 32 ? values.getFloat32(byte) : values.getFloat64(byte))
      byte += bits / 8
    }
    return output
  }
  let available = skip === 0 ? 0 : 8 - skip
  let bucket = (input[0] ?? 0) & ((1 << available) - 1)
  let pos = skip === 0 ? 0 : 1
  for (let i = start; i < start + total; i++, dest += step) {
    if (mask && !((mask[i >>> 3] ?? 0) & (128 >>> (i & 7)))) {
      view.setFloat64(dest, Number.NaN)
      continue
    }
    // A 32-bit code may straddle five bytes. The bucket holds at most 39
    // bits so ordinary integer arithmetic stays exact without signed shifts.
    while (available < bits) {
      if (pos >= input.length) throw invalidInput('Truncated GRIB2 code')
      bucket = bucket * 256 + (input[pos++] ?? 0)
      available += 8
    }
    available -= bits
    const divisor = 1 << available
    const code = Math.floor(bucket / divisor)
    bucket -= code * divisor
    view.setFloat64(dest, (reference + code * binary) * decimal)
  }
  return output
}

const format = Object.freeze({ sampleType: 'float64', channels: 1, planar: false })

export async function* readGribPlane(
  source: ImageSource,
  offset: number,
  grid: ReturnType<typeof gribGrid>,
  packing: Packing,
  bitmap: Bitmap | undefined,
  request: NormalizedScientificPlaneReadRequest,
): AsyncIterable<RasterBlock> {
  const { columnMajor, alternate } = grid
  const { x, y, width, height, signal } = request
  const lineLength = columnMajor ? grid.height : grid.width
  const firstLine = columnMajor ? x : y
  const lines = columnMajor ? width : height
  const first = columnMajor ? y : x
  const span = columnMajor ? height : width
  const maxPixels = 1048576
  if (span > maxPixels) throw limitExceeded('GRIB2 selected line exceeds 8 MiB')
  const grouped = !columnMajor && !alternate && span === lineLength
  const batch = grouped ? Math.min(64, Math.floor(maxPixels / span)) : 1
  if (Math.ceil(lines / batch) > 65536) throw limitExceeded('GRIB2 selection exceeds 65536 blocks')
  const options = signal ? { signal } : {}
  for (let line = firstLine; line < firstLine + lines; line += batch) {
    throwIfAborted(signal)
    const run = Math.min(batch, firstLine + lines - line)
    const total = span * run
    const reverse = alternate && (line & 1) !== 0
    const start = line * lineLength + (reverse ? lineLength - first - span : first)
    const bit = rank(bitmap, start) * packing.bits
    const end = rank(bitmap, start + total) * packing.bits
    const byte = Math.floor(bit / 8)
    const input =
      end === bit
        ? new Uint8Array(0)
        : await readExactly(source, offset + byte, Math.ceil(end / 8) - byte, options)
    throwIfAborted(signal)
    const data = unpack(input, bit % 8, total, packing, bitmap?.bytes, start, reverse)
    yield {
      x: columnMajor ? line : x,
      y: columnMajor ? y : line,
      width: columnMajor ? 1 : width,
      height: columnMajor ? height : run,
      stride: columnMajor ? 8 : width * 8,
      format,
      data,
    }
  }
}
