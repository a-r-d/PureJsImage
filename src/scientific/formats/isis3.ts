import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import type { ScientificOpenContext } from '../reader.ts'
import { imageAxes, imageRecords, imageStrides } from './planetary-image.ts'
import {
  type PvlNode,
  planetaryPayload,
  pvlChild,
  pvlField,
  pvlInteger,
  pvlNumber,
  pvlText,
  readPvl,
} from './planetary-pvl.ts'

const realCode = (word: number) => {
  const bits = new DataView(new ArrayBuffer(4))
  bits.setUint32(0, word)
  return bits.getFloat32(0)
}

const specialNames = [
  'null',
  'lowRepresentationSaturation',
  'lowInstrumentSaturation',
  'highInstrumentSaturation',
  'highRepresentationSaturation',
]
const pixels = (dataType: string) => {
  const names = specialNames
  switch (dataType) {
    case 'UNSIGNEDBYTE':
      // Legacy 8-bit cubes collapse null and low saturations into zero.
      return {
        sampleType: 'uint8',
        special: [0, 255],
        names: ['nullOrLowSaturation', 'highSaturation'],
      } as const
    case 'SIGNEDWORD':
      return {
        sampleType: 'int16',
        special: [-32768, -32767, -32766, -32765, -32764],
        names,
      } as const
    case 'UNSIGNEDWORD':
      return { sampleType: 'uint16', special: [0, 1, 2, 65534, 65535], names } as const
    case 'REAL':
      return {
        sampleType: 'float32',
        special: [0xff7ffffb, 0xff7ffffc, 0xff7ffffd, 0xff7ffffe, 0xff7fffff].map(realCode),
        names,
      } as const
    default:
      throw unsupportedOperation('Unsupported ISIS3 pixel type')
  }
}

type TileLayout = {
  width: number
  height: number
  bands: number
  tileWidth: number
  tileHeight: number
  bytes: number
  offset: number
}

const tileSource = (source: ImageSource, layout: TileLayout) => {
  const { width, height, bands, tileWidth, tileHeight, bytes, offset } = layout
  const across = Math.ceil(width / tileWidth),
    down = Math.ceil(height / tileHeight)
  const end = offset + across * down * bands * tileWidth * tileHeight * bytes
  if (!Number.isSafeInteger(end)) throw limitExceeded('ISIS3 tile offsets exceed safe integers')
  if (end > source.size) throw invalidInput('Truncated ISIS3 tiles')
  // A one-sample logical gap stops the common reader combining full-width
  // rows. Read only the horizontal subranges of intersecting padded tiles.
  const stride = width + 1
  const size = stride * height * bands * bytes
  if (!Number.isSafeInteger(size)) throw limitExceeded('ISIS3 logical extent exceeds safe integers')
  const packed: ImageSource = {
    size,
    async read(at, length, options) {
      const row = Math.floor(at / (stride * bytes))
      const y = row % height
      const band = Math.floor(row / height)
      const start = (at / bytes) % stride
      const stop = start + length / bytes
      if (at < 0 || length < 1 || at % bytes || length % bytes || band >= bands || stop > width)
        throw invalidInput('Invalid ISIS3 tile selection')
      const rowTile = (band * down + Math.floor(y / tileHeight)) * across
      let output: Uint8Array | undefined
      for (let x = start; x < stop; ) {
        throwIfAborted(options?.signal)
        const tile = rowTile + Math.floor(x / tileWidth)
        const span = Math.min(stop - x, tileWidth - (x % tileWidth)) * bytes
        const position =
          offset + ((tile * tileHeight + (y % tileHeight)) * tileWidth + (x % tileWidth)) * bytes
        if (span === length) return source.read(position, span, options)
        output ??= new Uint8Array(length)
        output.set(await readExactly(source, position, span, options), (x - start) * bytes)
        x += span / bytes
      }
      if (!output) throw invalidInput('Empty ISIS3 tile selection')
      return output
    },
  }
  return {
    source: packed,
    dataOffset: 0,
    axisStrides: bands > 1 ? [1, stride, stride * height] : [1, stride],
  }
}

const mappingFields = (cube: PvlNode, axes: ScientificAxisDescriptor[], resourceId: string) => {
  if (!cube.children.some((c) => c.name === 'MAPPING')) return null
  const mapping = pvlChild(cube, 'GROUP', 'MAPPING')
  const projectionName = pvlText(mapping, 'PROJECTIONNAME'),
    targetName = pvlText(mapping, 'TARGETNAME')
  const pixelResolution = pvlField(mapping, 'PIXELRESOLUTION') ?? null
  if (
    pixelResolution &&
    /<\s*(?:m|meters?)\s*\/\s*pixel\s*>$/iu.test(pixelResolution) &&
    mapping.fields.has('UPPERLEFTCORNERX') &&
    mapping.fields.has('UPPERLEFTCORNERY')
  ) {
    const step = pvlNumber(mapping, 'PIXELRESOLUTION')
    if (step <= 0) throw invalidInput('Invalid ISIS3 pixel resolution')
    const cornerX = pvlNumber(mapping, 'UPPERLEFTCORNERX'),
      cornerY = pvlNumber(mapping, 'UPPERLEFTCORNERY')
    const calibration = {
      kind: 'derived',
      resourceId,
      locator: 'IsisCube.Mapping',
      formula: 'UpperLeftCorner + signed PixelResolution * (index + 0.5)',
    } as const
    const [x, y] = axes
    if (x && y) {
      axes[0] = {
        ...x,
        unit: 'm',
        coordinates: { type: 'linear', origin: cornerX + step / 2, step },
        calibration,
      }
      axes[1] = {
        ...y,
        unit: 'm',
        coordinates: { type: 'linear', origin: cornerY - step / 2, step: -step },
        calibration,
      }
    }
  }
  return { projectionName, targetName, pixelResolution }
}

export const openIsis3Core = async (context: ScientificOpenContext) => {
  const { root, labelBytes } = await readPvl(context)
  const cube = pvlChild(root, 'OBJECT', 'ISISCUBE')
  const core = pvlChild(cube, 'OBJECT', 'CORE')
  const dimensions = pvlChild(core, 'GROUP', 'DIMENSIONS')
  const pixelGroup = pvlChild(core, 'GROUP', 'PIXELS')
  const width = pvlInteger(dimensions, 'SAMPLES'),
    height = pvlInteger(dimensions, 'LINES'),
    bands = pvlInteger(dimensions, 'BANDS')
  const pixelType = pvlText(pixelGroup, 'TYPE')?.toUpperCase() ?? ''
  const { sampleType, special, names } = pixels(pixelType)
  const bytes = rasterSampleBytes(sampleType)
  const byteOrder = pvlText(pixelGroup, 'BYTEORDER')?.toUpperCase()
  if (byteOrder !== 'MSB' && byteOrder !== 'LSB')
    throw unsupportedOperation('Unknown ISIS3 byte order')
  const base = pvlNumber(pixelGroup, 'BASE', 0),
    multiplier = pvlNumber(pixelGroup, 'MULTIPLIER', 1)
  const format = pvlText(core, 'FORMAT')?.toUpperCase()
  if (format !== 'TILE' && format !== 'BANDSEQUENTIAL')
    throw unsupportedOperation('Unsupported ISIS3 core format')
  const filename = pvlText(core, '^CORE')
  const offset = pvlInteger(core, 'STARTBYTE', filename ? 1 : undefined) - 1
  if (filename === null && offset < labelBytes)
    throw invalidInput('ISIS3 pixel data overlaps its label')
  const tileWidth = format === 'TILE' ? pvlInteger(core, 'TILESAMPLES') : null
  const tileHeight = format === 'TILE' ? pvlInteger(core, 'TILELINES') : null
  const resource = await planetaryPayload(context, filename)
  const data =
    tileWidth && tileHeight
      ? tileSource(resource.source, { width, height, bands, tileWidth, tileHeight, bytes, offset })
      : {
          ...imageRecords(resource.source, offset, height * bands, width * bytes, 0, 0),
          axisStrides: imageStrides('BSQ', width, height, bands),
        }
  const axes = imageAxes(width, height, bands)
  const mapping = mappingFields(cube, axes, context.primary.id)
  const specialPixels = special.map((stored, i) => ({ stored, code: i + 1, name: names[i] ?? '' }))
  const metadata = {
    format,
    filename,
    offset,
    byteOrder,
    pixelType,
    base,
    multiplier,
    tileWidth,
    tileHeight,
    mapping,
    specialPixels,
  }
  return { metadata, axes, sampleType, resource, data }
}
