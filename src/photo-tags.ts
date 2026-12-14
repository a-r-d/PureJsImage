import { invalidInput, limitExceeded } from './errors.ts'

const utf8 = new TextEncoder()
export interface JpegTags {
  readonly description?: string
  readonly artist?: string
  readonly copyright?: string
  readonly software?: string
  readonly orientation?: number
}
export function directory(tags: JpegTags, dpi?: number) {
  if (!tags || typeof tags !== 'object' || Array.isArray(tags))
    throw invalidInput('Expected JPEG EXIF tags')
  const fields: { tag: number; type: number; value: Uint8Array }[] = []
  for (const [name, tag] of [
    ['description', 270],
    ['software', 305],
    ['artist', 315],
    ['copyright', 33432],
  ] as const) {
    const value = tags[name]
    if (value === undefined) continue
    if (typeof value !== 'string' || value.length > 65526 || !/^[ -~]+$/.test(value))
      throw invalidInput('EXIF text requires printable ASCII')
    fields.push({ tag, type: 2, value: utf8.encode(`${value}\0`) })
  }
  const o = tags.orientation
  if (o !== undefined) {
    if (!Number.isInteger(o) || o < 1 || o > 8) throw invalidInput('Invalid EXIF orientation')
    fields.push({ tag: 274, type: 3, value: Uint8Array.of(0, o) })
  }
  if (dpi !== undefined) {
    const value = Uint8Array.of(0, 0, dpi >> 8, dpi & 255, 0, 0, 0, 1)
    for (const tag of [282, 283]) fields.push({ tag, type: 5, value })
    fields.push({ tag: 296, type: 3, value: Uint8Array.of(0, 2) })
  }
  fields.sort((a, b) => a.tag - b.tag)
  let offset = 14 + 12 * fields.length
  const length = fields.reduce(
    (n, f) => n + (f.value.length > 4 ? f.value.length + (f.value.length % 2) : 0),
    offset,
  )
  if (length > 65527) throw limitExceeded('EXIF exceeds one JPEG APP1 segment')
  const bytes = new Uint8Array(length)
  bytes.set([77, 77, 0, 42, 0, 0, 0, 8, 0, fields.length])
  const view = new DataView(bytes.buffer)
  let entry = 10
  for (const { tag, type, value } of fields) {
    view.setUint16(entry, tag)
    view.setUint16(entry + 2, type)
    view.setUint32(entry + 4, type === 2 ? value.length : 1)
    if (value.length <= 4) bytes.set(value, entry + 8)
    else {
      view.setUint32(entry + 8, offset)
      bytes.set(value, offset)
      offset += value.length + (value.length % 2)
    }
    entry += 12
  }
  return bytes
}
