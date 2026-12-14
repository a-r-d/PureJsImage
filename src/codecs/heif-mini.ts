import { invalidInput, unsupportedOperation } from '../errors.ts'
import { readExactly } from '../source.ts'
import type { Property } from './heif.ts'
import type { IsobmffBox, IsobmffMeta, IsobmffPropertyParser, IsobmffReader } from './isobmff.ts'

// ISO/IEC 23008-12 MinimizedImageBox. The simple HEVC layout needs at most
// 23 header bytes, even with 15-bit dimensions, explicit CICP and codec types.
const miniHeader = (bytes: Uint8Array, length: number, legacy: boolean) => {
  let position = 0
  const bits = (count: number): number => {
    let result = 0
    for (let i = 0; i < count; i++) {
      const byte = bytes[position >>> 3]
      if (byte === undefined) throw invalidInput('Truncated HEIF mini header')
      result = result * 2 + ((byte >>> (7 - (position & 7))) & 1)
      position++
    }
    return result
  }
  if (bits(2)) throw unsupportedOperation('Unsupported HEIF mini version')
  const explicitCodec = bits(1)
  if (bits(1)) throw unsupportedOperation('Floating-point HEIF mini images are unsupported')
  const fullRange = bits(1)
  if (bits(1)) throw unsupportedOperation('HEIF mini alpha is unsupported')
  const explicitColor = bits(1)
  if (bits(4)) throw unsupportedOperation('HEIF mini HDR, ICC, EXIF and XMP chunks are unsupported')
  const chroma = bits(2)
  const orientation = bits(3) + 1
  const largeDimensions = bits(1)
  if (legacy && (!largeDimensions || explicitCodec || explicitColor || chroma !== 1))
    return undefined
  const dimensionBits = !legacy && largeDimensions ? 15 : 7
  const width = bits(dimensionBits) + 1
  const height = bits(dimensionBits) + 1
  // Chroma siting is carried separately in the HEVC VUI. As for regular
  // hvc1 items, the current reconstruction uses nearest-neighbour chroma.
  if (chroma === 1 || chroma === 2) bits(1)
  if (chroma === 1) bits(1)
  const bitDepth = bits(1) ? 9 + bits(3) : 8
  const primaries = explicitColor ? bits(8) : 1
  const transfer = explicitColor ? bits(8) : 13
  const matrix = explicitColor ? bits(8) : chroma === 0 ? 2 : 6
  if (explicitCodec && (bits(32) !== 0x68766331 || bits(32) !== 0x68766343))
    throw unsupportedOperation('HEIF mini requires hvc1 and hvcC')
  const firstSizeFlag = bits(1)
  const secondSizeFlag = bits(1)
  const largeConfig = legacy ? secondSizeFlag : firstSizeFlag
  const largeItem = legacy ? firstSizeFlag : secondSizeFlag
  if (legacy && (bitDepth !== 8 || !largeConfig || largeItem)) return undefined
  const configSize = bits(largeConfig ? 12 : 3)
  const itemSize = bits(largeItem ? 28 : 15) + 1
  if (bits((8 - (position & 7)) & 7)) return undefined
  const headerSize = position / 8
  if (!configSize || headerSize + configSize + itemSize !== length) return undefined
  return {
    width,
    height,
    orientation,
    chroma,
    bitDepth,
    primaries,
    transfer,
    matrix,
    fullRange,
    configSize,
    itemSize,
    headerSize,
  }
}

export const parseHeifMini = async (
  reader: IsobmffReader,
  mini: IsobmffBox,
  minorBrand: string,
  parseProperty: IsobmffPropertyParser<Property>,
  colorProperty: (
    primaries: number,
    transferCharacteristics: number,
    matrixCoefficients: number,
    fullRange: boolean,
  ) => Property,
): Promise<IsobmffMeta<Property>> => {
  if (minorBrand !== 'heic' && minorBrand !== 'heix')
    throw unsupportedOperation('HEIF mini requires an HEVC minor brand')
  const length = mini.end - mini.contentStart
  const bytes = await readExactly(reader.source, mini.contentStart, Math.min(23, length))
  // Early HEVC mini writers signalled compact dimensions with a one and
  // reversed the two size flags. Require an exact fit in either syntax.
  const header = miniHeader(bytes, length, false) ?? miniHeader(bytes, length, true)
  if (!header) throw invalidInput('HEIF mini chunk sizes do not match the box')
  const start = mini.contentStart + header.headerSize
  const offset = start + header.configSize
  const config = await parseProperty(reader, {
    type: 'hvcC',
    start,
    contentStart: start,
    end: offset,
  })
  if (
    config.type !== 'hvcC' ||
    config.configuration.chromaSubsampling !== ['400', '420', '422', '444'][header.chroma]
  )
    throw invalidInput('HEIF mini chroma format does not match hvcC')

  const properties: Property[] = [
    { type: 'ispe', width: header.width, height: header.height },
    { type: 'pixi', bitDepth: header.bitDepth },
    config,
    colorProperty(header.primaries, header.transfer, header.matrix, header.fullRange === 1),
  ]
  const { orientation } = header
  if (orientation === 3) properties.push({ type: 'irot', angle: 2 })
  if (orientation === 6) properties.push({ type: 'irot', angle: 3 })
  if (orientation >= 5 && orientation !== 6) properties.push({ type: 'irot', angle: 1 })
  if (orientation === 2 || orientation === 7) properties.push({ type: 'imir', axis: 1 })
  if (orientation === 4 || orientation === 5) properties.push({ type: 'imir', axis: 0 })

  // Expose the same logical item as a normal meta box without copying the payload.
  return {
    primaryItemId: 1,
    items: new Map([[1, { id: 1, type: 'hvc1', protectionIndex: 0 }]]),
    locations: new Map([
      [
        1,
        {
          itemId: 1,
          constructionMethod: 0,
          dataReferenceIndex: 0,
          baseOffset: 0,
          extents: [{ offset, length: header.itemSize }],
        },
      ],
    ]),
    properties,
    associations: new Map([[1, properties.map((_, i) => ({ index: i + 1, essential: true }))]]),
    references: [],
    groups: [],
  }
}
