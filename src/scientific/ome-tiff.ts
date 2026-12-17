import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import {
  rasterSampleBytes,
  type RasterBlock,
  type RasterDecoder,
  type RasterSampleType,
} from '../raster.ts'
import type { TiffProfile, TiffProfileContext } from '../tiff/profiles.ts'
import type { TiffDirectory, TiffDocument } from '../tiff/types.ts'
import { parseXmlDocument, xmlChild, xmlChildren, xmlLocalName, type XmlElement } from '../xml.ts'
import type { ScientificAxisCoordinates } from './dataset.ts'
import type {
  MultidimensionalRasterDataset,
  PhysicalPixelSize,
  RasterChannelInfo,
  RasterPlaneRequest,
} from './legacy-dataset.ts'

const imageDescriptionTag = 270
const validDimensionOrders = new Set(['XYZCT', 'XYZTC', 'XYCZT', 'XYCTZ', 'XYTCZ', 'XYTZC'])

export interface OmeTiffResolutionLevel {
  readonly level: number
  readonly width: number
  readonly height: number
}

export interface OmeTiffDataset extends MultidimensionalRasterDataset {
  readonly resolutionLevels: readonly OmeTiffResolutionLevel[]
  readonly timeAxis?: OmeTimeAxis
}

interface OmeTimeAxis {
  readonly unit: string
  readonly coordinates: Extract<ScientificAxisCoordinates, { type: 'linear' | 'lookup' }>
}

const requiredAttribute = (element: XmlElement, name: string): string => {
  const value = element.attributes[name]
  if (value === undefined || value.length === 0) {
    throw invalidInput(`OME ${xmlLocalName(element.name)} requires ${name}`)
  }
  return value
}

const positiveIntegerAttribute = (element: XmlElement, name: string): number => {
  const raw = requiredAttribute(element, name)
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(`OME ${name} must be a positive safe integer`)
  }
  return value
}

const nonNegativeIntegerAttribute = (
  element: XmlElement,
  name: string,
  fallback: number,
): number => {
  const raw = element.attributes[name]
  if (raw === undefined) return fallback
  const value = Number(raw)
  if (!raw.trim() || !Number.isSafeInteger(value) || value < 0) {
    throw invalidInput(`OME ${name} must be a non-negative safe integer`)
  }
  return value
}

const physicalSize = (
  pixels: XmlElement,
  name: 'PhysicalSizeX' | 'PhysicalSizeY' | 'PhysicalSizeZ',
): PhysicalPixelSize | undefined => {
  const raw = pixels.attributes[name]
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) throw invalidInput(`OME ${name} must be positive`)
  return Object.freeze({ value, unit: pixels.attributes[`${name}Unit`] ?? 'µm' })
}

// OME 2016-06 UnitsTime. Both TimeIncrementUnit and DeltaTUnit default to seconds.
const secondsPerUnit = new Map([
  ['Ys', 1e24],
  ['Zs', 1e21],
  ['Es', 1e18],
  ['Ps', 1e15],
  ['Ts', 1e12],
  ['Gs', 1e9],
  ['Ms', 1e6],
  ['ks', 1e3],
  ['hs', 100],
  ['das', 10],
  ['s', 1],
  ['ds', 0.1],
  ['cs', 0.01],
  ['ms', 1e-3],
  ['µs', 1e-6],
  ['ns', 1e-9],
  ['ps', 1e-12],
  ['fs', 1e-15],
  ['as', 1e-18],
  ['zs', 1e-21],
  ['ys', 1e-24],
  ['min', 60],
  ['h', 3600],
  ['d', 86400],
])

const timeValue = (element: XmlElement, key: 'TimeIncrement' | 'DeltaT') => {
  const raw = requiredAttribute(element, key).trim()
  const value = Number(raw)
  if (!Number.isFinite(value) || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) {
    throw invalidInput(`OME ${key} must be a finite number`)
  }
  const unit = element.attributes[`${key}Unit`] ?? 's'
  const seconds = secondsPerUnit.get(unit)
  if (seconds === undefined) throw unsupportedOperation(`Unsupported OME ${key}Unit ${unit}`)
  return { value, unit, seconds }
}

const omeTimeAxis = (
  pixels: XmlElement,
  sizes: Readonly<Record<OmeAxis, number>>,
): OmeTimeAxis | undefined => {
  const planes = xmlChildren(pixels, 'Plane').filter(
    (plane) => plane.attributes.DeltaT !== undefined,
  )
  const firstUnit = planes[0]?.attributes.DeltaTUnit ?? 's'
  const mixedUnits = planes.some((plane) => (plane.attributes.DeltaTUnit ?? 's') !== firstUnit)
  const values: number[] = []
  let count = 0
  let consistent = true
  for (const plane of planes) {
    const t = nonNegativeIntegerAttribute(plane, 'TheT', -1)
    if (
      t < 0 ||
      t >= sizes.T ||
      nonNegativeIntegerAttribute(plane, 'TheZ', 0) >= sizes.Z ||
      nonNegativeIntegerAttribute(plane, 'TheC', 0) >= sizes.C
    ) {
      throw invalidInput('OME Plane coordinates are outside Pixels dimensions')
    }
    const { value, seconds } = timeValue(plane, 'DeltaT')
    const time = mixedUnits ? value * seconds : value
    if (!Number.isFinite(time)) throw invalidInput('OME DeltaT conversion is out of range')
    const previous = values[t]
    // Sequential Z slices or channels can have different acquisition times at the same T.
    // In that case none of those plane timestamps represents the entire time point.
    if (previous === undefined) {
      values[t] = time
      count += 1
    } else if (previous !== time) {
      const tolerance = mixedUnits
        ? 2 * Number.EPSILON * Math.max(Math.abs(previous), Math.abs(time))
        : 0
      if (Math.abs(previous - time) > tolerance) consistent = false
    }
  }
  if (consistent && count === sizes.T) {
    return {
      unit: mixedUnits ? 's' : firstUnit,
      coordinates: { type: 'lookup', values: Object.freeze(values) },
    }
  }
  if (pixels.attributes.TimeIncrement === undefined) return undefined
  const { value, unit } = timeValue(pixels, 'TimeIncrement')
  if (value < 0) throw invalidInput('OME TimeIncrement must be non-negative')
  if (value === 0) return undefined
  return { unit, coordinates: { type: 'linear', origin: 0, step: value } }
}

const omeSampleType = (value: string): RasterSampleType => {
  if (
    value === 'uint8' ||
    value === 'uint16' ||
    value === 'uint32' ||
    value === 'int8' ||
    value === 'int16' ||
    value === 'int32'
  ) {
    return value
  }
  if (value === 'float') return 'float32'
  if (value === 'double') return 'float64'
  throw unsupportedOperation(`OME pixel type ${value} is unsupported`)
}

const coordinateKey = (z: number, c: number, t: number): string => `${z}:${c}:${t}`

type OmeAxis = 'Z' | 'C' | 'T'

const dimensionAxes = (dimensionOrder: string): readonly OmeAxis[] => {
  const axes: OmeAxis[] = []
  for (const axis of dimensionOrder.slice(2)) {
    if (axis !== 'Z' && axis !== 'C' && axis !== 'T') {
      throw invalidInput(`OME DimensionOrder ${dimensionOrder} is invalid`)
    }
    axes.push(axis)
  }
  return axes
}

const coordinateFromIndex = (
  index: number,
  dimensionOrder: string,
  sizes: Readonly<Record<'Z' | 'C' | 'T', number>>,
): { readonly z: number; readonly c: number; readonly t: number } => {
  let remainder = index
  const coordinates: Record<'Z' | 'C' | 'T', number> = { Z: 0, C: 0, T: 0 }
  for (const axis of dimensionAxes(dimensionOrder)) {
    const size = sizes[axis]
    coordinates[axis] = remainder % size
    remainder = Math.floor(remainder / size)
  }
  if (remainder !== 0) throw invalidInput('OME plane coordinate exceeds declared dimensions')
  return { z: coordinates.Z, c: coordinates.C, t: coordinates.T }
}

const indexFromCoordinate = (
  z: number,
  c: number,
  t: number,
  dimensionOrder: string,
  sizes: Readonly<Record<'Z' | 'C' | 'T', number>>,
): number => {
  const coordinates: Readonly<Record<'Z' | 'C' | 'T', number>> = { Z: z, C: c, T: t }
  let multiplier = 1
  let index = 0
  for (const axis of dimensionAxes(dimensionOrder)) {
    index += coordinates[axis] * multiplier
    multiplier *= sizes[axis]
  }
  return index
}

const directoryLevel = (directory: TiffDirectory, level: number): TiffDirectory | undefined => {
  if (level === 0) return directory
  const selected = directory.subIfds[level - 1]
  // A thumbnail with a different sample layout cannot use the base channel mapping.
  return selected?.samplesPerPixel === directory.samplesPerPixel ? selected : undefined
}

const selectedBlock = (
  block: RasterBlock,
  channels: readonly number[],
  sampleType: RasterSampleType,
): RasterBlock => {
  if (block.format.sampleType !== sampleType) {
    block.release?.()
    throw invalidInput('OME TIFF directory sample type does not match Pixels Type')
  }
  if (channels.some((channel) => channel < 0 || channel >= block.format.channels)) {
    block.release?.()
    throw invalidInput('OME channel selection exceeds the TIFF raster channels')
  }
  const identity =
    channels.length === block.format.channels &&
    channels.every((channel, index) => channel === index)
  if (identity) return block
  const bytesPerSample = rasterSampleBytes(sampleType)
  const rowBytes = block.width * bytesPerSample
  const planeStride = rowBytes * block.height
  const outputBytes = planeStride * channels.length
  if (!Number.isSafeInteger(outputBytes) || outputBytes > 1_073_741_824) {
    block.release?.()
    throw limitExceeded('OME selected raster block is too large')
  }
  const output = new Uint8Array(outputBytes)
  const sourcePlaneStride = block.planeStride ?? block.stride * block.height
  for (let selected = 0; selected < channels.length; selected += 1) {
    const channel = channels[selected]
    if (channel === undefined) continue
    for (let row = 0; row < block.height; row += 1) {
      for (let x = 0; x < block.width; x += 1) {
        const source = block.format.planar
          ? channel * sourcePlaneStride + row * block.stride + x * bytesPerSample
          : row * block.stride + (x * block.format.channels + channel) * bytesPerSample
        const target = selected * planeStride + row * rowBytes + x * bytesPerSample
        output.set(block.data.subarray(source, source + bytesPerSample), target)
      }
    }
  }
  block.release?.()
  return {
    x: block.x,
    y: block.y,
    width: block.width,
    height: block.height,
    stride: rowBytes,
    planeStride,
    format: Object.freeze({ sampleType, channels: channels.length, planar: true }),
    data: output,
  }
}

const combinedPlaneBlocks = async function* (
  decoders: readonly RasterDecoder[],
  request: Readonly<RasterPlaneRequest>,
  sampleType: RasterSampleType,
): AsyncGenerator<RasterBlock> {
  const decodeRequest = {
    ...(request.x === undefined ? {} : { x: request.x }),
    ...(request.y === undefined ? {} : { y: request.y }),
    ...(request.width === undefined ? {} : { width: request.width }),
    ...(request.height === undefined ? {} : { height: request.height }),
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  }
  const iterators = decoders.map((decoder) => decoder.decode(decodeRequest)[Symbol.asyncIterator]())
  while (true) {
    const results = await Promise.all(iterators.map((iterator) => iterator.next()))
    if (results.every((result) => result.done)) return
    if (results.some((result) => result.done)) {
      for (const result of results) if (!result.done) result.value.release?.()
      throw invalidInput('OME channel planes emitted inconsistent raster blocks')
    }
    const first = results[0]?.value
    if (!first) throw invalidInput('OME channel plane is missing')
    const bytesPerSample = rasterSampleBytes(sampleType)
    const rowBytes = first.width * bytesPerSample
    const planeStride = rowBytes * first.height
    const outputBytes = planeStride * results.length
    if (!Number.isSafeInteger(outputBytes) || outputBytes > 1_073_741_824) {
      for (const result of results) result.value.release?.()
      throw limitExceeded('OME combined raster block is too large')
    }
    const output = new Uint8Array(outputBytes)
    for (let channel = 0; channel < results.length; channel += 1) {
      const block = results[channel]?.value
      if (
        !block ||
        block.x !== first.x ||
        block.y !== first.y ||
        block.width !== first.width ||
        block.height !== first.height ||
        block.format.sampleType !== sampleType ||
        block.format.channels !== 1
      ) {
        for (const result of results) result.value.release?.()
        throw invalidInput('OME channel planes have incompatible raster geometry')
      }
      for (let row = 0; row < block.height; row += 1) {
        const source = row * block.stride
        const target = channel * planeStride + row * rowBytes
        output.set(block.data.subarray(source, source + rowBytes), target)
      }
      block.release?.()
    }
    yield {
      x: first.x,
      y: first.y,
      width: first.width,
      height: first.height,
      stride: rowBytes,
      planeStride,
      format: Object.freeze({ sampleType, channels: results.length, planar: true }),
      data: output,
    }
  }
}

class OmeTiffRasterDataset implements OmeTiffDataset {
  readonly sizeX: number
  readonly sizeY: number
  readonly sizeZ: number
  readonly sizeC: number
  readonly sizeT: number
  readonly sampleType: RasterSampleType
  readonly dimensionOrder: string
  readonly channels: readonly RasterChannelInfo[]
  readonly physicalSizeX?: PhysicalPixelSize
  readonly physicalSizeY?: PhysicalPixelSize
  readonly physicalSizeZ?: PhysicalPixelSize
  readonly timeAxis?: OmeTimeAxis
  readonly resolutionLevels: readonly OmeTiffResolutionLevel[]
  readonly #planes: ReadonlyMap<string, TiffDirectory>

  constructor(options: {
    readonly sizeX: number
    readonly sizeY: number
    readonly sizeZ: number
    readonly sizeC: number
    readonly sizeT: number
    readonly sampleType: RasterSampleType
    readonly dimensionOrder: string
    readonly channels: readonly RasterChannelInfo[]
    readonly physicalSizeX?: PhysicalPixelSize
    readonly physicalSizeY?: PhysicalPixelSize
    readonly physicalSizeZ?: PhysicalPixelSize
    readonly timeAxis: OmeTimeAxis | undefined
    readonly planes: ReadonlyMap<string, TiffDirectory>
  }) {
    this.sizeX = options.sizeX
    this.sizeY = options.sizeY
    this.sizeZ = options.sizeZ
    this.sizeC = options.sizeC
    this.sizeT = options.sizeT
    this.sampleType = options.sampleType
    this.dimensionOrder = options.dimensionOrder
    this.channels = Object.freeze([...options.channels])
    const directories = [...new Set(options.planes.values())]
    let maximumLevels = Infinity
    for (const directory of directories)
      maximumLevels = Math.min(maximumLevels, directory.subIfds.length + 1)
    const resolutionLevels: OmeTiffResolutionLevel[] = []
    for (let level = 0; level < maximumLevels; level += 1) {
      const selected = directories.map((directory) => directoryLevel(directory, level))
      const first = selected[0]
      if (
        first === undefined ||
        selected.some(
          (directory) =>
            directory === undefined ||
            directory.width !== first.width ||
            directory.height !== first.height,
        )
      ) {
        break
      }
      resolutionLevels.push(Object.freeze({ level, width: first.width, height: first.height }))
    }
    this.resolutionLevels = Object.freeze(resolutionLevels)
    if (options.physicalSizeX !== undefined) this.physicalSizeX = options.physicalSizeX
    if (options.physicalSizeY !== undefined) this.physicalSizeY = options.physicalSizeY
    if (options.physicalSizeZ !== undefined) this.physicalSizeZ = options.physicalSizeZ
    if (options.timeAxis) this.timeAxis = Object.freeze(options.timeAxis)
    this.#planes = options.planes
  }

  async *readPlane(options: Readonly<RasterPlaneRequest>): AsyncGenerator<RasterBlock> {
    if (
      !Number.isSafeInteger(options.z) ||
      options.z < 0 ||
      options.z >= this.sizeZ ||
      !Number.isSafeInteger(options.t) ||
      options.t < 0 ||
      options.t >= this.sizeT
    ) {
      throw invalidInput('OME Z/T plane coordinate is outside the dataset')
    }
    const channels =
      options.c === undefined
        ? Array.from({ length: this.sizeC }, (_, index) => index)
        : typeof options.c === 'number'
          ? [options.c]
          : [...options.c]
    if (
      channels.length < 1 ||
      channels.some(
        (channel) => !Number.isSafeInteger(channel) || channel < 0 || channel >= this.sizeC,
      ) ||
      new Set(channels).size !== channels.length
    ) {
      throw invalidInput('OME channel selection is invalid')
    }
    const level = options.resolutionLevel ?? 0
    if (!Number.isSafeInteger(level) || level < 0) {
      throw invalidInput('OME resolutionLevel must be a non-negative safe integer')
    }
    const directories = channels.map((channel) => {
      const directory = this.#planes.get(coordinateKey(options.z, channel, options.t))
      if (!directory) throw invalidInput('OME plane mapping is incomplete')
      const selected = directoryLevel(directory, level)
      if (!selected) throw invalidInput(`OME resolutionLevel ${level} is unavailable`)
      return selected
    })
    const unique = new Set(directories)
    const decodeRequest = {
      ...(options.x === undefined ? {} : { x: options.x }),
      ...(options.y === undefined ? {} : { y: options.y }),
      ...(options.width === undefined ? {} : { width: options.width }),
      ...(options.height === undefined ? {} : { height: options.height }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    }
    if (unique.size === 1) {
      const directory = directories[0]
      if (!directory) throw invalidInput('OME plane directory is missing')
      const decoder = await directory.createRasterDecoder({
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
      const sourceChannels = decoder.format.channels
      if (sourceChannels !== directory.samplesPerPixel) {
        throw unsupportedOperation('OME TIFF decoder changed the number of channel samples')
      }
      const selections = channels.map((channel) => channel % sourceChannels)
      for await (const block of decoder.decode(decodeRequest)) {
        yield selectedBlock(block, selections, this.sampleType)
      }
      return
    }
    if (unique.size !== directories.length) {
      throw unsupportedOperation(
        'OME mixed interleaved and separate channel mappings are unsupported',
      )
    }
    const decoders = await Promise.all(
      directories.map((directory) =>
        directory.createRasterDecoder({
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        }),
      ),
    )
    if (decoders.some((decoder) => decoder.format.channels !== 1)) {
      throw unsupportedOperation('OME separate channel planes must contain one TIFF sample')
    }
    yield* combinedPlaneBlocks(decoders, options, this.sampleType)
  }
}

const omeDescription = async (document: TiffDocument): Promise<string | undefined> => {
  const value = await document.topLevelDirectories[0]?.getTag(imageDescriptionTag, {
    maxBytes: 4_194_304,
  })
  return value?.kind === 'ascii' ? value.value : undefined
}

interface OmeMetadata {
  readonly uuid: string | undefined
  readonly images: readonly XmlElement[]
}

/** Parse the description once, even when the document contains many images. */
export const readOmeTiffMetadata = async (document: TiffDocument): Promise<OmeMetadata> => {
  const description = await omeDescription(document)
  if (!description) throw invalidInput('TIFF ImageDescription does not contain OME XML')
  const root = parseXmlDocument(description, { maxCharacters: 4_194_304, maxElements: 100_000 })
  if (xmlLocalName(root.name) !== 'OME') throw invalidInput('OME XML root element is missing')
  return { uuid: root.attributes.UUID, images: xmlChildren(root, 'Image') }
}

export const isOmeTiff = async (document: TiffDocument): Promise<boolean> => {
  const description = await omeDescription(document)
  return description !== undefined && /<(?:(?:[A-Za-z_][\w.-]*):)?OME\b/.test(description)
}

export const openOmeTiff = async (
  document: TiffDocument,
  imageIndex = 0,
): Promise<OmeTiffDataset> =>
  openOmeTiffImage(document, await readOmeTiffMetadata(document), imageIndex)

export const openOmeTiffImage = async (
  document: TiffDocument,
  metadata: OmeMetadata,
  imageIndex: number,
  resolveFile?: (name: string, uuid: string) => Promise<TiffDocument>,
): Promise<OmeTiffDataset> => {
  const image = metadata.images[imageIndex]
  if (!image) throw invalidInput(`OME Image index ${imageIndex} is unavailable`)
  const pixels = xmlChild(image, 'Pixels')
  if (!pixels) throw invalidInput('OME Image is missing Pixels')
  if (xmlChild(pixels, 'MetadataOnly') || xmlChild(pixels, 'BinData')) {
    throw unsupportedOperation('OME image declares non-TIFF pixel storage')
  }
  const sizeX = positiveIntegerAttribute(pixels, 'SizeX')
  const sizeY = positiveIntegerAttribute(pixels, 'SizeY')
  const sizeZ = positiveIntegerAttribute(pixels, 'SizeZ')
  const sizeC = positiveIntegerAttribute(pixels, 'SizeC')
  const sizeT = positiveIntegerAttribute(pixels, 'SizeT')
  const dimensionOrder = requiredAttribute(pixels, 'DimensionOrder')
  if (!validDimensionOrders.has(dimensionOrder)) {
    throw unsupportedOperation(`OME DimensionOrder ${dimensionOrder} is unsupported`)
  }
  const sampleType = omeSampleType(requiredAttribute(pixels, 'Type'))
  const totalPlanes = sizeZ * sizeC * sizeT
  if (!Number.isSafeInteger(totalPlanes) || totalPlanes > 1_048_576) {
    throw limitExceeded('OME plane count is too large')
  }
  const channelElements = xmlChildren(pixels, 'Channel')
  const channels: RasterChannelInfo[] = channelElements.map((channel) => {
    const samplesPerPixel = nonNegativeIntegerAttribute(channel, 'SamplesPerPixel', 1)
    if (samplesPerPixel < 1) throw invalidInput('OME Channel SamplesPerPixel must be positive')
    const colorRaw = channel.attributes.Color
    const color = colorRaw === undefined ? undefined : Number(colorRaw)
    if (
      color !== undefined &&
      (!Number.isSafeInteger(color) || color < -2_147_483_648 || color > 4_294_967_295)
    ) {
      throw invalidInput('OME Channel Color is invalid')
    }
    return Object.freeze({
      samplesPerPixel,
      ...(channel.attributes.ID === undefined ? {} : { id: channel.attributes.ID }),
      ...(channel.attributes.Name === undefined ? {} : { name: channel.attributes.Name }),
      ...(color === undefined ? {} : { color }),
    })
  })
  if (channels.length === 0) {
    for (let channel = 0; channel < sizeC; channel += 1) {
      channels.push(Object.freeze({ samplesPerPixel: 1 }))
    }
  }
  if (channels.reduce((sum, channel) => sum + channel.samplesPerPixel, 0) !== sizeC) {
    throw invalidInput('OME Channel SamplesPerPixel totals do not match SizeC')
  }

  const samples = channels[0]?.samplesPerPixel ?? 1
  if (channels.some((channel) => channel.samplesPerPixel !== samples)) {
    throw unsupportedOperation('OME mixed channel sample counts are unsupported')
  }
  // A TIFF directory advances one logical channel, including all its RGB samples.
  const sizes = { Z: sizeZ, C: channels.length, T: sizeT }
  const timeAxis = omeTimeAxis(pixels, sizes)
  const planes = new Map<string, TiffDirectory>()
  const fileNames = new Map<string, string>()
  const tiffData = xmlChildren(pixels, 'TiffData')
  const mappings = tiffData.length === 0 ? [undefined] : tiffData
  for (const mapping of mappings) {
    let file = document
    if (mapping !== undefined) {
      const references = xmlChildren(mapping, 'UUID')
      if (references.length > 1) throw invalidInput('OME TiffData has multiple UUIDs')
      const reference = references[0]
      if (reference !== undefined) {
        const uuid = reference.text.trim()
        if (!uuid) throw invalidInput('OME TiffData UUID is empty')
        // The OME schema explicitly allows both "image.tif" and "./image.tif".
        const fileName = reference.attributes.FileName
        const name = fileName?.startsWith('./') ? fileName.slice(2) : fileName
        if (name) {
          const previous = fileNames.get(uuid)
          if (previous && previous !== name)
            throw invalidInput('Conflicting filenames for one OME UUID')
          fileNames.set(uuid, name)
        }
        if (uuid !== metadata.uuid) {
          if (!resolveFile || !name) throw unsupportedOperation('Unresolved external OME-TIFF UUID')
          file = await resolveFile(name, uuid)
        }
      }
    }
    const field = (name: string, fallback = 0) =>
      mapping ? nonNegativeIntegerAttribute(mapping, name, fallback) : fallback
    const ifdIndex = field('IFD')
    const firstZ = field('FirstZ')
    const firstC = field('FirstC')
    const firstT = field('FirstT')
    if (firstZ >= sizeZ || firstC >= sizes.C || firstT >= sizeT) {
      throw invalidInput('OME TiffData first coordinate is outside Pixels dimensions')
    }
    const start = indexFromCoordinate(firstZ, firstC, firstT, dimensionOrder, sizes)
    const directories = file.topLevelDirectories
    // With no explicit IFD, PlaneCount defaults to all IFDs. Ignore extraneous
    // trailing IFDs outside the image as required for implicit mappings.
    const count = field(
      'PlaneCount',
      mapping?.attributes.IFD === undefined
        ? Math.min(directories.length, totalPlanes / samples - start)
        : 1,
    )
    if (count < 1 || count > directories.length - ifdIndex) {
      throw invalidInput('OME TiffData IFD mapping exceeds TIFF directories')
    }
    for (let plane = 0; plane < count; plane += 1) {
      const coordinate = coordinateFromIndex(start + plane, dimensionOrder, sizes)
      const directory = directories[ifdIndex + plane]
      if (!directory || directory.samplesPerPixel !== samples) {
        throw invalidInput('OME Channel sample count disagrees with TIFF SamplesPerPixel')
      }
      for (let component = 0; component < samples; component += 1) {
        const key = coordinateKey(coordinate.z, coordinate.c * samples + component, coordinate.t)
        if (planes.has(key)) throw invalidInput('OME TiffData maps a plane more than once')
        planes.set(key, directory)
      }
    }
  }
  if (planes.size !== totalPlanes)
    throw invalidInput('OME TiffData mapping does not cover every plane')
  // RGB samples share an IFD, but distinct logical planes within this image must not.
  // Directory objects also distinguish equal IFD numbers in different files.
  const mapped = new Set(planes.values())
  if (mapped.size !== totalPlanes / samples)
    throw invalidInput('OME TiffData assigns one IFD to multiple planes')
  for (const directory of mapped) {
    if (directory.width !== sizeX || directory.height !== sizeY) {
      throw invalidInput('OME Pixels dimensions disagree with the mapped TIFF directory')
    }
    const decoder = await directory.createRasterDecoder()
    if (decoder.format.sampleType !== sampleType) {
      throw invalidInput('OME Pixels Type disagrees with TIFF SampleFormat/BitsPerSample')
    }
  }
  const physicalSizeX = physicalSize(pixels, 'PhysicalSizeX')
  const physicalSizeY = physicalSize(pixels, 'PhysicalSizeY')
  const physicalSizeZ = physicalSize(pixels, 'PhysicalSizeZ')
  return new OmeTiffRasterDataset({
    sizeX,
    sizeY,
    sizeZ,
    sizeC,
    sizeT,
    sampleType,
    dimensionOrder,
    channels,
    timeAxis,
    ...(physicalSizeX === undefined ? {} : { physicalSizeX }),
    ...(physicalSizeY === undefined ? {} : { physicalSizeY }),
    ...(physicalSizeZ === undefined ? {} : { physicalSizeZ }),
    planes,
  })
}

export const omeTiffProfile: TiffProfile<MultidimensionalRasterDataset> = Object.freeze({
  id: 'ome-tiff',
  priority: 100,
  detect: ({ document }: Readonly<TiffProfileContext>) => isOmeTiff(document),
  open: ({ document }: Readonly<TiffProfileContext>) => openOmeTiff(document),
})
