import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, truncatedInput } from '../../errors.ts'
import type { RasterBlock } from '../../raster.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { NormalizedScientificPlaneReadRequest } from '../dataset.ts'
import type { EerStrip } from './eer.ts'

interface EventWindow {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly factor: number
  readonly detectorWidth: number
  readonly counts: DataView
}

// Falcon 4 compression 65001. In detector storage order the low two
// subpixel bits are horizontal. Flipping the sign bit converts the centred
// two's-complement offsets to indices within the 4 × 4 detector cell.
const accumulate = (data: Uint8Array, strip: EerStrip, output: EventWindow) => {
  const { factor, detectorWidth, counts } = output
  const precision = factor === 4 ? 0 : factor === 2 ? 1 : 2
  const pixels = detectorWidth * strip.rows
  const limit = data.length * 8
  let bit = 0
  let pixel = 0
  while (pixel < pixels) {
    if (bit + 7 > limit) throw truncatedInput('Truncated EER run')
    const i = bit >>> 3
    const code =
      ((data[i] ?? 0) | ((data[i + 1] ?? 0) << 8) | ((data[i + 2] ?? 0) << 16)) >>> (bit & 7)
    const skip = code & 127
    bit += 7
    pixel += skip
    if (pixel > pixels) throw invalidInput('EER run exceeds strip dimensions')
    if (skip === 127 || pixel === pixels) continue
    if (bit + 4 > limit) throw truncatedInput('Truncated EER subpixel position')
    bit += 4
    const x = (pixel % detectorWidth) * factor + ((((code >>> 7) & 3) ^ 2) >>> precision) - output.x
    const y =
      (strip.row + Math.floor(pixel / detectorWidth)) * factor +
      ((((code >>> 9) & 3) ^ 2) >>> precision) -
      output.y
    if (x >= 0 && x < output.width && y >= 0 && y < output.height) {
      const offset = 2 * (y * output.width + x)
      // At most one event per cell per source frame, with at most 4096
      // frames per group. Increment sparse hits directly in canonical order.
      counts.setUint16(offset, counts.getUint16(offset) + 1)
    }
    pixel++
  }
  if (limit - bit > 127 || (data[bit >>> 3] ?? 0) >>> (bit & 7))
    throw invalidInput('Invalid EER end padding')
  for (let i = (bit >>> 3) + 1; i < data.length; i++)
    if (data[i] !== 0) throw invalidInput('Nonzero EER end padding')
}

const format = Object.freeze({ sampleType: 'uint16', channels: 1, planar: false })

export async function* readEerGroup(
  source: ImageSource,
  frames: readonly (readonly EerStrip[])[],
  detectorWidth: number,
  factor: number,
  selected: NormalizedScientificPlaneReadRequest,
): AsyncIterable<RasterBlock> {
  const { x, y, width, height, signal } = selected
  throwIfAborted(signal)
  const strips: EerStrip[] = []
  let bytes = 0
  for (const frame of frames) {
    for (const strip of frame) {
      if (strip.row * factor >= y + height || (strip.row + strip.rows) * factor <= y) continue
      bytes += strip.length
      if (bytes > 256 * 1024 * 1024)
        throw limitExceeded('Selected EER group exceeds 256 MiB of encoded strips')
      strips.push(strip)
    }
  }
  const options = signal ? { signal } : {}
  // A full 4x frame would require 512 MiB of counters. Bound the output by
  // revisiting intersecting strips in bands for large super-resolution reads.
  const bandRows = Math.floor((32 * 1024 * 1024) / width)
  for (let row = y; row < y + height; row += bandRows) {
    throwIfAborted(signal)
    const rows = Math.min(bandRows, y + height - row)
    const data = new Uint8Array(2 * width * rows)
    const output = {
      x,
      y: row,
      width,
      height: rows,
      factor,
      detectorWidth,
      counts: new DataView(data.buffer),
    }
    for (const strip of strips) {
      if (strip.row * factor >= row + rows || (strip.row + strip.rows) * factor <= row) continue
      const encoded = await readExactly(source, strip.offset, strip.length, options)
      throwIfAborted(signal)
      accumulate(encoded, strip, output)
    }
    yield { x, y: row, width, height: rows, format, stride: width * 2, data }
  }
}
