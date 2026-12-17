import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageLimits, validateImageDimensions, validateInputSize } from '../../limits.ts'
import { type ImageSource, MemorySource, readExactly } from '../../source.ts'
import type { NormalizedScientificPlaneReadRequest } from '../dataset.ts'

interface Words {
  readonly count: number
  readonly value: number
}

export interface NdpiRestartTable {
  readonly low: Words
  readonly high: Words | undefined
}

const offsets = async (
  source: ImageSource,
  index: NdpiRestartTable,
  first: number,
  length: number,
) => {
  const result = new Float64Array(length)
  for (const words of [index.low, index.high]) {
    if (!words) continue
    const factor = words === index.low ? 1 : 4294967296
    if (words.count === 1) {
      result[0] = (result[0] ?? 0) + factor * words.value
      continue
    }
    const bytes = await readExactly(source, words.value + first * 4, length * 4)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let i = 0; i < length; i++)
      result[i] = (result[i] ?? 0) + factor * view.getUint32(i * 4, true)
  }
  return result
}

const rgb = Object.freeze({ sampleType: 'uint8', channels: 3, planar: false })

// NDPI stores byte offsets relative to SOI, immediately after SOS or an RST marker.
// Each interval starts with reset predictors. A row of adjacent 4:4:4 intervals
// can therefore use the ordinary JPEG decoder without a chroma halo.
export async function* readNdpiRestartRegion(
  source: ImageSource,
  start: number,
  size: number,
  index: NdpiRestartTable,
  width: number,
  height: number,
  request: NormalizedScientificPlaneReadRequest,
  limits: Readonly<ImageLimits>,
) {
  const { parseBaselineJpegSource, decodeBaselineJpeg } = await import(
    '../../codecs/jpeg-baseline.ts'
  )
  const header = (await offsets(source, index, 0, 1))[0] ?? 0
  if (header < 4 || header >= size) throw invalidInput('Invalid NDPI first restart offset')
  if (header > 1048576) throw limitExceeded('NDPI JPEG header exceeds 1 MiB')
  validateInputSize(header, limits)
  const jpeg = await parseBaselineJpegSource(
    new MemorySource(await readExactly(source, start, header)),
  )
  if (
    jpeg?.maximumHorizontalSampling !== 1 ||
    jpeg.maximumVerticalSampling !== 1 ||
    jpeg.components.length !== 3 ||
    !jpeg.restartInterval
  )
    // Some writers include an optimization tag on ordinary JPEGs. Keep
    // the standard decoder for scans that cannot be isolated at RSTs.
    return false
  if (
    jpeg.scanOffset !== header ||
    (jpeg.width !== width && !(width > 65535 && !jpeg.width)) ||
    (jpeg.height !== height && !(height > 65535 && !jpeg.height))
  )
    throw invalidInput('NDPI JPEG header disagrees with directory')
  const intervalWidth = 8 * jpeg.restartInterval
  const columns = Math.ceil(width / 8) / jpeg.restartInterval
  if (!Number.isInteger(columns))
    throw unsupportedOperation('NDPI restart intervals must divide each MCU row')
  if (columns * Math.ceil(height / 8) !== index.low.count)
    throw invalidInput('NDPI restart count disagrees with dimensions')
  const right = request.x + request.width
  const bottom = request.y + request.height
  const firstColumn = Math.floor(request.x / intervalWidth)
  const endColumn = Math.ceil(right / intervalWidth)
  const batch = Math.max(1, Math.floor(65535 / intervalWidth))
  for (let top = Math.floor(request.y / 8) * 8; top < bottom; top += 8) {
    for (let column = firstColumn; column < endColumn; column += batch) {
      throwIfAborted(request.signal)
      const left = column * intervalWidth
      const count = Math.min(batch, endColumn - column)
      const first = (top / 8) * columns + column
      const last = first + count === index.low.count
      const starts = await offsets(source, index, first, count + (last ? 0 : 1))
      const begin = starts[0] ?? 0
      const end = last ? size : (starts[count] ?? 0)
      const prefix = first === 0 ? 0 : 2
      if (begin < header + prefix || end > size || end - begin < 3)
        throw invalidInput('Invalid NDPI restart span')
      if (end - begin > 16777216) throw limitExceeded('NDPI JPEG restart span exceeds 16 MiB')
      validateInputSize(header + end - begin, limits)
      const patchWidth = Math.min(width - left, count * intervalWidth)
      const patchHeight = Math.min(height - top, 8)
      validateImageDimensions(patchWidth, patchHeight, 1, limits)
      const input = await readExactly(source, start + begin - prefix, end - begin + prefix)
      if (prefix && (input[0] !== 0xff || input[1] !== 0xd0 + ((first - 1) & 7)))
        throw invalidInput('Invalid NDPI leading restart marker')
      // Own the byte range before renumbering markers. Never mutate the caller's bytes.
      const entropy = Uint8Array.from(input.subarray(prefix))
      let previous = begin
      for (let i = 0; i < count; i++) {
        const next = i === count - 1 ? end : (starts[i + 1] ?? 0)
        const marker = next - begin - 2
        const expected = last && i === count - 1 ? 0xd9 : 0xd0 + ((first + i) & 7)
        if (next - previous < 3 || entropy[marker] !== 0xff || entropy[marker + 1] !== expected)
          throw invalidInput('Invalid NDPI restart marker or offset')
        entropy[marker + 1] = i === count - 1 ? 0xd9 : 0xd0 + (i & 7)
        previous = next
      }
      const x = Math.max(request.x, left)
      const y = Math.max(request.y, top)
      const patch = {
        ...jpeg,
        source: new MemorySource(entropy),
        scanOffset: 0,
        width: patchWidth,
        height: patchHeight,
        mcusPerLine: count * jpeg.restartInterval,
        mcusPerColumn: 1,
      }
      const region = {
        x: x - left,
        y: y - top,
        width: Math.min(left + patchWidth, right) - x,
        height: Math.min(top + patchHeight, bottom) - y,
      }
      for await (const block of decodeBaselineJpeg(patch, region)) {
        throwIfAborted(request.signal)
        yield Object.freeze({ ...block, x: x + block.x, y: y + block.y, format: rgb })
      }
    }
  }
  return true
}
