import { throwIfAborted } from '../../abort.ts'
import { decodePng, defaultDecoding } from '../../codecs/png-input.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { resolveLimits } from '../../limits.ts'
import { MemorySource } from '../../source.ts'
import type { gribPacking } from './grib2-packing.ts'

export async function decodeGridPng(
  input: Uint8Array,
  width: number,
  height: number,
  bits: number,
  signal?: AbortSignal,
) {
  const options = signal ? { signal } : {}
  const limits = resolveLimits({
    maxPixels: width * height,
    maxFrames: 1,
    maxDecodedBytes: 33554432,
  })
  if (input[24] !== bits || input[25] !== 0)
    throw unsupportedOperation('GRIB2 requires a native grayscale PNG')
  const decoder = await decodePng(new MemorySource(input), limits, options, {
    ...defaultDecoding,
    native16: true,
  })
  if (
    decoder.width !== width ||
    decoder.height !== height ||
    decoder.pixelFormat !== (bits === 8 ? 'gray8' : 'gray16')
  )
    throw invalidInput('GRIB2 PNG shape or precision mismatch')
  const stride = width * (bits / 8)
  const output = new Uint8Array(stride * height)
  let rows = 0
  for await (const block of decoder.decode(options)) {
    try {
      throwIfAborted(signal)
      if (block.x !== 0 || block.width !== width || block.y !== rows)
        throw invalidInput('Unexpected GRIB2 PNG extent')
      for (let i = 0; i < block.height; i++, rows++)
        output.set(block.data.subarray(i * block.stride, i * block.stride + stride), rows * stride)
    } finally {
      block.release?.()
    }
  }
  if (rows !== height) throw invalidInput('Incomplete GRIB2 PNG')
  return output
}

// Templates 5.2 and 5.3 store byte-aligned vectors of group references, widths
// and lengths, followed by one contiguous stream of residual codes.
export function complexGrid(
  input: Uint8Array,
  s: DataView,
  packing: ReturnType<typeof gribPacking>,
) {
  const { count, bits, reference, binary, decimal } = packing
  const groups = s.getUint32(31)
  const mode = s.getUint8(22)
  if (
    s.getUint8(21) !== 1 ||
    mode > 1 ||
    s.getUint8(20) !== 0 ||
    (bits === 0 && (packing.template !== 3 || mode !== 0))
  )
    throw unsupportedOperation('Unsupported GRIB2 group splitting or missing-value layout')
  if (!groups || groups > count) throw invalidInput('Invalid GRIB2 group count')
  if (groups > 262144) throw limitExceeded('Too many GRIB2 groups')
  const missing = mode === 1 ? s.getFloat32(23) : undefined
  if (missing !== undefined && !Number.isFinite(missing))
    throw unsupportedOperation('Unsupported GRIB2 missing substitute')
  let bit = 0
  const read = (n: number) => {
    if (n > 32 || bit + n > input.length * 8) throw invalidInput('Invalid GRIB2 group bit span')
    let result = 0
    while (n > 0) {
      const left = 8 - (bit % 8)
      const take = Math.min(left, n)
      result =
        result * 2 ** take + (((input[bit >>> 3] ?? 0) >>> (left - take)) & ((1 << take) - 1))
      bit += take
      n -= take
    }
    return result
  }
  const align = () => {
    if (read((8 - (bit % 8)) % 8) !== 0) throw invalidInput('Nonzero GRIB2 group padding')
  }
  // Template 5.3 stores the first one or two valid samples and a
  // sign-magnitude minimum difference before the group descriptors.
  const order = packing.template === 3 ? s.getUint8(47) : 0
  let first = 0,
    second = 0,
    minimum = 0
  if (packing.template === 3) {
    const n = s.getUint8(48) * 8
    if ((order !== 1 && order !== 2) || !n || n > 32)
      throw unsupportedOperation('Unsupported GRIB2 spatial differencing descriptors')
    first = read(n)
    if (order === 2) second = read(n)
    const sign = read(1)
    minimum = read(n - 1) * (sign ? -1 : 1)
  }
  const vector = (width: number) => {
    const v = new Uint32Array(groups)
    for (let i = 0; i < groups; i++) v[i] = read(width)
    align()
    return v
  }
  const refs = vector(bits),
    widths = vector(s.getUint8(36)),
    lengths = vector(s.getUint8(46))
  const bytes = new Uint8Array(count * 8)
  const view = new DataView(bytes.buffer)
  let index = 0,
    valid = 0,
    previous = 0,
    older = 0
  for (let group = 0; group < groups; group++) {
    const base = refs[group] ?? 0
    const width = (widths[group] ?? 0) + s.getUint8(35)
    const length =
      group === groups - 1
        ? s.getUint32(42)
        : s.getUint32(37) + (lengths[group] ?? 0) * s.getUint8(41)
    if (width > 32 || !length || length > count - index)
      throw invalidInput('Invalid GRIB2 group shape')
    const marker = 2 ** (width || bits) - 1
    for (let i = 0; i < length; i++) {
      const code = read(width)
      if (missing !== undefined && (width ? code : base) === marker) {
        view.setFloat64(index++ * 8, missing)
        continue
      }
      let sample = base + code
      if (order) {
        // Missing cells do not participate in the prediction sequence.
        if (valid < order) sample = valid === 0 ? first : second
        else {
          const delta = sample + minimum + (order === 2 ? previous - older : 0)
          sample = previous + delta
          if (!Number.isSafeInteger(delta) || !Number.isSafeInteger(sample) || sample < 0)
            throw invalidInput('Invalid GRIB2 reconstructed integer')
        }
        older = previous
        previous = sample
      }
      valid++
      const value = (reference + sample * binary) * decimal
      if (!Number.isFinite(value)) throw invalidInput('Invalid GRIB2 complex value')
      view.setFloat64(index++ * 8, value)
    }
  }
  align()
  if (index !== count || bit !== input.length * 8)
    throw invalidInput('Incorrect GRIB2 grouped data length')
  if (valid < order) throw invalidInput('Too few GRIB2 values for spatial differencing')
  return { bytes, missing, missingCount: count - valid }
}
