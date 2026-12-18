import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { checkExtent, indexAxis, viewOf } from './microscopy-shared.ts'

export const grib1ReaderDescriptor = instrument('grib1', 'GRIB edition 1', [
  'grb',
  'grib',
  'grb1',
  'grib1',
])
function signedMagnitude(n: number, sign: number) {
  return n >= sign ? sign - n : n
}
function ibmFloat(word: number) {
  const mantissa = word & 0xffffff
  return (word >>> 31 ? -1 : 1) * mantissa * 16 ** (((word >>> 24) & 127) - 70)
}
export const grib1Reader = arrayReader(
  grib1ReaderDescriptor,
  (b) => b[0] === 71 && b[1] === 82 && b[2] === 73 && b[3] === 66 && b[7] === 1,
  (bytes) => {
    const view = viewOf(bytes)
    const u24 = (offset: number) => view.getUint16(offset) * 256 + view.getUint8(offset + 2)
    const end = u24(4) - 4
    if (end < 8 || end + 4 > bytes.length || view.getUint32(end) !== 0x37373737)
      throw invalidInput('Invalid GRIB1 message extent')
    let cursor = 8
    function section(min: number) {
      const start = cursor
      checkExtent(start, 3, end)
      const size = u24(start)
      if (size < min) throw invalidInput('Short GRIB1 section')
      checkExtent(start, size, end)
      cursor += size
      return start
    }
    const product = section(28)
    const flags = view.getUint8(product + 7)
    if (!(flags & 128)) throw unsupportedOperation('GRIB1 requires an explicit grid')
    const decimal = signedMagnitude(view.getUint16(product + 26), 32768)
    const grid = section(28)
    const w = view.getUint16(grid + 6),
      h = view.getUint16(grid + 8)
    const scan = view.getUint8(grid + 27)
    if (
      view.getUint8(grid + 5) !== 0 ||
      w === 65535 ||
      h === 65535 ||
      scan & 63 ||
      !(view.getUint8(grid + 16) & 128)
    )
      throw unsupportedOperation('Expected GRIB1 regular latitude/longitude rows')
    const size = sampleCount(w, h)
    const bitmap = flags & 64 ? section(6) : undefined
    if (
      bitmap !== undefined &&
      (view.getUint16(bitmap + 4) !== 0 ||
        view.getUint8(bitmap + 3) > 15 ||
        (cursor - bitmap - 6) * 8 - view.getUint8(bitmap + 3) !== size)
    )
      throw unsupportedOperation('Expected GRIB1 explicit grid bitmap')
    const packed = section(11)
    const unused = view.getUint8(packed + 3),
      bits = view.getUint8(packed + 10)
    if (cursor !== end || unused > 15 || bits > 32)
      throw unsupportedOperation('Expected GRIB1 simple grid-point packing')
    const binary = signedMagnitude(view.getUint16(packed + 4), 32768)
    const base = ibmFloat(view.getUint32(packed + 6)),
      factor = 2 ** binary,
      divisor = 10 ** decimal
    if (
      !factor ||
      !divisor ||
      !Number.isFinite(divisor) ||
      !Number.isFinite((Math.abs(base) + (2 ** bits - 1) * factor) / divisor)
    )
      throw invalidInput('Invalid GRIB1 scaling')
    const limit = (end - packed - 11) * 8 - unused
    let offset = 0
    const data = new Float64Array(size)
    for (let i = 0; i < size; i++) {
      if (bitmap !== undefined && !(view.getUint8(bitmap + 6 + (i >>> 3)) & (128 >>> (i & 7)))) {
        // Match the ecCodes default missingValue for an explicit bitmap.
        data[i] = 9999
        continue
      }
      if (offset + bits > limit) throw invalidInput('Short GRIB1 packed values')
      let value = 0
      for (let j = 0; j < bits; j++, offset++)
        value =
          value * 2 + ((view.getUint8(packed + 11 + (offset >>> 3)) >>> (7 - (offset & 7))) & 1)
      data[i] = (base + value * factor) / divisor
    }
    if (offset !== limit) throw invalidInput('Unexpected GRIB1 packed value count')
    const axis = (id: string, n: number, start: number, step: number, direction: number) => ({
      ...indexAxis(id, n, 'space'),
      unit: 'degree',
      coordinates: {
        type: 'linear' as const,
        origin: signedMagnitude(u24(grid + start), 8388608) / 1000,
        step: (direction * view.getUint16(grid + step)) / 1000,
      },
    })
    return {
      axes: [
        axis('longitude', w, 13, 23, scan & 128 ? -1 : 1),
        axis('latitude', h, 10, 25, scan & 64 ? 1 : -1),
      ],
      data,
      type: 'float64',
      ...(bitmap !== undefined ? { noDataValue: 9999 } : {}),
    }
  },
)
