import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { openTiffDocument } from '../../codecs/tiff.ts'
import { isTiff } from '../../codecs/tiff-signature.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { TiffDirectory } from '../../tiff/types.ts'

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.length)

// The first IFD of a Falcon movie can be at EOF. Inspect only its entries
// during detection. The normal TIFF graph parser validates the file at open.
export const probeEer = async (source: ImageSource, options: AbortOptions) => {
  const bytes = await source.read(0, 16, options)
  if (bytes.length < 16 || !isTiff(bytes)) return false
  const little = bytes[0] === 73
  const header = view(bytes)
  const big = header.getUint16(2, little) === 43
  if (big && (header.getUint16(4, little) !== 8 || header.getUint16(6, little) !== 0)) return false
  const first = big ? Number(header.getBigUint64(8, little)) : header.getUint32(4, little)
  const size = big ? 8 : 2
  if (first < (big ? 16 : 8) || first > source.size - size) return false
  const n = view(await readExactly(source, first, size, options))
  const count = big ? Number(n.getBigUint64(0, little)) : n.getUint16(0, little)
  const stride = big ? 20 : 12
  if (count < 1 || count > 128 || count * stride > source.size - first - size) return false
  const entries = view(await readExactly(source, first + size, count * stride, options))
  for (let pos = 0; pos < entries.byteLength; pos += stride) {
    if (entries.getUint16(pos, little) === 259)
      return (
        entries.getUint16(pos + 2, little) === 3 &&
        entries.getUint16(pos + (big ? 12 : 8), little) === 65001
      )
  }
  return false
}

const numbers = async (page: TiffDirectory, tag: number, count: number, options: AbortOptions) => {
  const info = page.getTagInfo?.(tag)
  if (!info || ![3, 4, 16].includes(info.fieldType) || info.count !== count)
    throw invalidInput(`Invalid EER TIFF tag ${tag}`)
  const value = await page.getTag(tag, { ...options, maxBytes: count * 8 })
  if (value?.kind !== 'numbers' && value?.kind !== 'bigints')
    throw invalidInput(`Non-integer EER TIFF tag ${tag}`)
  const values = Array.from(value.values, Number)
  if (values.some((n) => !Number.isSafeInteger(n) || n < 0))
    throw invalidInput('Unsafe EER TIFF value')
  return values
}

const scalar = async (
  page: TiffDirectory,
  tag: number,
  fallback: number,
  options: AbortOptions,
) => {
  if (!page.getTagInfo?.(tag)) return fallback
  return (await numbers(page, tag, 1, options))[0] ?? 0
}

export interface EerStrip {
  readonly offset: number
  readonly length: number
  readonly row: number
  readonly rows: number
}

export const openEerFrames = async (source: ImageSource, options: AbortOptions) => {
  const tiff = await openTiffDocument(source, {
    ...options,
    maxInputBytes: 8 * 1024 ** 3,
    maxWidth: 8192,
    maxHeight: 8192,
    maxFrames: 4096,
  })
  const pages = tiff.topLevelDirectories
  const first = pages[0]
  if (!first) throw invalidInput('Missing EER frames')
  const { width, height } = first
  if (width * height > 4096 * 4096) throw limitExceeded('EER detector exceeds 16 megapixels')
  const orientation = await scalar(first, 274, 1, options)
  if (orientation < 1 || orientation > 8) throw invalidInput('Invalid EER orientation')
  const frames: EerStrip[][] = []
  const spans: EerStrip[] = []
  for (const page of pages) {
    throwIfAborted(options.signal)
    if (
      page.width !== width ||
      page.height !== height ||
      page.samplesPerPixel !== 1 ||
      page.bitsPerSample[0] !== 1 ||
      page.photometric !== 1 ||
      page.sampleFormats[0] !== 1 ||
      page.planar ||
      page.tiled ||
      page.subIfds.length ||
      page.compression !== 65001 ||
      (await scalar(page, 274, 1, options)) !== orientation ||
      (await scalar(page, 317, 1, options)) !== 1 ||
      (await scalar(page, 266, 1, options)) !== 1
    )
      throw unsupportedOperation(
        'Expected uniform, stripped EER TIFF frames with compression 65001',
      )
    const rowsPerStrip = await scalar(page, 278, height, options)
    if (!rowsPerStrip) throw invalidInput('Invalid EER RowsPerStrip')
    const count = Math.ceil(height / rowsPerStrip)
    if (count > 1024 || spans.length + count > 131072) throw limitExceeded('Too many EER strips')
    const offsets = await numbers(page, 273, count, options)
    const lengths = await numbers(page, 279, count, options)
    const frame: EerStrip[] = []
    for (let i = 0; i < count; i++) {
      const offset = offsets[i] ?? 0
      const length = lengths[i] ?? 0
      const row = i * rowsPerStrip
      const rows = Math.min(rowsPerStrip, height - row)
      // Each code advances 1 to 127 pixels in at most 11 bits. Falcon
      // strips can be zero-padded to a 128-bit boundary.
      if (
        offset < (tiff.bigTiff ? 16 : 8) ||
        offset > source.size - length ||
        length < (Math.ceil((rows * width) / 127) * 7) / 8 ||
        length > Math.ceil((rows * width * 11) / 8) + 16
      )
        throw invalidInput('Invalid EER strip extent')
      const strip = { offset, length, row, rows }
      frame.push(strip)
      spans.push(strip)
    }
    frames.push(frame)
  }
  let end = 0
  for (const strip of spans.sort((a, b) => a.offset - b.offset)) {
    if (strip.offset < end) throw invalidInput('Overlapping EER strips')
    end = strip.offset + strip.length
  }
  return { width, height, orientation, frames }
}
