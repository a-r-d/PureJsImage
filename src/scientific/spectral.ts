import { throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import type { PixelBlock } from '../pixel.ts'
import type { RasterBlock } from '../raster.ts'
import type {
  NormalizedScientificDatasetDescriptor,
  NormalizedScientificPlaneReadRequest,
  ScientificAxisDescriptor,
  ScientificDataset,
  ScientificPlaneReadRequest,
  ScientificSpatialReference,
} from './dataset.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
} from './dataset.ts'
import { isScientificDataset } from './dataset-adapters.ts'
import type {
  MultidimensionalRasterDataset,
  PhysicalPixelSize,
  RasterChannelInfo,
  RasterPlaneRequest,
} from './legacy-dataset.ts'
import type { NumericArray, NumericTile } from './numeric-tile.ts'
import {
  bindNumericPlaneReader,
  rasterBlockToNumericTile,
  validateNumericTile,
} from './numeric-tile.ts'
import {
  type LegacyScientificPlaneRenderOptions,
  type LegacyScientificRenderedPlane,
  renderScientificPlane,
  type ScientificPlaneRenderOptions,
  type ScientificRenderedPlane,
} from './render.ts'
import { type ScalarNoData, scalarNoData, usableScalar } from './scalar-no-data.ts'
import { accumulateScalarStrip, readScalarStrips, type ScalarStrip } from './scalar-strips.ts'
import { inheritInterleavedSpectra } from './spectra-source.ts'
import { readSpectrumRuns, selectSpectrumRuns, spectrumInterval } from './spectrum-runs.ts'

type NumberNumericArray = Exclude<NumericArray, BigUint64Array | BigInt64Array>

const numberTileData = (tile: NumericTile): NumberNumericArray => {
  validateNumericTile(tile)
  if (tile.data instanceof BigUint64Array || tile.data instanceof BigInt64Array) {
    throw invalidInput('Scientific 64-bit integer values must be exactly convertible to float64')
  }
  return tile.data
}

/** Requested wavelength and the nearest channel center actually selected. */
export interface SpectralChannelSelection {
  readonly requested: number
  readonly channel: number
  readonly selected: number
  readonly unit?: string
  readonly axisId?: string
}

interface SpectralChannel {
  readonly channel: number
  readonly center: number
  readonly unit?: string
}

const spectralChannels = (dataset: MultidimensionalRasterDataset): readonly SpectralChannel[] => {
  const channels = dataset.channels.flatMap((channel, index) =>
    channel.spectral === undefined
      ? []
      : [
          {
            channel: index,
            center: channel.spectral.center,
            ...(channel.spectral.unit === undefined ? {} : { unit: channel.spectral.unit }),
          },
        ],
  )
  if (channels.length === 0)
    throw invalidInput('Scientific dataset has no spectral channel metadata')
  const units = new Set(channels.map(({ unit }) => unit ?? ''))
  if (units.size > 1) throw invalidInput('Scientific dataset mixes incompatible spectral units')
  return channels
}

const scientificSpectralChannels = (
  dataset: ScientificDataset,
  axisId: string,
): readonly SpectralChannel[] => {
  const axis = dataset.descriptor.axes.find((candidate) => candidate.id === axisId)
  if (axis === undefined) throw invalidInput(`Scientific spectral axis ${axisId} is unknown`)
  if (axis.kind !== 'spectral') {
    throw invalidInput(`Scientific axis ${axisId} is not declared as spectral`)
  }
  let channels: readonly SpectralChannel[]
  if (axis.coordinates.type === 'lookup') {
    channels = axis.coordinates.values.map((center, channel) => ({
      channel,
      center,
      ...(axis.unit === undefined ? {} : { unit: axis.unit }),
    }))
  } else if (axis.coordinates.type === 'linear') {
    const coordinates = axis.coordinates
    channels = Array.from({ length: axis.length }, (_, channel) => ({
      channel,
      center: coordinates.origin + coordinates.step * channel,
      ...(axis.unit === undefined ? {} : { unit: axis.unit }),
    }))
  } else if (axis.entries?.every((entry) => entry.spectral !== undefined)) {
    channels = axis.entries.map((entry, channel) => ({
      channel,
      center: entry.spectral?.center ?? Number.NaN,
      ...(entry.spectral?.unit === undefined ? {} : { unit: entry.spectral.unit }),
    }))
  } else {
    throw invalidInput(`Scientific spectral axis ${axisId} has no numeric calibration`)
  }
  const units = new Set(channels.map(({ unit }) => unit ?? ''))
  if (units.size > 1) throw invalidInput('Scientific dataset mixes incompatible spectral units')
  return channels
}

/** Selects the nearest real spectral channel without interpolating metadata. */
export function nearestSpectralChannel(
  dataset: MultidimensionalRasterDataset,
  wavelength: number,
): SpectralChannelSelection
export function nearestSpectralChannel(
  dataset: ScientificDataset,
  wavelength: number,
  axisId: string,
): SpectralChannelSelection
export function nearestSpectralChannel(
  dataset: MultidimensionalRasterDataset | ScientificDataset,
  wavelength: number,
  axisId?: string,
): SpectralChannelSelection {
  if (!Number.isFinite(wavelength)) throw invalidInput('Requested wavelength must be finite')
  let channels: readonly SpectralChannel[]
  if (isScientificDataset(dataset)) {
    if (axisId === undefined) {
      throw invalidInput('Labeled spectral selection requires an explicit axis id')
    }
    channels = scientificSpectralChannels(dataset, axisId)
  } else {
    channels = spectralChannels(dataset)
  }
  let nearest = channels[0]
  if (!nearest) throw invalidInput('Scientific dataset has no spectral channels')
  for (let index = 1; index < channels.length; index += 1) {
    const candidate = channels[index]
    if (
      candidate &&
      Math.abs(candidate.center - wavelength) < Math.abs(nearest.center - wavelength)
    ) {
      nearest = candidate
    }
  }
  return Object.freeze({
    requested: wavelength,
    channel: nearest.channel,
    selected: nearest.center,
    ...(nearest.unit === undefined ? {} : { unit: nearest.unit }),
    ...(axisId === undefined ? {} : { axisId }),
  })
}

export interface LegacySpectralBandRenderOptions
  extends Omit<LegacyScientificPlaneRenderOptions, 'plane'> {
  readonly wavelength: number
  readonly z?: number
  readonly t?: number
}

export interface SpectralBandRenderOptions extends Omit<ScientificPlaneRenderOptions, 'plane'> {
  readonly wavelength: number
  readonly spectralAxis: string
  readonly plane: ScientificPlaneRenderOptions['plane']
}

export interface LegacySpectralBandRenderResult {
  readonly selection: SpectralChannelSelection
  readonly image: LegacyScientificRenderedPlane
}

export interface SpectralBandRenderResult {
  readonly selection: SpectralChannelSelection
  readonly image: ScientificRenderedPlane
}

/**
 * Selects a real channel by wavelength and explicitly renders it for display.
 * Dataset or percentile ranges may scan the selected native band before pixels
 * are consumed; pass an explicit measured range to avoid that scan.
 */
const withScientificAxisIndex = (
  plane: ScientificPlaneRenderOptions['plane'],
  axisId: string,
  index: number,
): ScientificPlaneRenderOptions['plane'] =>
  Object.freeze({
    ...plane,
    fixedIndices: Object.freeze([
      ...plane.fixedIndices.filter((selection) => selection.axisId !== axisId),
      { axisId, index },
    ]),
  })

export function renderSpectralBand(
  dataset: MultidimensionalRasterDataset,
  options: Readonly<LegacySpectralBandRenderOptions>,
): Promise<LegacySpectralBandRenderResult>
export function renderSpectralBand(
  dataset: ScientificDataset,
  options: Readonly<SpectralBandRenderOptions>,
): Promise<SpectralBandRenderResult>
export async function renderSpectralBand(
  dataset: MultidimensionalRasterDataset | ScientificDataset,
  options: Readonly<LegacySpectralBandRenderOptions | SpectralBandRenderOptions>,
): Promise<LegacySpectralBandRenderResult | SpectralBandRenderResult> {
  if (isScientificDataset(dataset)) {
    if (!('spectralAxis' in options)) {
      throw invalidInput('Labeled spectral rendering requires an explicit spectralAxis')
    }
    const selection = nearestSpectralChannel(dataset, options.wavelength, options.spectralAxis)
    const { wavelength: _wavelength, spectralAxis, plane, ...renderOptions } = options
    const image = await renderScientificPlane(dataset, {
      ...renderOptions,
      plane: withScientificAxisIndex(plane, spectralAxis, selection.channel),
    })
    return Object.freeze({ selection, image })
  }
  if ('spectralAxis' in options) {
    throw invalidInput('Fixed-axis spectral rendering does not accept spectralAxis')
  }
  const selection = nearestSpectralChannel(dataset, options.wavelength)
  const { wavelength: _wavelength, z = 0, t = 0, ...renderOptions } = options
  const image = await renderScientificPlane(dataset, {
    ...renderOptions,
    plane: { z, c: selection.channel, t },
  })
  return Object.freeze({ selection, image })
}

export interface LegacySpectralCompositeRenderOptions
  extends Omit<LegacyScientificPlaneRenderOptions, 'palette' | 'plane'> {
  readonly red: number
  readonly green: number
  readonly blue: number
  readonly z?: number
  readonly t?: number
}

export interface SpectralCompositeRenderOptions
  extends Omit<ScientificPlaneRenderOptions, 'palette' | 'plane'> {
  readonly red: number
  readonly green: number
  readonly blue: number
  readonly spectralAxis: string
  readonly plane: ScientificPlaneRenderOptions['plane']
}

export interface SpectralCompositeRenderResult {
  readonly red: SpectralChannelSelection
  readonly green: SpectralChannelSelection
  readonly blue: SpectralChannelSelection
  readonly width: number
  readonly height: number
  readonly x: number
  readonly y: number
  readonly ranges: readonly [
    LegacyScientificRenderedPlane['range'],
    LegacyScientificRenderedPlane['range'],
    LegacyScientificRenderedPlane['range'],
  ]
  readonly pixels: AsyncIterable<PixelBlock>
}

const compositePixels = async function* (
  red: AsyncIterable<PixelBlock>,
  green: AsyncIterable<PixelBlock>,
  blue: AsyncIterable<PixelBlock>,
): AsyncGenerator<PixelBlock> {
  const iterators = [red, green, blue].map((blocks) => blocks[Symbol.asyncIterator]())
  const blocks: PixelBlock[] = []
  try {
    while (true) {
      for (const iterator of iterators) {
        const result = await iterator.next()
        if (!result.done) blocks.push(result.value)
      }
      if (blocks.length === 0) return
      if (blocks.length !== iterators.length)
        throw invalidInput('Spectral composite channels emitted inconsistent blocks')
      const first = blocks[0]
      if (!first) throw invalidInput('Spectral composite is missing its red block')
      if (
        blocks.some(
          (block) =>
            block.x !== first.x ||
            block.y !== first.y ||
            block.width !== first.width ||
            block.height !== first.height ||
            block.format !== 'rgb8',
        )
      ) {
        throw invalidInput('Spectral composite channel blocks are incompatible')
      }
      const output = new Uint8Array(first.width * first.height * 3)
      for (let row = 0; row < first.height; row += 1) {
        for (let x = 0; x < first.width; x += 1) {
          const target = (row * first.width + x) * 3
          for (let channel = 0; channel < 3; channel += 1) {
            const block = blocks[channel]
            if (block) output[target + channel] = block.data[row * block.stride + x * 3] ?? 0
          }
        }
      }
      for (const block of blocks) block.release?.()
      blocks.length = 0
      yield {
        x: first.x,
        y: first.y,
        width: first.width,
        height: first.height,
        stride: first.width * 3,
        format: 'rgb8',
        data: output,
      }
    }
  } finally {
    for (const block of blocks) block.release?.()
    for (const iterator of iterators) {
      try {
        await iterator.return?.()
      } catch {
        // Close every sibling without masking the original read error.
      }
    }
  }
}

/**
 * Renders a false-color RGB display from the nearest real red, green, and blue
 * spectral channels. Native source samples and wavelength metadata are unchanged.
 */
export function renderSpectralComposite(
  dataset: MultidimensionalRasterDataset,
  options: Readonly<LegacySpectralCompositeRenderOptions>,
): Promise<SpectralCompositeRenderResult>
export function renderSpectralComposite(
  dataset: ScientificDataset,
  options: Readonly<SpectralCompositeRenderOptions>,
): Promise<SpectralCompositeRenderResult>
export async function renderSpectralComposite(
  dataset: MultidimensionalRasterDataset | ScientificDataset,
  options: Readonly<LegacySpectralCompositeRenderOptions | SpectralCompositeRenderOptions>,
): Promise<SpectralCompositeRenderResult> {
  let select: (wavelength: number) => SpectralChannelSelection
  let renderBand: (
    channel: number,
  ) => Promise<ScientificRenderedPlane | LegacyScientificRenderedPlane>
  if (isScientificDataset(dataset)) {
    if (!('spectralAxis' in options)) {
      throw invalidInput('Labeled spectral composite requires an explicit spectralAxis')
    }
    const { red: _red, green: _green, blue: _blue, spectralAxis, plane, ...renderOptions } = options
    select = (wavelength) => nearestSpectralChannel(dataset, wavelength, spectralAxis)
    renderBand = (channel) =>
      renderScientificPlane(dataset, {
        ...renderOptions,
        palette: 'grayscale',
        plane: withScientificAxisIndex(plane, spectralAxis, channel),
      })
  } else {
    if ('spectralAxis' in options) {
      throw invalidInput('Fixed-axis spectral composite does not accept spectralAxis')
    }
    const { red: _red, green: _green, blue: _blue, z = 0, t = 0, ...renderOptions } = options
    select = (wavelength) => nearestSpectralChannel(dataset, wavelength)
    renderBand = (channel) =>
      renderScientificPlane(dataset, {
        ...renderOptions,
        palette: 'grayscale',
        plane: { z, c: channel, t },
      })
  }
  const red = select(options.red)
  const green = select(options.green)
  const blue = select(options.blue)
  const redImage = await renderBand(red.channel)
  const greenImage = await renderBand(green.channel)
  const blueImage = await renderBand(blue.channel)
  return Object.freeze({
    red,
    green,
    blue,
    width: redImage.width,
    height: redImage.height,
    x: redImage.x,
    y: redImage.y,
    ranges: Object.freeze([redImage.range, greenImage.range, blueImage.range] as const),
    pixels: {
      [Symbol.asyncIterator]: () =>
        compositePixels(redImage.pixels, greenImage.pixels, blueImage.pixels),
    },
  })
}

type DerivedOperation =
  | {
      readonly kind: 'integrate'
      readonly channels: readonly SpectralChannel[]
    }
  | {
      readonly kind: 'ratio'
      readonly numerator: SpectralChannelSelection
      readonly denominator: SpectralChannelSelection
    }

export interface LegacySpectralDerivedDataset extends MultidimensionalRasterDataset {
  readonly sourceChannels: readonly number[]
}

export interface SpectralDerivedDataset extends ScientificDataset {
  readonly sourceIndices: readonly number[]
  readonly spectralAxis: string
}

const validateDerivedRequest = (request: Readonly<RasterPlaneRequest>): void => {
  const channels =
    request.c === undefined ? [0] : typeof request.c === 'number' ? [request.c] : request.c
  if (channels.length !== 1 || channels[0] !== 0) {
    throw invalidInput('Derived spectral rasters contain only channel 0')
  }
  if (request.resolutionLevel !== undefined && request.resolutionLevel !== 0) {
    throw invalidInput('Derived spectral raster resolutionLevel must be 0')
  }
}

const derivedValue = (operation: DerivedOperation, values: Float64Array): number => {
  for (let index = 0; index < values.length; index += 1) {
    if (!Number.isFinite(values[index])) return Number.NaN
  }
  if (operation.kind === 'ratio') {
    const denominator = values[1]
    return denominator === undefined || denominator === 0
      ? Number.NaN
      : (values[0] ?? Number.NaN) / denominator
  }
  if (operation.channels.length === 1) return values[0] ?? Number.NaN
  let integrated = 0
  for (let index = 1; index < operation.channels.length; index += 1) {
    const previous = operation.channels[index - 1]
    const current = operation.channels[index]
    if (!previous || !current) continue
    integrated +=
      ((values[index - 1] ?? 0) + (values[index] ?? 0)) * 0.5 * (current.center - previous.center)
  }
  return integrated
}

class DerivedSpectralDataset implements LegacySpectralDerivedDataset {
  readonly sizeX: number
  readonly sizeY: number
  readonly sizeZ: number
  readonly sizeC = 1
  readonly sizeT: number
  readonly sampleType = 'float64' as const
  readonly dimensionOrder: string
  readonly channels: readonly RasterChannelInfo[]
  readonly physicalSizeX?: PhysicalPixelSize
  readonly physicalSizeY?: PhysicalPixelSize
  readonly originX?: PhysicalPixelSize
  readonly originY?: PhysicalPixelSize
  readonly metadata?: Readonly<Record<string, string>>
  readonly noDataValue = Number.NaN
  readonly sourceChannels: readonly number[]
  readonly #source: MultidimensionalRasterDataset
  readonly #operation: DerivedOperation

  constructor(
    source: MultidimensionalRasterDataset,
    operation: DerivedOperation,
    name: string,
    sourceChannels: readonly number[],
  ) {
    this.#source = source
    this.#operation = operation
    this.sizeX = source.sizeX
    this.sizeY = source.sizeY
    this.sizeZ = source.sizeZ
    this.sizeT = source.sizeT
    this.dimensionOrder = source.dimensionOrder
    this.channels = Object.freeze([Object.freeze({ name, samplesPerPixel: 1 })])
    this.sourceChannels = Object.freeze([...sourceChannels])
    if (source.physicalSizeX !== undefined) this.physicalSizeX = source.physicalSizeX
    if (source.physicalSizeY !== undefined) this.physicalSizeY = source.physicalSizeY
    if (source.originX !== undefined) this.originX = source.originX
    if (source.originY !== undefined) this.originY = source.originY
    if (source.metadata !== undefined) this.metadata = source.metadata
  }

  async *readPlane(request: Readonly<RasterPlaneRequest>): AsyncGenerator<RasterBlock> {
    validateDerivedRequest(request)
    const missing = scalarNoData(this.#source)
    for await (const block of this.#source.readPlane({
      ...request,
      c: this.sourceChannels,
    })) {
      const tile = rasterBlockToNumericTile(block, {
        ...(block.format.sampleType === 'uint64' || block.format.sampleType === 'int64'
          ? { targetSampleType: 'float64' }
          : {}),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      })
      try {
        if (tile.componentCount !== this.sourceChannels.length) {
          throw invalidInput('Source dataset returned the wrong spectral channel count')
        }
        const input = numberTileData(tile)
        const componentStride = tile.layout === 'planar' ? (tile.planeStrideElements ?? 0) : 1
        const pixelStride = tile.layout === 'planar' ? 1 : tile.componentCount
        const output = new Uint8Array(tile.width * tile.height * 8)
        const outputView = new DataView(output.buffer)
        const values = new Float64Array(this.sourceChannels.length)
        for (let y = 0; y < tile.height; y += 1) {
          const rowOffset = y * tile.rowStrideElements
          for (let x = 0; x < tile.width; x += 1) {
            const pixelOffset = rowOffset + x * pixelStride
            for (let channel = 0; channel < this.sourceChannels.length; channel += 1) {
              const value = input[pixelOffset + channel * componentStride] ?? Number.NaN
              values[channel] = usableScalar(value, missing) ? value : Number.NaN
            }
            outputView.setFloat64(
              (y * tile.width + x) * 8,
              derivedValue(this.#operation, values),
              false,
            )
          }
        }
        yield {
          x: tile.x,
          y: tile.y,
          width: tile.width,
          height: tile.height,
          stride: tile.width * 8,
          format: Object.freeze({ sampleType: 'float64', channels: 1, planar: false }),
          data: output,
        }
      } finally {
        tile.release()
      }
    }
  }
}

const tileValues = (
  tile: ScalarStrip,
  missing: ScalarNoData,
  output = new Float64Array(tile.width * tile.height),
  offset = 0,
): Float64Array => {
  const input = tile.data
  for (let y = 0; y < tile.height; y += 1) {
    const sourceRow = y * tile.rowStrideElements
    for (let x = 0; x < tile.width; x += 1) {
      const value = input[sourceRow + x] ?? Number.NaN
      output[offset + y * tile.width + x] = usableScalar(value, missing) ? value : Number.NaN
    }
  }
  return output
}

const readScientificSpectralRegion = async (
  dataset: ScientificDataset,
  request: Readonly<ScientificPlaneReadRequest>,
  missing: ScalarNoData,
): Promise<Float64Array> => {
  const normalized = normalizeScientificPlaneReadRequest(dataset.descriptor, request)
  const output = new Float64Array(normalized.width * normalized.height)
  for await (const tile of readScalarStrips(dataset, normalized)) {
    tileValues(tile, missing, output, (tile.y - normalized.y) * normalized.width)
  }
  return output
}

const derivedGeometry = (reference: ScientificSpatialReference | undefined) =>
  reference === undefined
    ? {}
    : {
        spatialReference: { ...reference, noData: { kind: 'scalar' as const, value: 'NaN' } },
      }

// A photon delay histogram is also a sampled signal. Keep acquisition time,
// channel labels and spatial axes out of the calibrated window controls.
export const isSignalAxis = (axis: ScientificAxisDescriptor): boolean =>
  axis.kind === 'spectral' || (axis.kind === 'time' && axis.id === 'delay' && axis.unit === 'ns')

class DerivedScientificSpectralDataset implements SpectralDerivedDataset {
  readonly descriptor: NormalizedScientificDatasetDescriptor
  readonly sourceIndices: readonly number[]
  readonly spectralAxis: string
  readonly #source: ScientificDataset
  readonly #operation: DerivedOperation | SpectralReductionOptions

  constructor(
    source: ScientificDataset,
    spectralAxis: string,
    operation: DerivedOperation | SpectralReductionOptions,
    name: string,
    sourceIndices: readonly number[],
  ) {
    const axis = source.descriptor.axes.find((candidate) => candidate.id === spectralAxis)
    if (axis === undefined || !isSignalAxis(axis)) {
      throw invalidInput(`Scientific axis ${spectralAxis} is not a spectral axis`)
    }
    const axes = source.descriptor.axes.filter((candidate) => candidate.id !== spectralAxis)
    if (axes.length < 2) {
      throw invalidInput('Spectral reduction must leave at least two displayable axes')
    }
    const sourcePlaneReads = source.descriptor.capabilities.planeReads
    if (sourcePlaneReads.kind === 'none') {
      throw invalidInput('Spectral reduction requires scientific plane reads')
    }
    const levels = source.descriptor.levels.map((level) => ({
      level: level.level,
      ...derivedGeometry(level.spatialReference),
      axisLengths: level.axisLengths.filter((entry) => entry.axisId !== spectralAxis),
      ...(level.axisCoordinates === undefined
        ? {}
        : {
            axisCoordinates: level.axisCoordinates.filter((entry) => entry.axisId !== spectralAxis),
          }),
    }))
    this.#source = bindNumericPlaneReader(source)
    inheritInterleavedSpectra(source, this.#source)
    this.#operation = operation
    this.spectralAxis = spectralAxis
    this.sourceIndices = Object.freeze([...sourceIndices])
    const unit = 'reduction' in operation ? source.descriptor.components[0]?.unit : undefined
    this.descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes,
      sampleType: 'float64',
      components: [{ id: 'value', name, kind: 'scalar', ...(unit === undefined ? {} : { unit }) }],
      levels,
      ...derivedGeometry(source.descriptor.spatialReference),
      noDataValue: Number.NaN,
      metadata: {
        source: source.descriptor.metadata ?? {},
        derived: {
          operation: name,
          spectralAxis,
          sourceIndices: [...sourceIndices],
          ...('reduction' in operation
            ? {
                reduction: operation.reduction,
                from: operation.from,
                to: operation.to,
                coordinateUnit: axis.unit ?? axis.entries?.[0]?.spectral?.unit ?? null,
              }
            : {}),
        },
      },
      capabilities: {
        regionReads: source.descriptor.capabilities.regionReads,
        resolutionLevels: levels.length > 1,
        planeReads:
          sourcePlaneReads.kind === 'any-axis-pair'
            ? sourcePlaneReads
            : {
                kind: 'ordered-axis-pairs',
                pairs: sourcePlaneReads.pairs.filter(
                  (pair) => pair[0] !== spectralAxis && pair[1] !== spectralAxis,
                ),
              },
      },
    })
  }

  async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncGenerator<RasterBlock> {
    const normalized = normalizeScientificPlaneReadRequest(this.descriptor, request)
    if ('reduction' in this.#operation) {
      yield* this.#reduce(normalized, this.#operation.reduction)
      return
    }
    const firstIndex = this.sourceIndices[0]
    if (firstIndex === undefined) throw invalidInput('Spectral derivation has no source indices')
    const firstRequest = {
      ...normalized,
      fixedIndices: [...normalized.fixedIndices, { axisId: this.spectralAxis, index: firstIndex }],
    }
    const missing = scalarNoData(this.#source.descriptor, normalized.resolutionLevel)
    for await (const tile of readScalarStrips(this.#source, firstRequest)) {
      const sourceValues: Float64Array[] = [tileValues(tile, missing)]
      for (let index = 1; index < this.sourceIndices.length; index += 1) {
        const sourceIndex = this.sourceIndices[index]
        if (sourceIndex === undefined) continue
        sourceValues.push(
          await readScientificSpectralRegion(
            this.#source,
            {
              ...normalized,
              fixedIndices: [
                ...normalized.fixedIndices,
                { axisId: this.spectralAxis, index: sourceIndex },
              ],
              y: tile.y,
              height: tile.height,
            },
            missing,
          ),
        )
      }
      const sampleCount = tile.width * tile.height
      const output = new Uint8Array(sampleCount * 8)
      const view = new DataView(output.buffer)
      const values = new Float64Array(sourceValues.length)
      for (let sample = 0; sample < sampleCount; sample += 1) {
        for (let index = 0; index < sourceValues.length; index += 1) {
          values[index] = sourceValues[index]?.[sample] ?? Number.NaN
        }
        view.setFloat64(sample * 8, derivedValue(this.#operation, values), false)
      }
      yield {
        x: tile.x,
        y: tile.y,
        width: tile.width,
        height: tile.height,
        stride: tile.width * 8,
        format: Object.freeze({ sampleType: 'float64', channels: 1, planar: false }),
        data: output,
      }
    }
  }

  async *#reduce(
    request: NormalizedScientificPlaneReadRequest,
    reduction: 'sum' | 'mean',
  ): AsyncGenerator<RasterBlock> {
    // Reuse one accumulator regardless of the number of selected channels.
    const { width, signal } = request
    const rows = Math.min(64, request.height, Math.floor(1_048_576 / width))
    if (rows < 1) throw limitExceeded('Spectral reduction exceeds 1,048,576 samples per row')
    const sums = new Float64Array(width * rows)
    const missing = scalarNoData(this.#source.descriptor, request.resolutionLevel)
    const indices = this.sourceIndices
    const { native, intervals } = selectSpectrumRuns(
      this.#source,
      this.spectralAxis,
      request,
      indices,
    )
    for (let y = request.y; y < request.y + request.height; y += rows) {
      const height = Math.min(rows, request.y + request.height - y)
      if (native) {
        const region = { ...request, y, height }
        for (let left = 0; left < indices.length; ) {
          const plan = intervals ? spectrumInterval(native, indices, left) : native
          const end = intervals ? left + plan.span : indices.length
          for await (const run of readSpectrumRuns(plan, region)) {
            let target = run.target
            for (let point = 0; point < run.count; point++) {
              const start = point * plan.layout.bands - plan.first
              // Keep adding to the same accumulator, even across a gap.
              let sum = left === 0 ? 0 : (sums[target] ?? 0)
              for (let i = left; i < end; i++) {
                const value = run.data[start + (indices[i] ?? 0)] ?? Number.NaN
                if (!usableScalar(value, missing)) {
                  sum = Number.NaN
                  break
                }
                sum += value
              }
              sums[target] = sum
              target += run.targetStride
            }
          }
          left = end
        }
      } else {
        sums.fill(0, 0, width * height)
        for (const index of this.sourceIndices) {
          throwIfAborted(signal)
          const plane = normalizeScientificPlaneReadRequest(this.#source.descriptor, {
            ...request,
            y,
            height,
            fixedIndices: [...request.fixedIndices, { axisId: this.spectralAxis, index }],
          })
          for await (const tile of readScalarStrips(this.#source, plane)) {
            accumulateScalarStrip(tile, missing, sums, (tile.y - y) * width)
          }
        }
      }
      throwIfAborted(signal)
      const data = new Uint8Array(width * height * 8)
      const view = new DataView(data.buffer)
      const divisor = reduction === 'mean' ? this.sourceIndices.length : 1
      for (let i = 0; i < width * height; i++)
        view.setFloat64(i * 8, (sums[i] ?? Number.NaN) / divisor)
      yield {
        x: request.x,
        y,
        width,
        height,
        stride: width * 8,
        format: { sampleType: 'float64', channels: 1, planar: false },
        data,
      }
    }
  }
}

export interface LegacySpectralRangeOptions {
  readonly from: number
  readonly to: number
}

export interface SpectralRangeOptions extends LegacySpectralRangeOptions {
  readonly spectralAxis: string
}

export interface SpectralReductionOptions extends SpectralRangeOptions {
  readonly reduction: 'sum' | 'mean'
}

/** Reduce channels whose calibrated centers fall in the inclusive range, without weighting by spacing.
 * An invalid or missing contribution yields NaN. The calculation preserves the source sample unit. */
export const reduceSpectralRange = (
  dataset: ScientificDataset,
  options: Readonly<SpectralReductionOptions>,
): SpectralDerivedDataset => {
  const { spectralAxis, from, to, reduction } = options
  if (reduction !== 'sum' && reduction !== 'mean')
    throw invalidInput('Choose a spectral sum or mean')
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to)
    throw invalidInput('Spectral reduction requires finite from <= to')
  const { axes, components, capabilities, levels } = dataset.descriptor
  if (components.length !== 1 || !capabilities.regionReads)
    throw unsupportedOperation('Spectral reduction requires single-component region reads')
  const axis = axes.find(({ id }) => id === spectralAxis)
  if (!axis || !isSignalAxis(axis))
    throw invalidInput('Select a calibrated spectral axis or photon delay')
  if (axis.length > 1_000_000) throw limitExceeded('Spectral reduction exceeds 1,000,000 channels')
  if (
    levels.some(
      (level) =>
        level.axisLengths.some(
          (entry) => entry.axisId === spectralAxis && entry.length !== axis.length,
        ) || level.axisCoordinates?.some((entry) => entry.axisId === spectralAxis),
    )
  ) {
    throw unsupportedOperation('Spectral reduction requires a shared calibration across levels')
  }
  const indices: number[] = []
  const { coordinates } = axis
  if (coordinates.type === 'linear' || coordinates.type === 'lookup') {
    // A narrow window on a long axis only needs to retain the selected indices.
    for (let i = 0; i < axis.length; i++) {
      const center =
        coordinates.type === 'linear'
          ? coordinates.origin + coordinates.step * i
          : coordinates.values[i]
      if (center !== undefined && center >= from && center <= to) indices.push(i)
    }
  } else {
    for (const { center, channel } of scientificSpectralChannels(dataset, spectralAxis)) {
      if (center >= from && center <= to) indices.push(channel)
    }
  }
  if (!indices.length) throw invalidInput('Spectral range contains no channel centers')
  return new DerivedScientificSpectralDataset(
    dataset,
    spectralAxis,
    { spectralAxis, from, to, reduction },
    `${reduction} of ${indices.length} channels`,
    indices,
  )
}

export function integrateSpectralRange(
  dataset: MultidimensionalRasterDataset,
  options: Readonly<LegacySpectralRangeOptions>,
): LegacySpectralDerivedDataset
export function integrateSpectralRange(
  dataset: ScientificDataset,
  options: Readonly<SpectralRangeOptions>,
): SpectralDerivedDataset
export function integrateSpectralRange(
  dataset: MultidimensionalRasterDataset | ScientificDataset,
  options: Readonly<LegacySpectralRangeOptions | SpectralRangeOptions>,
): LegacySpectralDerivedDataset | SpectralDerivedDataset {
  if (!Number.isFinite(options.from) || !Number.isFinite(options.to) || options.from > options.to) {
    throw invalidInput('Spectral integration range requires finite from <= to')
  }
  let allChannels: readonly SpectralChannel[]
  if (isScientificDataset(dataset)) {
    if (!('spectralAxis' in options)) {
      throw invalidInput('Labeled spectral integration requires spectralAxis')
    }
    allChannels = scientificSpectralChannels(dataset, options.spectralAxis)
  } else {
    allChannels = spectralChannels(dataset)
  }
  const channels = allChannels
    .filter(({ center }) => center >= options.from && center <= options.to)
    .sort((left, right) => left.center - right.center)
  if (channels.length === 0) throw invalidInput('Spectral integration range contains no channels')
  if (isScientificDataset(dataset)) {
    if (!('spectralAxis' in options)) {
      throw invalidInput('Labeled spectral integration requires spectralAxis')
    }
    return new DerivedScientificSpectralDataset(
      dataset,
      options.spectralAxis,
      { kind: 'integrate', channels },
      `Integrated ${channels[0]?.center}-${channels.at(-1)?.center}${channels[0]?.unit ? ` ${channels[0].unit}` : ''}`,
      channels.map(({ channel }) => channel),
    )
  }
  return new DerivedSpectralDataset(
    dataset,
    { kind: 'integrate', channels },
    `Integrated ${channels[0]?.center}-${channels.at(-1)?.center}${channels[0]?.unit ? ` ${channels[0].unit}` : ''}`,
    channels.map(({ channel }) => channel),
  )
}

export interface LegacyBandRatioOptions {
  readonly numerator: number
  readonly denominator: number
}

export interface BandRatioOptions extends LegacyBandRatioOptions {
  readonly spectralAxis: string
}

export function bandRatio(
  dataset: MultidimensionalRasterDataset,
  options: Readonly<LegacyBandRatioOptions>,
): LegacySpectralDerivedDataset
export function bandRatio(
  dataset: ScientificDataset,
  options: Readonly<BandRatioOptions>,
): SpectralDerivedDataset
export function bandRatio(
  dataset: MultidimensionalRasterDataset | ScientificDataset,
  options: Readonly<LegacyBandRatioOptions | BandRatioOptions>,
): LegacySpectralDerivedDataset | SpectralDerivedDataset {
  if (isScientificDataset(dataset)) {
    if (!('spectralAxis' in options)) {
      throw invalidInput('Labeled band ratios require spectralAxis')
    }
    const numerator = nearestSpectralChannel(dataset, options.numerator, options.spectralAxis)
    const denominator = nearestSpectralChannel(dataset, options.denominator, options.spectralAxis)
    return new DerivedScientificSpectralDataset(
      dataset,
      options.spectralAxis,
      { kind: 'ratio', numerator, denominator },
      `Ratio ${numerator.selected}/${denominator.selected}${numerator.unit ? ` ${numerator.unit}` : ''}`,
      [numerator.channel, denominator.channel],
    )
  }
  const numerator = nearestSpectralChannel(dataset, options.numerator)
  const denominator = nearestSpectralChannel(dataset, options.denominator)
  return new DerivedSpectralDataset(
    dataset,
    { kind: 'ratio', numerator, denominator },
    `Ratio ${numerator.selected}/${denominator.selected}${numerator.unit ? ` ${numerator.unit}` : ''}`,
    [numerator.channel, denominator.channel],
  )
}
