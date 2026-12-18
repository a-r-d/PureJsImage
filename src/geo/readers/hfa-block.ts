import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { gridView } from './terrain-grid.ts'

// HFA stores the minimum as a little-endian word. Deltas are packed low
// bits first below one byte and most significant byte first above it.
// Float layers encode differences between their IEEE 754 bit patterns.
export function hfaBlock(
  raw: Uint8Array,
  compressed: boolean,
  bytes: 1 | 4,
  tw: number,
  th: number,
  width: number,
  height: number,
) {
  const v = gridView(raw)
  const count = tw * th
  const out = new Uint8Array(width * height * bytes)
  const result = gridView(out)
  if (!compressed) {
    if (raw.length !== count * bytes) throw invalidInput('Invalid HFA raw block length')
    for (let y = 0; y < height; y++) {
      if (bytes === 1) out.set(raw.subarray(y * tw, y * tw + width), y * width)
      else
        for (let x = 0; x < width; x++)
          result.setUint32(4 * (y * width + x), v.getUint32(4 * (y * tw + x), true))
    }
    return out
  }
  if (raw.length < 13) throw invalidInput('Truncated HFA block header')
  const base = v.getUint32(0, true),
    runs = v.getInt32(4, true),
    offset = v.getUint32(8, true),
    bits = v.getUint8(12)
  const terms = runs === -1 ? count : runs
  if (![0, 1, 2, 4, 8, 16, 32].includes(bits) || bits > bytes * 8)
    throw unsupportedOperation('Unsupported HFA delta width')
  if (
    terms < 1 ||
    terms > count ||
    offset < 13 ||
    offset + Math.ceil((terms * bits) / 8) !== raw.length
  )
    throw invalidInput('Invalid HFA value table')
  let position = 13,
    pixel = 0
  for (let i = 0; i < terms; i++) {
    let n = 1
    if (runs !== -1) {
      if (position >= offset) throw invalidInput('Truncated HFA run')
      const lead = v.getUint8(position++),
        extra = lead >>> 6
      if (position + extra > offset) throw invalidInput('Truncated HFA run length')
      n = lead & 63
      for (let k = 0; k < extra; k++) n = n * 256 + v.getUint8(position++)
      if (n < 1 || n > count - pixel) throw invalidInput('Invalid HFA run length')
    }
    let delta = 0
    if (bits === 32) delta = v.getUint32(offset + 4 * i)
    else if (bits === 16) delta = v.getUint16(offset + 2 * i)
    else if (bits)
      delta = (v.getUint8(offset + ((i * bits) >>> 3)) >>> ((i * bits) & 7)) & ((1 << bits) - 1)
    const value = base + delta
    if (bytes === 1 && value > 255) throw invalidInput('HFA byte outside range')
    const end = pixel + n
    while (pixel < end) {
      const row = Math.floor(pixel / tw),
        x = pixel - row * tw
      const stop = Math.min(end, pixel + tw - x)
      const size = Math.min(stop - pixel, width - x)
      if (row < height && size > 0) {
        const index = row * width + x
        if (bytes === 1) out.fill(value, index, index + size)
        else for (let k = 0; k < size; k++) result.setUint32((index + k) * 4, value)
      }
      pixel = stop
    }
  }
  if (position !== offset || pixel !== count) throw invalidInput('Incomplete HFA block')
  return out
}
