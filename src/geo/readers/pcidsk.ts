import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { normalizeScientificMetadataObject } from '../../scientific/dataset.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { GeoAffineTransform } from '../contracts.ts'
import type { GeoRasterReader } from './index.ts'
import { decimal, type PciSegment, pcidskTiles } from './pcidsk-tiles.ts'
import { ascii } from './terrain-grid.ts'
import { tiledRasterDocument } from './tiled-raster.ts'

const signature = 'PCIDSK  '
const descriptor = Object.freeze({
  id: 'purejsimage/geo/pcidsk',
  version: '1.0.0',
  format: 'PCIDSK',
  extensions: Object.freeze(['pix']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ regionReads: true }),
})

function block(text: string) {
  const n = decimal(text)
  if (n < 1 || !Number.isSafeInteger(n * 512)) throw invalidInput('Invalid PCIDSK sector')
  return (n - 1) * 512
}

function georeference(text: string) {
  const mode = text.slice(0, 16).trim()
  if (
    (mode !== 'POLYNOMIAL' && mode !== 'PROJECTION') ||
    text.slice(16, 32).trim() !== 'PIXEL' ||
    decimal(text.slice(48, 56)) !== 3 ||
    decimal(text.slice(56, 64)) !== 3
  )
    throw unsupportedOperation('Expected a PCIDSK affine pixel transform')
  const coefficient = (pos: number) => {
    const field = text
      .slice(pos, pos + 26)
      .trim()
      .replace('D', 'E')
    if (
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?$/u.test(field) ||
      !Number.isFinite(Number(field))
    )
      throw invalidInput('Invalid PCIDSK affine coefficient')
    return Number(field)
  }
  const x = mode === 'POLYNOMIAL' ? 212 : 1980,
    y = mode === 'POLYNOMIAL' ? 1642 : 2526
  const transform: GeoAffineTransform = [
    coefficient(x + 26),
    coefficient(x + 52),
    coefficient(x),
    coefficient(y + 26),
    coefficient(y + 52),
    coefficient(y),
  ]
  if (transform[0] <= 0 || transform[4] >= 0 || transform[1] || transform[3])
    throw unsupportedOperation('Expected north-up PCIDSK coordinates')
  return { transform, projection: text.slice(32, 48).trim() }
}

function planes(source: ImageSource, start: number, bands: number, width: number, height: number) {
  const tileWidth = Math.min(width, 4096)
  const cols = Math.ceil(width / tileWidth)
  const stride = width * height
  return {
    organization: 'contiguous' as const,
    tileWidth,
    tileHeight: 1,
    async readTile(index: number, w: number, _h: number, request: AbortOptions) {
      const pos = start + Math.floor(index / cols) * width + (index % cols) * tileWidth
      if (bands === 1) return readExactly(source, pos, w, request)
      const data = new Uint8Array(w * bands)
      for (let band = 0; band < bands; band++) {
        const row = await readExactly(source, pos + stride * band, w, request)
        for (let x = 0, i = band; x < w; x++, i += bands) data[i] = row[x] ?? 0
      }
      return data
    },
  }
}

const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    const { source } = context.primary
    return {
      confidence:
        source.size >= 8 && ascii(await readExactly(source, 0, 8, context)) === signature
          ? 0.99
          : 0,
    }
  },
  async open(context) {
    const { source } = context.primary
    const text = async (p: number, n: number) => ascii(await readExactly(source, p, n, context))
    const head = await text(0, 512)
    if (!head.startsWith(signature)) throw unsupportedOperation('Expected PCIDSK header')
    const layout = head.slice(360, 368).trim()
    const bands = decimal(head.slice(376, 384)),
      width = decimal(head.slice(384, 392)),
      height = decimal(head.slice(392, 400))
    if (width <= 0 || height <= 0 || !Number.isSafeInteger(width * height * bands))
      throw invalidInput('Invalid PCIDSK dimensions')
    if (
      (layout !== 'BAND' && layout !== 'FILE') ||
      bands < 1 ||
      bands > 4 ||
      (layout === 'FILE' && bands !== 1) ||
      decimal(head.slice(464, 468)) !== bands
    )
      throw unsupportedOperation('Expected PCIDSK byte planes or one internal tiled byte layer')
    const imageHeader = block(head.slice(336, 352)),
      headerBlocks = decimal(head.slice(352, 360))
    const pointers = block(head.slice(440, 456)),
      pointerBlocks = decimal(head.slice(456, 464))
    if (pointerBlocks > 256) throw limitExceeded('PCIDSK segment table exceeds 128 KiB')
    if (
      imageHeader < 512 ||
      headerBlocks < bands * 2 ||
      pointers < imageHeader + headerBlocks * 512 ||
      pointerBlocks < 1
    )
      throw invalidInput('Invalid PCIDSK header layout')
    const tableEnd = pointers + 512 * pointerBlocks
    const data = block(head.slice(304, 320)),
      blocks = decimal(head.slice(320, 336))
    if (
      data < tableEnd ||
      blocks < 0 ||
      !Number.isSafeInteger(data + blocks * 512) ||
      (layout === 'FILE'
        ? blocks !== 0
        : blocks * 512 < width * height * bands || data + width * height * bands > source.size)
    )
      throw invalidInput('Invalid PCIDSK image extent')
    for (let i = 0; i < bands; i++) {
      const image = await text(imageHeader + i * 1024, 300)
      const file = image.slice(64, 128).trim()
      if (image.slice(160, 168).trim() !== '8U' || file !== (layout === 'FILE' ? '/SIS=0' : ''))
        throw unsupportedOperation('Unsupported PCIDSK sample type or external image')
      if (
        layout === 'FILE' &&
        (decimal(image.slice(250, 258)) !== 0 ||
          decimal(image.slice(258, 266)) !== 0 ||
          decimal(image.slice(266, 274)) !== width ||
          decimal(image.slice(274, 282)) !== height ||
          decimal(image.slice(282, 290)) !== 1)
      )
        throw unsupportedOperation('Expected full PCIDSK internal layer')
    }
    const table = await text(pointers, pointerBlocks * 512)
    const segments = new Map<number, PciSegment>()
    let map: PciSegment | undefined, dir: PciSegment | undefined, metadata: PciSegment | undefined
    for (let i = 0; i < table.length; i += 32) {
      if (table[i] !== 'A') continue
      const type = decimal(table.slice(i + 1, i + 4)),
        name = table.slice(i + 4, i + 12).trim()
      const base = block(table.slice(i + 12, i + 23)),
        capacity = (decimal(table.slice(i + 23, i + 32)) - 2) * 512
      if (base < data + blocks * 512 || capacity < 0)
        throw invalidInput('Invalid PCIDSK segment extent')
      const segment = { type, name, start: base + 1024, capacity }
      segments.set(i / 32 + 1, segment)
      if (type === 150) {
        if (map) throw unsupportedOperation('Ambiguous PCIDSK georeferencing')
        map = segment
      }
      if (type === 182 && (name === 'SysBMDir' || name === 'TileDir')) {
        if (dir) throw unsupportedOperation('Ambiguous PCIDSK tile directory')
        dir = segment
      }
      if (type === 182 && name === 'METADATA') {
        if (metadata) throw unsupportedOperation('Ambiguous PCIDSK metadata')
        metadata = segment
      }
    }
    let end = 0
    for (const s of [...segments.values()].sort((a, b) => a.start - b.start)) {
      if (s.start - 1024 < end) throw invalidInput('Overlapping PCIDSK segments')
      end = s.start + s.capacity
    }
    if (metadata) {
      if (metadata.capacity > 1048576) throw limitExceeded('PCIDSK metadata exceeds 1 MiB')
      const meta = (await text(metadata.start, metadata.capacity)).split('\0', 1)[0] ?? ''
      if (/NO_?DATA/iu.test(meta))
        throw unsupportedOperation('PCIDSK no-data metadata is unsupported')
    }
    if (!map || map.capacity < 3072) throw unsupportedOperation('Missing PCIDSK georeferencing')
    const { transform, projection } = georeference(await text(map.start, 3072))
    throwIfAborted(context.signal)
    if (layout === 'FILE' && !dir) throw unsupportedOperation('Missing PCIDSK tile directory')
    const storage =
      layout === 'FILE' && dir
        ? await pcidskTiles(source, dir, segments, width, height, context)
        : planes(source, data, bands, width, height)
    return tiledRasterDocument(context, descriptor, 'pcidsk', {
      width,
      height,
      type: 'uint8',
      bands: Array.from({ length: bands }, () => 'undefined' as const),
      bandNames: Array.from({ length: bands }, (_, i) => `band-${i + 1}`),
      noData: undefined,
      transform,
      compression: 'none',
      metadata: normalizeScientificMetadataObject({
        projection,
        layout,
        ...(layout === 'FILE' ? { directory: dir?.name } : {}),
      }),
      ...storage,
    })
  },
}
export const pcidskReader = Object.freeze(reader)
