import { throwIfAborted } from '../abort.ts'
import type { EncodeRequest } from '../codec.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import type { ImageSink } from '../sink.ts'
import {
  ascii,
  avifColorProperty,
  avifConfiguration,
  box,
  bytes32,
  concatenate,
  type EncodedAvifFrame,
  fullBox,
} from './avif-encode.ts'

const fileType = box('ftyp', ascii('avif'), bytes32(0), ascii('avifmif1miaf'))
const bytes16 = (value: number) => Uint8Array.of(value >>> 8, value)
const extents = (width: number, height: number) =>
  fullBox('ispe', concatenate([bytes32(width), bytes32(height)]))

const gridProperties = (
  { width, height, metadata }: EncodeRequest,
  tileSize: number,
  { color, colorConfiguration: config, monochrome, alpha }: EncodedAvifFrame,
) => {
  const depth = config.bitDepth ?? 8
  return box(
    'ipco',
    extents(width, height), // 1: canvas
    fullBox('pixi', monochrome ? Uint8Array.of(1, depth) : Uint8Array.of(3, depth, depth, depth)),
    avifColorProperty(config, metadata),
    extents(tileSize, tileSize), // 4: padded cell
    avifConfiguration(config, color.level, monochrome),
    ...(alpha
      ? [
          fullBox('pixi', Uint8Array.of(1, depth)), // 6: alpha
          fullBox('auxC', ascii('urn:mpeg:mpegB:cicp:systems:auxiliary:alpha\0')),
          avifConfiguration(config, alpha.level, true),
        ]
      : []),
  )
}

const itemInfo = (id: number, type: string, name: string, hidden = false) =>
  fullBox(
    'infe',
    concatenate([bytes16(id), bytes16(0), ascii(type), ascii(name), Uint8Array.of(0)]),
    2,
    hidden ? 1 : 0,
  )

const linkToPrimary = (id: number, type: 'auxl' | 'cdsc') =>
  box(type, bytes16(id), bytes16(1), bytes16(1))

const gridMetadata = (
  cells: number,
  alpha: boolean,
  exif: boolean,
  xmp: boolean,
  locations: Uint8Array,
  properties: Uint8Array,
) => {
  const imageCount = (cells + 1) * (alpha ? 2 : 1)
  const info: Uint8Array[] = []
  const references: Uint8Array[] = []
  // Each grid item has three properties. Each cell also needs its essential av1C.
  const associations = new Uint8Array(4 + imageCount * 7 - (alpha ? 2 : 1))
  const ipma = new DataView(associations.buffer)
  ipma.setUint32(0, imageCount)
  let at = 4
  const addGrid = (id: number, auxiliary: boolean) => {
    const name = auxiliary ? 'Alpha' : 'Color'
    info.push(itemInfo(id, 'grid', name))
    ipma.setUint16(at, id)
    associations.set(auxiliary ? [3, 1, 6, 7] : [3, 1, 2, 3], at + 2)
    at += 6

    // Row-major cells have consecutive item IDs and share all properties.
    const cellInfo = itemInfo(0, 'av01', name, true)
    const children = new Uint8Array(cells * cellInfo.length)
    const childView = new DataView(children.buffer)
    const targets = new Uint8Array(2 * cells)
    const targetView = new DataView(targets.buffer)
    const cellProperties = auxiliary ? [4, 4, 6, 0x88, 7] : [4, 4, 2, 0x85, 3]
    for (let i = 0; i < cells; i++) {
      const child = id + i + 1
      children.set(cellInfo, i * cellInfo.length)
      childView.setUint16(i * cellInfo.length + 12, child)
      targetView.setUint16(2 * i, child)
      ipma.setUint16(at, child)
      associations.set(cellProperties, at + 2)
      at += 7
    }
    info.push(children)
    references.push(box('dimg', bytes16(id), bytes16(cells), targets))
  }
  addGrid(1, false)
  if (alpha) {
    addGrid(cells + 2, true)
    references.push(linkToPrimary(cells + 2, 'auxl'))
  }
  let count = imageCount
  if (exif) {
    info.push(itemInfo(++count, 'Exif', 'Exif'))
    references.push(linkToPrimary(count, 'cdsc'))
  }
  if (xmp) {
    info.push(itemInfo(++count, 'mime', 'XMP\0application/rdf+xml\0', true))
    references.push(linkToPrimary(count, 'cdsc'))
  }
  return fullBox(
    'meta',
    concatenate([
      fullBox(
        'hdlr',
        concatenate([bytes32(0), ascii('pict'), new Uint8Array(12), ascii('PureJsImage\0')]),
      ),
      fullBox('pitm', bytes16(1)),
      fullBox('iloc', locations),
      fullBox('iinf', concatenate([bytes16(count), ...info])),
      fullBox('iref', concatenate(references)),
      box('iprp', properties, fullBox('ipma', associations)),
    ]),
  )
}

// Store one offset and length per coded cell. The trailing meta box lets
// non-seekable sinks receive each tile immediately without staging its bytes.
export const createAvifGridMux = (
  sink: ImageSink,
  request: EncodeRequest,
  tileSize: number,
  columns: number,
  rows: number,
  alpha: boolean,
) => {
  const { width, height, signal, metadata } = request
  const cells = columns * rows
  const { exif, xmp } = metadata ?? {}
  const imageCount = (cells + 1) * (alpha ? 2 : 1)
  const count = imageCount + (exif ? 1 : 0) + (xmp ? 1 : 0)
  if (count > 65535) throw limitExceeded('AVIF grid exceeds 16-bit item count')
  const locations = new Uint8Array(4 + 14 * count)
  const iloc = new DataView(locations.buffer)
  iloc.setUint16(0, 0x4400) // 32-bit offsets and lengths, no base offsets
  iloc.setUint16(2, count)
  let position = 0
  let index = 0
  let properties: Uint8Array | undefined
  let finished = false
  const write = async (bytes: Uint8Array) => {
    throwIfAborted(signal)
    await sink.write(bytes)
    position += bytes.length
  }
  const startData = async (size: number) => {
    if (position + 8 + size > 0xffff_ffff)
      throw limitExceeded('AVIF grid data exceeds 32-bit item offsets')
    await write(concatenate([bytes32(size + 8), ascii('mdat')]))
  }
  const item = async (id: number, bytes: Uint8Array, prefix?: Uint8Array) => {
    const offset = 4 + (id - 1) * 14
    iloc.setUint16(offset, id)
    iloc.setUint16(offset + 4, 1) // one extent
    iloc.setUint32(offset + 6, position)
    iloc.setUint32(offset + 10, bytes.length + (prefix?.length ?? 0))
    if (prefix) await write(prefix)
    await write(bytes)
  }
  return {
    async append(tile: EncodedAvifFrame) {
      if (finished || index >= cells || Boolean(tile.alpha) !== alpha)
        throw invalidInput('Unexpected AVIF grid cell')
      if (!properties) {
        properties = gridProperties(request, tileSize, tile)
        await write(fileType)
      }
      await startData(tile.color.bytes.length + (tile.alpha?.bytes.length ?? 0))
      await item(index + 2, tile.color.bytes)
      if (tile.alpha) await item(cells + index + 3, tile.alpha.bytes)
      index++
    },
    async finish() {
      if (finished || !properties || index !== cells) throw invalidInput('Incomplete AVIF grid')
      finished = true
      const wide = width > 65535 || height > 65535
      const field = wide ? bytes32 : bytes16
      const descriptor = concatenate([
        Uint8Array.of(0, wide ? 1 : 0, rows - 1, columns - 1),
        field(width),
        field(height),
      ])
      await startData(
        descriptor.length * (alpha ? 2 : 1) + (exif ? exif.length + 4 : 0) + (xmp?.length ?? 0),
      )
      await item(1, descriptor)
      if (alpha) await item(cells + 2, descriptor)
      let id = imageCount
      if (exif) await item(++id, exif, bytes32(0))
      if (xmp) await item(++id, xmp)
      await write(gridMetadata(cells, alpha, Boolean(exif), Boolean(xmp), locations, properties))
    },
  }
}
