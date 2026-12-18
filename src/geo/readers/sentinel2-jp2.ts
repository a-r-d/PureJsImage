import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import {
  componentValueAt,
  nativeGraySample,
  reconstructTile,
} from '../../codecs/jpeg2000-decode.ts'
import { be16, be32, inspectJpeg2000 } from '../../codecs/jpeg2000-metadata.ts'
import { qualifyJpeg2000Codestream } from '../../codecs/jpeg2000-native.ts'
import { parseCodestream } from '../../codecs/jpeg2000-packets.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { defaultImageLimits } from '../../limits.ts'
import type { ScientificMetadataObject } from '../../scientific/dataset.ts'
import { bindImageSourceSignal, type ImageSource, readExactly } from '../../source.ts'
import { tileDataset } from './tiled-raster.ts'

interface Part {
  readonly offset: number
  readonly length: number
}

// Index the SOT records of the selected band. Skip packet bodies by Psot.
// Contiguous parts allow one read per selected tile, including split resolutions.
async function indexParts(
  source: ImageSource,
  start: number,
  end: number,
  count: number,
  options: AbortOptions,
) {
  const parts = new Map<number, Part>()
  let offset = start
  let pending = 0,
    next = 0,
    total = 0,
    tileStart = 0
  while (offset < end - 2) {
    throwIfAborted(options.signal)
    if (offset + 14 > end - 2) throw invalidInput('Truncated Sentinel-2 tile part')
    const h = await readExactly(source, offset, 12, options)
    const index = be16(h, 4),
      length = be32(h, 6)
    if (be16(h, 0) !== 0xff90 || be16(h, 2) !== 10 || index >= count || parts.has(index))
      throw invalidInput('Invalid Sentinel-2 tile index')
    const countInHeader = h[11] || 1
    if (countInHeader > 16 || !length)
      throw unsupportedOperation('Sentinel-2 requires at most 16 sized parts per tile')
    if (next === 0) {
      pending = index
      total = countInHeader
      tileStart = offset
    }
    if (pending !== index || h[10] !== next || countInHeader !== total)
      throw invalidInput('Inconsistent Sentinel-2 tile parts')
    if (length < 14 || offset + length > end - 2)
      throw invalidInput('Invalid Sentinel-2 tile extent')
    offset += length
    if (offset - tileStart > 16 * 1024 * 1024)
      throw limitExceeded('Sentinel-2 encoded tile exceeds 16 MiB')
    if (++next === total) {
      parts.set(index, { offset: tileStart, length: offset - tileStart })
      next = 0
    }
  }
  if (
    next !== 0 ||
    parts.size !== count ||
    offset !== end - 2 ||
    be16(await readExactly(source, offset, 2, options), 0) !== 0xffd9
  )
    throw invalidInput('Incomplete Sentinel-2 tile sequence')
  return parts
}

export async function openSentinelBand(
  source: ImageSource,
  width: number,
  height: number,
  type: 'uint8' | 'uint16',
  noData: number | undefined,
  metadata: ScientificMetadataObject,
  options: AbortOptions,
) {
  const { size, container, firstTileOffset, tiles, lossless } = await inspectJpeg2000(
    bindImageSourceSignal(source, options.signal),
    defaultImageLimits,
    65536,
  )
  const { tileWidth, tileHeight } = size
  const spec = size.components[0]
  if (container.width !== width || container.height !== height)
    throw invalidInput('Sentinel-2 JP2 dimensions disagree with tile metadata')
  if (
    lossless === false ||
    container.palette ||
    container.colorSpace !== 'gray' ||
    container.components !== 1 ||
    !spec ||
    spec.signed ||
    (type === 'uint8' ? spec.precision !== 8 : spec.precision !== 15 && spec.precision !== 16) ||
    spec.xSampling !== 1 ||
    spec.ySampling !== 1 ||
    size.xOrigin ||
    size.yOrigin ||
    size.tileXOrigin ||
    size.tileYOrigin
  )
    throw unsupportedOperation(
      `Expected a reversible unsigned ${type === 'uint8' ? '8' : '15- or 16'}-bit grayscale Sentinel-2 JP2`,
    )
  if (tileWidth * tileHeight > 4194304 || tiles > 4096)
    throw limitExceeded('Sentinel-2 tile dimensions or count exceed limits')
  const start = container.codestreamOffset
  const header = await readExactly(source, start, firstTileOffset - start, options)
  let parts: Map<number, Part> | undefined
  const dataset = tileDataset({
    width,
    height,
    tileWidth,
    tileHeight,
    type,
    bands: ['gray'],
    transform: undefined,
    noData,
    compression: 'JPEG 2000',
    metadata,
    async readTile(index, w, h, request) {
      parts ??= await indexParts(
        source,
        firstTileOffset,
        start + container.codestreamLength,
        tiles,
        request,
      )
      const part = parts.get(index)
      if (!part) throw invalidInput('Missing Sentinel-2 tile')
      const bytes = new Uint8Array(header.length + part.length + 2)
      bytes.set(header)
      bytes.set(await readExactly(source, part.offset, part.length, request), header.length)
      bytes.set([255, 217], bytes.length - 2)
      throwIfAborted(request.signal)
      const parsed = parseCodestream(bytes, defaultImageLimits, { isolatedTileIndex: index })
      const tile = parsed.tiles[0]
      if (!tile || tile.x1 - tile.x0 !== w || tile.y1 - tile.y0 !== h)
        throw invalidInput('Sentinel-2 tile bounds changed')
      if (!qualifyJpeg2000Codestream(parsed).bitPreserving)
        throw unsupportedOperation('Sentinel-2 requires complete reversible coding')
      const component = reconstructTile(bytes, parsed, tile, 1).components[0]
      if (!component) throw invalidInput('Missing Sentinel-2 samples')
      let i = 0
      if (type === 'uint8') {
        const data = new Uint8Array(w * h)
        for (let y = tile.y0; y < tile.y1; y++)
          for (let x = tile.x0; x < tile.x1; x++)
            data[i++] = nativeGraySample(componentValueAt(component, spec, x, y), spec)
        return data
      }
      const data = new Uint8Array(2 * w * h)
      const view = new DataView(data.buffer)
      for (let y = tile.y0; y < tile.y1; y++)
        for (let x = tile.x0; x < tile.x1; x++, i += 2)
          view.setUint16(i, nativeGraySample(componentValueAt(component, spec, x, y), spec))
      return data
    },
  })
  return {
    dataset,
    storage: {
      organization: 'tiled' as const,
      chunkShape: [tileHeight, tileWidth],
      compression: 'JPEG 2000',
    },
  }
}
