import { isTiff } from '../../codecs/tiff-signature.ts'
import { readExactly } from '../../source.ts'
import { parseXmlDocument, type XmlElement } from '../../xml.ts'
import type { ScientificOpenContext } from '../reader.ts'
import { viewOf } from '../readers/microscopy-shared.ts'

// A slide can contain hundreds of IFDs. Probe only the first entry table and
// a short prefix of its ASCII ImageDescription or XMP bytes, even at EOF.
export const probeTiffTags = async (
  context: Readonly<ScientificOpenContext>,
  options: {
    readonly textTag?: 270 | 700
    readonly requireBigTiff?: boolean
    readonly maxDescriptionBytes: number
    readonly requireTiles: boolean
    readonly softwarePrefix?: string
    readonly descriptionLimit?: number
  },
): Promise<string | undefined> => {
  const source = context.primary.source
  const { softwarePrefix, textTag = 270 } = options
  if (source.size < 16) return undefined
  const header = await readExactly(source, 0, 16, context)
  if (!isTiff(header)) return undefined
  const little = header[0] === 0x49
  const view = viewOf(header)
  const big = view.getUint16(2, little) === 43
  if (options.requireBigTiff && !big) return undefined
  if (big && (view.getUint16(4, little) !== 8 || view.getUint16(6, little) !== 0)) return undefined
  const word = (table: DataView, pos: number) =>
    big ? Number(table.getBigUint64(pos, little)) : table.getUint32(pos, little)
  const offset = word(view, big ? 8 : 4)
  const countWidth = big ? 8 : 2
  if (offset < (big ? 16 : 8) || offset > source.size - countWidth) return undefined
  const countData = viewOf(await readExactly(source, offset, countWidth, context))
  const count = big ? word(countData, 0) : countData.getUint16(0, little)
  const stride = big ? 20 : 12
  if (count === 0 || count > 512 || count * stride > source.size - offset - countWidth)
    return undefined
  const tags = viewOf(await readExactly(source, offset + countWidth, count * stride, context))
  let description: number | undefined
  let software: number | undefined
  let tileWidth = false
  let tileHeight = false
  for (let pos = 0; pos < tags.byteLength; pos += stride) {
    const tag = tags.getUint16(pos, little)
    if (tag === 322) tileWidth = true
    if (tag === 323) tileHeight = true
    if (tag === textTag) {
      if (description !== undefined) return undefined
      description = pos
    }
    if (tag === 305 && softwarePrefix) {
      if (software !== undefined) return undefined
      software = pos
    }
  }
  if ((options.requireTiles && (!tileWidth || !tileHeight)) || description === undefined)
    return undefined
  const range = (pos: number, maxLength: number, prefixLength: number, fieldType = 2) => {
    if (tags.getUint16(pos + 2, little) !== fieldType) return undefined
    const size = word(tags, pos + 4)
    if (size < 1 || size > maxLength) return undefined
    const valuePos = pos + (big ? 12 : 8)
    const start = size <= (big ? 8 : 4) ? offset + countWidth + valuePos : word(tags, valuePos)
    if (start < (big ? 16 : 8) || start > source.size - size) return undefined
    return { start, length: Math.min(prefixLength, size) }
  }
  // Resolve both offsets before the next read can reuse the entry table buffer.
  const xml = range(
    description,
    options.descriptionLimit ?? 4 * 1024 * 1024,
    options.maxDescriptionBytes,
    textTag === 700 ? 1 : 2,
  )
  if (!xml) return undefined
  const decoder = new TextDecoder()
  if (softwarePrefix) {
    if (software === undefined) return undefined
    const prefix = range(software, 4 * 1024 * 1024, softwarePrefix.length)
    if (
      !prefix ||
      decoder.decode(await readExactly(source, prefix.start, prefix.length, context)) !==
        softwarePrefix
    )
      return undefined
  }
  return decoder.decode(await readExactly(source, xml.start, xml.length, context))
}

export const probeSlideXml = async (
  context: Readonly<ScientificOpenContext>,
  descriptionLimit: number,
  softwarePrefix?: string,
): Promise<XmlElement | undefined> => {
  const xml = await probeTiffTags(context, {
    requireTiles: true,
    maxDescriptionBytes: 2048,
    descriptionLimit,
    ...(softwarePrefix ? { softwarePrefix } : {}),
  })
  const root = xml?.match(/^\s*(?:<\?xml\s[^?]*\?>\s*)?(<[A-Za-z_][\w.:-]*\s[^>]*)>/u)?.[1]
  if (!root) return undefined
  try {
    return parseXmlDocument(`${root}/>`)
  } catch {
    return undefined
  }
}
