import { throwIfAborted } from '../../abort.ts'
import { openZipArchive } from '../../archive/zip.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type RasterBlock, type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { MemorySource, readExactly } from '../../source.ts'
import {
  type NormalizedScientificDatasetDescriptor,
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  normalizeScientificSeriesReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
  type ScientificMetadataObject,
  type ScientificPlaneReadRequest,
  type ScientificSeriesBlock,
  type ScientificSeriesReadRequest,
} from '../dataset.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import type { Hdf5CompoundDatatype, Hdf5Datatype } from '../formats/hdf5-dataset.ts'
import { type Hdf5File, type Hdf5OpenOptions, openHdf5File } from '../formats/hdf5-file.ts'
import {
  inspectVeloxDenseSpectrum,
  inspectVeloxSpectrumStream,
  readVeloxEnergyRows,
  readVeloxJsonColumns,
  readVeloxPointSpectrum,
  type VeloxDenseSpectrumEntry,
  type VeloxJsonByteBudget,
  type VeloxSpectrumStreamEntry,
} from '../formats/velox-emd.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { arrayDocument, resourceHasHint } from './shared.ts'

export interface VeloxEmdReaderLimits {
  readonly maxDatasets: number
  readonly maxJsonBytes: number
  readonly maxTotalJsonBytes: number
  readonly maxOutputBytes: number
}

export interface VeloxEmdReaderOptions {
  /** ZIP entry to read. Defaults to the first EMD member in directory order. */
  readonly archiveMember?: string
  readonly hdf5?: Readonly<Hdf5OpenOptions>
  readonly limits?: Readonly<Partial<VeloxEmdReaderLimits>>
}

interface ResolvedLimits extends VeloxEmdReaderLimits {}

interface VeloxSampleLayout {
  readonly sampleType: RasterSampleType
  readonly components: 1 | 2
  readonly elementBytes: number
  readonly littleEndian: boolean
  readonly frequencyDomain?: Readonly<{
    positiveFrequencyOnly: true
    centered: false
    storage: 'half-even' | 'half-odd'
  }>
}

interface VeloxDatasetEntry {
  readonly id: string
  readonly name: string
  readonly dataset: ScientificDataset
}

const defaults: ResolvedLimits = Object.freeze({
  maxDatasets: 4_096,
  maxJsonBytes: 1_048_576,
  maxTotalJsonBytes: 67_108_864,
  maxOutputBytes: 268_435_456,
})

const positiveSafeInteger = (label: string, value: number): number => {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(`${label} must be a positive safe integer`)
  }
  return value
}

const resolveLimits = (input: Readonly<Partial<VeloxEmdReaderLimits>> = {}): ResolvedLimits =>
  Object.freeze({
    maxDatasets: positiveSafeInteger(
      'Velox EMD maxDatasets',
      input.maxDatasets ?? defaults.maxDatasets,
    ),
    maxJsonBytes: positiveSafeInteger(
      'Velox EMD maxJsonBytes',
      input.maxJsonBytes ?? defaults.maxJsonBytes,
    ),
    maxTotalJsonBytes: positiveSafeInteger(
      'Velox EMD maxTotalJsonBytes',
      input.maxTotalJsonBytes ?? defaults.maxTotalJsonBytes,
    ),
    maxOutputBytes: positiveSafeInteger(
      'Velox EMD maxOutputBytes',
      input.maxOutputBytes ?? defaults.maxOutputBytes,
    ),
  })

const checkedProduct = (values: readonly number[], maximum: number, label: string): number => {
  let product = 1n
  for (const value of values) {
    product *= BigInt(value)
    if (product > BigInt(maximum)) throw limitExceeded(`${label} exceeds ${maximum} bytes`)
  }
  return Number(product)
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const nestedValue = (value: unknown, path: readonly string[]): unknown => {
  let current = value
  for (const key of path) {
    if (!isRecord(current)) return undefined
    current = current[key]
  }
  return current
}

const optionalString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

const optionalFiniteNumber = (value: unknown): number | undefined => {
  const number = typeof value === 'string' && value.length > 0 ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined
}

const primitiveSampleLayout = (datatype: Hdf5Datatype): VeloxSampleLayout => {
  if (datatype.kind === 'float') {
    const sampleType =
      datatype.format === 'binary16'
        ? 'float16'
        : datatype.format === 'binary32'
          ? 'float32'
          : 'float64'
    return Object.freeze({
      sampleType,
      components: 1,
      elementBytes: datatype.byteLength,
      littleEndian: datatype.byteLength > 1 && datatype.byteOrder === 'little-endian',
    })
  }
  if (datatype.kind !== 'integer') {
    throw unsupportedOperation('Velox EMD image data is not a supported numeric array')
  }
  if (
    datatype.bitOffset !== 0 ||
    datatype.bitPrecision !== datatype.byteLength * 8 ||
    datatype.lowPadding !== 0 ||
    datatype.highPadding !== 0
  ) {
    throw unsupportedOperation('Velox EMD image data uses a packed integer datatype')
  }
  let sampleType: RasterSampleType
  if (datatype.signed) {
    if (datatype.byteLength === 1) sampleType = 'int8'
    else if (datatype.byteLength === 2) sampleType = 'int16'
    else if (datatype.byteLength === 4) sampleType = 'int32'
    else throw unsupportedOperation('Velox EMD signed integer width is unsupported')
  } else if (datatype.byteLength === 1) sampleType = 'uint8'
  else if (datatype.byteLength === 2) sampleType = 'uint16'
  else if (datatype.byteLength === 4) sampleType = 'uint32'
  else if (datatype.byteLength === 8) sampleType = 'uint64'
  else throw unsupportedOperation('Velox EMD unsigned integer width is unsupported')
  return Object.freeze({
    sampleType,
    components: 1,
    elementBytes: datatype.byteLength,
    littleEndian: datatype.byteLength > 1 && datatype.byteOrder === 'little-endian',
  })
}

const complexSampleLayout = (datatype: Hdf5CompoundDatatype): VeloxSampleLayout => {
  if (datatype.byteLength !== 8 || datatype.members.length !== 2) {
    throw unsupportedOperation('Velox EMD compound image data is not one complex float32 value')
  }
  const real = datatype.members[0]
  const imaginary = datatype.members[1]
  if (
    real === undefined ||
    imaginary === undefined ||
    real.offset !== 0 ||
    imaginary.offset !== 4 ||
    real.datatype.kind !== 'float' ||
    imaginary.datatype.kind !== 'float' ||
    real.datatype.format !== 'binary32' ||
    imaginary.datatype.format !== 'binary32' ||
    real.datatype.byteOrder !== imaginary.datatype.byteOrder
  ) {
    throw unsupportedOperation('Velox EMD complex image members are not paired float32 values')
  }
  const pair = `${real.name}\0${imaginary.name}`
  const frequencyDomain =
    pair === 'realFloatHalfEven\0imagFloatHalfEven'
      ? Object.freeze({
          positiveFrequencyOnly: true as const,
          centered: false as const,
          storage: 'half-even' as const,
        })
      : pair === 'realFloatHalfOdd\0imagFloatHalfOdd'
        ? Object.freeze({
            positiveFrequencyOnly: true as const,
            centered: false as const,
            storage: 'half-odd' as const,
          })
        : undefined
  if (frequencyDomain === undefined && pair !== 'realFloat\0imagFloat') {
    throw unsupportedOperation('Velox EMD complex image member names are unsupported')
  }
  return Object.freeze({
    sampleType: 'float32',
    components: 2,
    elementBytes: 8,
    littleEndian: real.datatype.byteOrder === 'little-endian',
    ...(frequencyDomain === undefined ? {} : { frequencyDomain }),
  })
}

const sampleLayout = (datatype: Hdf5Datatype): VeloxSampleLayout =>
  datatype.kind === 'compound' ? complexSampleLayout(datatype) : primitiveSampleLayout(datatype)

const canonicalData = (
  input: Uint8Array<ArrayBuffer>,
  shape: readonly number[],
  horizontalAxis: number,
  verticalAxis: number | undefined,
  layout: VeloxSampleLayout,
): Uint8Array<ArrayBuffer> => {
  const width = shape[horizontalAxis]
  const height = verticalAxis === undefined ? 1 : shape[verticalAxis]
  if (width === undefined || height === undefined)
    throw invalidInput('Velox EMD block shape is incomplete')
  const strides = new Array<number>(shape.length)
  let stride = 1
  for (let axis = shape.length - 1; axis >= 0; axis -= 1) {
    strides[axis] = stride
    stride *= shape[axis] ?? 0
  }
  const horizontalStride = strides[horizontalAxis] ?? 0
  const verticalStride = verticalAxis === undefined ? 0 : (strides[verticalAxis] ?? 0)
  const direct = horizontalStride === 1 && (height === 1 || verticalStride === width)
  const output = direct ? input : new Uint8Array(input.byteLength)
  if (!direct) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const source = (y * verticalStride + x * horizontalStride) * layout.elementBytes
        output.set(
          input.subarray(source, source + layout.elementBytes),
          (y * width + x) * layout.elementBytes,
        )
      }
    }
  }
  const componentBytes = rasterSampleBytes(layout.sampleType)
  if (layout.littleEndian && componentBytes > 1) {
    for (let offset = 0; offset < output.byteLength; offset += componentBytes) {
      for (let left = 0, right = componentBytes - 1; left < right; left += 1, right -= 1) {
        const value = output[offset + left] ?? 0
        output[offset + left] = output[offset + right] ?? 0
        output[offset + right] = value
      }
    }
  }
  return output
}

class VeloxScientificDataset implements ScientificDataset {
  readonly descriptor: NormalizedScientificDatasetDescriptor
  readonly #file: Hdf5File
  readonly #path: string
  readonly #layout: VeloxSampleLayout
  readonly #maxOutputBytes: number

  constructor(
    file: Hdf5File,
    path: string,
    layout: VeloxSampleLayout,
    descriptor: NormalizedScientificDatasetDescriptor,
    maxOutputBytes: number,
  ) {
    this.#file = file
    this.#path = path
    this.#layout = layout
    this.descriptor = descriptor
    this.#maxOutputBytes = maxOutputBytes
  }

  async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
    const normalized = normalizeScientificPlaneReadRequest(this.descriptor, request)
    checkedProduct(
      [normalized.width, normalized.height, this.#layout.elementBytes],
      this.#maxOutputBytes,
      'Velox EMD selected plane',
    )
    const horizontal = this.descriptor.axes.findIndex(({ id }) => id === normalized.displayAxes[0])
    const vertical = this.descriptor.axes.findIndex(({ id }) => id === normalized.displayAxes[1])
    const fixed = new Map(normalized.fixedIndices.map(({ axisId, index }) => [axisId, index]))
    const start = this.descriptor.axes.map((axis, index) =>
      index === horizontal
        ? normalized.x
        : index === vertical
          ? normalized.y
          : (fixed.get(axis.id) ?? 0),
    )
    const shape = this.descriptor.axes.map((_axis, index) =>
      index === horizontal ? normalized.width : index === vertical ? normalized.height : 1,
    )
    for await (const block of this.#file.readDataset(
      this.#path,
      { start, shape },
      normalized.signal === undefined ? {} : { signal: normalized.signal },
    )) {
      throwIfAborted(normalized.signal)
      const width = block.shape[horizontal]
      const height = block.shape[vertical]
      const x = block.start[horizontal]
      const y = block.start[vertical]
      if (width === undefined || height === undefined || x === undefined || y === undefined) {
        throw invalidInput('Velox EMD selected plane block is incomplete')
      }
      yield Object.freeze({
        x,
        y,
        width,
        height,
        stride: width * this.#layout.elementBytes,
        format: Object.freeze({
          sampleType: this.#layout.sampleType,
          channels: this.#layout.components,
          planar: false,
        }),
        data: canonicalData(block.data, block.shape, horizontal, vertical, this.#layout),
      })
    }
  }

  async *readSeries(
    request: Readonly<ScientificSeriesReadRequest>,
  ): AsyncIterable<ScientificSeriesBlock> {
    const normalized = normalizeScientificSeriesReadRequest(this.descriptor, request)
    const selected = this.descriptor.axes.findIndex(({ id }) => id === normalized.axisId)
    checkedProduct(
      [normalized.length, this.#layout.elementBytes],
      this.#maxOutputBytes,
      'Velox EMD selected series',
    )
    const fixed = new Map(normalized.fixedIndices.map(({ axisId, index }) => [axisId, index]))
    const start = this.descriptor.axes.map((axis, index) =>
      index === selected ? normalized.start : (fixed.get(axis.id) ?? 0),
    )
    const shape = this.descriptor.axes.map((_axis, index) =>
      index === selected ? normalized.length : 1,
    )
    for await (const block of this.#file.readDataset(
      this.#path,
      { start, shape },
      normalized.signal === undefined ? {} : { signal: normalized.signal },
    )) {
      const blockStart = block.start[selected]
      const length = block.shape[selected]
      if (blockStart === undefined || length === undefined) {
        throw invalidInput('Velox EMD selected series block is incomplete')
      }
      yield Object.freeze({
        start: blockStart,
        length,
        format: Object.freeze({
          sampleType: this.#layout.sampleType,
          channels: this.#layout.components,
          planar: false,
        }),
        data: canonicalData(block.data, block.shape, selected, undefined, this.#layout),
      })
    }
  }
}

export const veloxEmdReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/velox-emd',
  version: '1.0.0',
  format: 'FEI/Thermo Velox EMD',
  extensions: Object.freeze(['emd']),
  mediaTypes: Object.freeze(['application/x-hdf5']),
  capabilities: Object.freeze({
    datasets: 'image-arrays-and-dense-or-streamed-spectra',
    axes: 'x-y-frame-or-energy-series-or-x-y-frame-energy',
    nativePrecision: true,
    rangeReads: true,
  }),
})

const frameAxes = (
  context: Readonly<ScientificOpenContext>,
  id: string,
  metadataPath: string,
  frameMetadata: readonly ScientificMetadataObject[],
  width: number,
  height: number,
  frames: number,
) => {
  const metadata = frameMetadata[0]
  if (metadata === undefined) {
    throw invalidInput(`Velox EMD image ${JSON.stringify(id)} has no frame metadata`)
  }
  const calibrationFingerprint = (value: ScientificMetadataObject): string =>
    JSON.stringify([
      nestedValue(value, ['BinaryResult', 'Detector']),
      nestedValue(value, ['BinaryResult', 'PixelSize', 'width']),
      nestedValue(value, ['BinaryResult', 'PixelSize', 'height']),
      nestedValue(value, ['BinaryResult', 'PixelUnitX']),
      nestedValue(value, ['BinaryResult', 'PixelUnitY']),
      nestedValue(value, ['BinaryResult', 'Offset', 'x']),
      nestedValue(value, ['BinaryResult', 'Offset', 'y']),
      nestedValue(value, ['Scan', 'FrameTime']),
    ])
  const firstCalibration = calibrationFingerprint(metadata)
  const calibrationInvariant = frameMetadata.every(
    (value) => calibrationFingerprint(value) === firstCalibration,
  )
  const pixelWidth = optionalFiniteNumber(
    nestedValue(metadata, ['BinaryResult', 'PixelSize', 'width']),
  )
  const pixelHeight = optionalFiniteNumber(
    nestedValue(metadata, ['BinaryResult', 'PixelSize', 'height']),
  )
  const offsetX = optionalFiniteNumber(nestedValue(metadata, ['BinaryResult', 'Offset', 'x']))
  const offsetY = optionalFiniteNumber(nestedValue(metadata, ['BinaryResult', 'Offset', 'y']))
  const unitX = optionalString(nestedValue(metadata, ['BinaryResult', 'PixelUnitX']))
  const unitY = optionalString(nestedValue(metadata, ['BinaryResult', 'PixelUnitY']))
  const frameTime = optionalFiniteNumber(nestedValue(metadata, ['Scan', 'FrameTime']))
  const validXCalibration = pixelWidth !== undefined && pixelWidth !== 0
  const validYCalibration = pixelHeight !== undefined && pixelHeight !== 0
  const validFrameCalibration = frameTime !== undefined && frameTime > 0
  const calibratedX = calibrationInvariant && validXCalibration
  const calibratedY = calibrationInvariant && validYCalibration
  const calibratedFrame = calibrationInvariant && validFrameCalibration
  const calibrationWarnings = [
    ...(calibrationInvariant
      ? []
      : [
          {
            code: 'frame-calibration-conflict',
            message:
              'Calibration-critical metadata differs between frames; global axes use index coordinates.',
          },
        ]),
    ...(!validXCalibration && (pixelWidth !== undefined || unitX !== undefined)
      ? [
          {
            code: 'incomplete-axis-calibration',
            axisId: 'x',
            message:
              'Raw Velox calibration is preserved, but physical unit and evidence were omitted because the step is missing or zero.',
          },
        ]
      : []),
    ...(!validYCalibration && (pixelHeight !== undefined || unitY !== undefined)
      ? [
          {
            code: 'incomplete-axis-calibration',
            axisId: 'y',
            message:
              'Raw Velox calibration is preserved, but physical unit and evidence were omitted because the step is missing or zero.',
          },
        ]
      : []),
    ...(!validFrameCalibration && frameTime !== undefined
      ? [
          {
            code: 'incomplete-axis-calibration',
            axisId: 'frame',
            message:
              'Raw Velox frame timing is preserved, but physical unit and evidence were omitted because the step is missing or zero.',
          },
        ]
      : []),
  ]
  const evidence = (locator: string) =>
    Object.freeze({ kind: 'embedded' as const, resourceId: context.primary.id, locator })
  const axes = [
    Object.freeze({
      id: 'x',
      name: 'X',
      kind: unitX === '1/m' ? ('reciprocal-space' as const) : ('space' as const),
      length: width,
      ...(calibratedX && unitX !== undefined ? { unit: unitX } : {}),
      coordinates: calibratedX
        ? Object.freeze({ type: 'linear' as const, origin: offsetX ?? 0, step: pixelWidth })
        : Object.freeze({ type: 'index' as const }),
      ...(calibratedX
        ? { calibration: evidence(`${metadataPath}[*] BinaryResult.PixelSize.width`) }
        : {}),
    }),
    Object.freeze({
      id: 'y',
      name: 'Y',
      kind: unitY === '1/m' ? ('reciprocal-space' as const) : ('space' as const),
      length: height,
      ...(calibratedY && unitY !== undefined ? { unit: unitY } : {}),
      coordinates: calibratedY
        ? Object.freeze({ type: 'linear' as const, origin: offsetY ?? 0, step: pixelHeight })
        : Object.freeze({ type: 'index' as const }),
      ...(calibratedY
        ? { calibration: evidence(`${metadataPath}[*] BinaryResult.PixelSize.height`) }
        : {}),
    }),
    Object.freeze({
      id: 'frame',
      name: 'Frame',
      kind: calibratedFrame ? ('time' as const) : ('other' as const),
      length: frames,
      ...(calibratedFrame ? { unit: 's' } : {}),
      coordinates: calibratedFrame
        ? Object.freeze({ type: 'linear' as const, origin: 0, step: frameTime })
        : Object.freeze({ type: 'index' as const }),
      ...(calibratedFrame ? { calibration: evidence(`${metadataPath}[*] Scan.FrameTime`) } : {}),
    }),
  ]
  return { metadata, axes, calibrationInvariant, calibrationWarnings }
}

const imageEntry = async (
  file: Hdf5File,
  context: Readonly<ScientificOpenContext>,
  id: string,
  limits: ResolvedLimits,
  jsonBudget: VeloxJsonByteBudget,
): Promise<VeloxDatasetEntry> => {
  const groupPath = `/Data/Image/${id}`
  const dataPath = `${groupPath}/Data`
  const metadataPath = `${groupPath}/Metadata`
  const data = await file.get(
    dataPath,
    context.signal === undefined ? {} : { signal: context.signal },
  )
  const metadataObject = await file.get(
    metadataPath,
    context.signal === undefined ? {} : { signal: context.signal },
  )
  if (data?.kind !== 'dataset' || metadataObject?.kind !== 'dataset') {
    throw invalidInput(`Velox EMD image ${JSON.stringify(id)} lacks Data or Metadata`)
  }
  const dimensions = data.metadata.dataspace.dimensions
  if (data.metadata.dataspace.rank !== 3 || dimensions.some((length) => length < 1)) {
    throw unsupportedOperation(
      `Velox EMD image ${JSON.stringify(id)} is not a rank-3 numeric array`,
    )
  }
  const layout = sampleLayout(data.metadata.datatype)
  const frameMetadata = await readVeloxJsonColumns(
    file,
    metadataObject,
    metadataPath,
    limits.maxJsonBytes,
    limits.maxTotalJsonBytes,
    jsonBudget,
    context.signal,
  )
  const width = dimensions[0]
  const height = dimensions[1]
  const frames = dimensions[2]
  if (width === undefined || height === undefined || frames === undefined) {
    throw invalidInput(`Velox EMD image ${JSON.stringify(id)} has incomplete dimensions`)
  }
  if (frameMetadata.length !== frames) {
    throw invalidInput(
      `Velox EMD image ${JSON.stringify(id)} has ${frames} frames but ${frameMetadata.length} metadata columns`,
    )
  }
  const { metadata, axes, calibrationInvariant, calibrationWarnings } = frameAxes(
    context,
    id,
    metadataPath,
    frameMetadata,
    width,
    height,
    frames,
  )
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType: layout.sampleType,
    components:
      layout.components === 1
        ? [{ id: 'value', name: 'Value', kind: 'scalar' }]
        : [
            { id: 'real', name: 'Real', kind: 'other' },
            { id: 'imaginary', name: 'Imaginary', kind: 'other' },
          ],
    metadata: {
      veloxEmd: {
        imageId: id,
        metadataScope: 'per-frame',
        frameMetadata,
        calibrationInvariant,
        ...(calibrationWarnings.length === 0 ? {} : { warnings: calibrationWarnings }),
        ...(layout.frequencyDomain === undefined
          ? {}
          : { frequencyDomain: layout.frequencyDomain }),
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'any-axis-pair' },
      seriesReads: { kind: 'axes', axes: ['x', 'y', 'frame'] },
    },
  })
  const detector = optionalString(nestedValue(metadata, ['BinaryResult', 'Detector']))
  return {
    id,
    name: detector ?? id,
    dataset: new VeloxScientificDataset(file, dataPath, layout, descriptor, limits.maxOutputBytes),
  }
}

const energyAxis = (
  spectrum: VeloxDenseSpectrumEntry | VeloxSpectrumStreamEntry,
  resourceId: string,
): ScientificAxisDescriptor => {
  const calibration = spectrum.energyCalibration
  return {
    id: 'energy',
    name: 'Energy',
    kind: 'spectral',
    length: spectrum.energyBins,
    ...(calibration === undefined
      ? { coordinates: { type: 'index' } }
      : {
          unit: calibration.unit,
          coordinates: { type: 'linear', origin: calibration.origin, step: calibration.step },
          calibration: {
            kind: 'embedded',
            resourceId,
            locator: `${spectrum.metadataPath}[${'frameMetadata' in spectrum ? '*' : '0'}] Detectors Dispersion and OffsetEnergy`,
          },
        }),
  }
}

const spectrumEntry = async (
  file: Hdf5File,
  context: Readonly<ScientificOpenContext>,
  id: string,
  limits: ResolvedLimits,
  jsonBudget: VeloxJsonByteBudget,
): Promise<VeloxDatasetEntry> => {
  const spectrum = await inspectVeloxDenseSpectrum(file, id, limits, jsonBudget, context.signal)
  const layout = primitiveSampleLayout(spectrum.datatype)
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      energyAxis(spectrum, context.primary.id),
      {
        id: 'series',
        name: 'Series',
        kind: 'index',
        length: spectrum.storedSeries,
        coordinates: { type: 'index' },
      },
    ],
    sampleType: layout.sampleType,
    components: [{ id: 'value', name: 'Value', kind: 'scalar' }],
    metadata: {
      veloxEmd: { spectrumId: id, metadataScope: 'shared', detectorMetadata: spectrum.metadata },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'any-axis-pair' },
      seriesReads: { kind: 'axes', axes: ['energy', 'series'] },
    },
  })
  // Keep existing image IDs stable even if a spectrum uses the very same detector UUID.
  return {
    id: `Spectrum/${id}`,
    name: spectrum.detector,
    dataset: new VeloxScientificDataset(
      file,
      spectrum.dataPath,
      layout,
      descriptor,
      limits.maxOutputBytes,
    ),
  }
}

const eventFormat = Object.freeze({ sampleType: 'uint32', channels: 1, planar: false })

const streamEntry = (
  file: Hdf5File,
  context: Readonly<ScientificOpenContext>,
  stream: VeloxSpectrumStreamEntry,
  maxOutputBytes: number,
): VeloxDatasetEntry => {
  const { id, metadataPath, frameMetadata, width, height, detector, frameOffsets } = stream
  const { axes, calibrationInvariant, calibrationWarnings } = frameAxes(
    context,
    id,
    metadataPath,
    frameMetadata,
    width,
    height,
    frameOffsets.length,
  )
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [...axes, energyAxis(stream, context.primary.id)],
    sampleType: eventFormat.sampleType,
    components: [{ id: 'counts', kind: 'intensity', unit: 'counts' }],
    metadata: {
      veloxEmd: {
        streamId: id,
        detector,
        eventCount: stream.eventCount,
        metadataScope: frameMetadata.length === 1 ? 'shared' : 'per-frame',
        frameMetadata,
        calibrationInvariant,
        ...(calibrationWarnings.length ? { warnings: calibrationWarnings } : {}),
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: {
        kind: 'ordered-axis-pairs',
        pairs: [
          ['x', 'y'],
          ['energy', 'x'],
        ],
      },
      seriesReads: { kind: 'axes', axes: ['energy'] },
    },
  })
  return {
    id: `SpectrumStream/${id}`,
    name: `${detector} spectrum image`,
    dataset: Object.freeze({
      descriptor,
      async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
        const plane = normalizeScientificPlaneReadRequest(descriptor, request)
        checkedProduct([plane.width, plane.height, 4], maxOutputBytes, 'Velox EMD stream plane')
        if (plane.width > 1_048_576)
          throw limitExceeded('Velox EMD stream row exceeds 1048576 pixels')
        const frame = plane.fixedIndices.find((a) => a.axisId === 'frame')?.index ?? 0
        const energy = plane.fixedIndices.find((a) => a.axisId === 'energy')?.index ?? 0
        let y = plane.y
        for await (const data of readVeloxEnergyRows(file, stream, frame, energy, plane)) {
          throwIfAborted(plane.signal)
          yield {
            x: plane.x,
            y: y++,
            width: plane.width,
            height: 1,
            stride: data.length,
            format: eventFormat,
            data,
          }
        }
      },
      async *readSeries(
        request: Readonly<ScientificSeriesReadRequest>,
      ): AsyncIterable<ScientificSeriesBlock> {
        const { start, length, fixedIndices, signal } = normalizeScientificSeriesReadRequest(
          descriptor,
          request,
        )
        const x = fixedIndices.find((a) => a.axisId === 'x')?.index ?? 0
        const y = fixedIndices.find((a) => a.axisId === 'y')?.index ?? 0
        const frame = fixedIndices.find((a) => a.axisId === 'frame')?.index ?? 0
        const { data } = await readVeloxPointSpectrum(file, stream, {
          frame,
          x,
          y,
          start,
          length,
          maxOutputBytes,
          ...(signal ? { signal } : {}),
        })
        throwIfAborted(signal)
        yield { start, length, format: eventFormat, data }
      },
    }),
  }
}

async function looksLikeEmdArchive(context: ScientificOpenContext, options: VeloxEmdReaderOptions) {
  const { source } = context.primary
  if (!options.archiveMember && !resourceHasHint(context.primary, ['zip'], ['application/zip']))
    return undefined
  if (source.size < 30) return undefined
  const header = await readExactly(source, 0, 30, context)
  if (header[0] !== 80 || header[1] !== 75 || header[2] !== 3 || header[3] !== 4) return undefined
  const len = new DataView(header.buffer, header.byteOffset).getUint16(26, true)
  if (len < 5 || len > 4096 || 30 + len > source.size) return undefined
  if (
    !options.archiveMember &&
    new TextDecoder().decode(await readExactly(source, 30 + len - 4, 4, context)).toLowerCase() !==
      '.emd'
  )
    return undefined
  return true
}

async function archiveInput(context: ScientificOpenContext, options: VeloxEmdReaderOptions) {
  if (!(await looksLikeEmdArchive(context, options))) {
    if (options.archiveMember !== undefined) throw invalidInput('Expected a Velox EMD archive')
    return undefined
  }
  const zip = await openZipArchive(
    context.primary.source,
    { maxMemberBytes: 67108864, maxTotalDecodedBytes: 134217728, maxEntries: 256 },
    context.signal,
  )
  const member = zip.entries.find(
    (e) => /\.emd$/iu.test(e.path) && (!options.archiveMember || options.archiveMember === e.path),
  )
  if (!member) throw invalidInput('Missing Velox EMD archive member')
  if (member.compressedBytes > 67108864) throw limitExceeded('Compressed EMD exceeds 64 MiB')
  return { zip, member }
}

const openDocument = async (
  context: Readonly<ScientificOpenContext>,
  options: Readonly<VeloxEmdReaderOptions>,
  limits: ResolvedLimits,
): Promise<ScientificDocument> => {
  const archived = await archiveInput(context, options)
  const source = archived
    ? new MemorySource(await archived.zip.read(archived.member.path, context))
    : context.primary.source
  const file = await openHdf5File(source, {
    ...(options.hdf5 ?? {}),
    ...(context.signal === undefined ? {} : { signal: context.signal }),
  })
  try {
    const readOptions = context.signal === undefined ? {} : { signal: context.signal }
    const ids = async (path: string) =>
      (await file.list(path, readOptions))
        .filter(({ kind }) => kind === 'hard')
        .map(({ name }) => name)
        .sort()
    const imageIds = await ids('/Data/Image')
    const spectrumIds = await ids('/Data/Spectrum')
    const streamIds = await ids('/Data/SpectrumStream')
    const prunedSpectrumImages =
      streamIds.length === 0 && (await ids('/Data/SpectrumImage')).length > 0
    const total = imageIds.length + spectrumIds.length + streamIds.length
    if (total === 0 && prunedSpectrumImages) {
      throw unsupportedOperation(
        'Velox EMD pruned spectrum image has no SpectrumStream event data and cannot be decoded',
      )
    }
    if (total === 0) throw unsupportedOperation('Velox EMD contains no supported images or spectra')
    if (total > limits.maxDatasets) {
      throw limitExceeded(`Velox EMD has ${total} datasets; limit is ${limits.maxDatasets}`)
    }
    const entries: VeloxDatasetEntry[] = []
    const jsonBudget: VeloxJsonByteBudget = { bytes: 0 }
    for (const id of imageIds) {
      throwIfAborted(context.signal)
      entries.push(await imageEntry(file, context, id, limits, jsonBudget))
    }
    for (const id of spectrumIds) {
      throwIfAborted(context.signal)
      entries.push(await spectrumEntry(file, context, id, limits, jsonBudget))
    }
    // Optional streams must not hide usable images or dense spectra. Preserve
    // their order and IDs, and report streams whose headers cannot be mapped.
    const skipped: string[] = []
    let firstError: ImageError | undefined
    let streamFrames = 0
    for (const id of streamIds) {
      throwIfAborted(context.signal)
      try {
        const stream = await inspectVeloxSpectrumStream(
          file,
          id,
          limits,
          jsonBudget,
          context.signal,
        )
        streamFrames += stream.frameOffsets.length
        if (streamFrames > 1_048_576)
          throw limitExceeded('Velox EMD exceeds 1048576 indexed stream frames')
        entries.push(streamEntry(file, context, stream, limits.maxOutputBytes))
      } catch (error) {
        throwIfAborted(context.signal)
        if (
          !(error instanceof ImageError) ||
          (error.code !== 'UNSUPPORTED_OPERATION' && error.code !== 'INVALID_INPUT')
        )
          throw error
        firstError ??= error
        skipped.push(id)
      }
    }
    if (!entries.length && firstError) throw firstError
    return await arrayDocument(
      context,
      veloxEmdReaderDescriptor,
      entries,
      {
        ...(archived
          ? {
              archiveMember: archived.member.path,
              archiveMembers: archived.zip.entries
                .filter((e) => /\.emd$/iu.test(e.path))
                .map((e) => e.path),
            }
          : {}),
        imageCount: imageIds.length,
        spectrumCount: spectrumIds.length,
        prunedSpectrumImages,
        ...(streamIds.length ? { spectrumStreamCount: streamIds.length - skipped.length } : {}),
        ...(skipped.length ? { skippedSpectrumStreams: skipped } : {}),
      },
      () => file.close(),
    )
  } catch (error: unknown) {
    file.close()
    throw error
  }
}

export const createVeloxEmdReader = (
  options: Readonly<VeloxEmdReaderOptions> = {},
): ScientificReader => {
  if (options.archiveMember !== undefined && !/\.emd$/iu.test(options.archiveMember))
    throw invalidInput('Expected a Velox EMD member path')
  const limits = resolveLimits(options.limits)
  return Object.freeze({
    descriptor: veloxEmdReaderDescriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      const hinted = resourceHasHint(
        context.primary,
        veloxEmdReaderDescriptor.extensions,
        veloxEmdReaderDescriptor.mediaTypes,
      )
      const signatureOffset = await probeHdf5Signature(context.primary.source, {
        maxOffsets: hinted ? 8 : 1,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      })
      if (signatureOffset === undefined) {
        const archive = await looksLikeEmdArchive(context, options)
        return archive
          ? { confidence: 0.8, reason: 'ZIP with EMD member' }
          : Object.freeze({ confidence: 0, reason: 'HDF5 signature is absent' })
      }
      let file: Hdf5File | undefined
      try {
        file = await openHdf5File(context.primary.source, {
          ...(options.hdf5 ?? {}),
          knownSignatureOffset: signatureOffset,
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        })
        const version = await file.get(
          '/Version',
          context.signal === undefined ? {} : { signal: context.signal },
        )
        const data = await file.get(
          '/Data',
          context.signal === undefined ? {} : { signal: context.signal },
        )
        const matches =
          version?.kind === 'dataset' &&
          version.metadata.dataspace.elementCount === 1 &&
          (version.metadata.datatype.kind === 'fixed-string' ||
            version.metadata.datatype.kind === 'variable-string') &&
          data?.kind === 'group' &&
          ((await file.get('/Data/Image', context))?.kind === 'group' ||
            (await file.get('/Data/Spectrum', context))?.kind === 'group' ||
            (await file.get('/Data/SpectrumImage', context))?.kind === 'group' ||
            (await file.get('/Data/SpectrumStream', context))?.kind === 'group')
        return Object.freeze({
          confidence: matches ? 0.995 : 0,
          reason: matches
            ? 'HDF5 contains Velox Version and image or spectrum hierarchy'
            : 'Velox EMD hierarchy is absent',
        })
      } catch (error: unknown) {
        throwIfAborted(context.signal)
        if (error instanceof ImageError && error.code === 'LIMIT_EXCEEDED') throw error
        if (!(error instanceof ImageError)) throw error
        return Object.freeze({ confidence: 0, reason: 'Velox EMD hierarchy is absent' })
      } finally {
        file?.close()
      }
    },
    open(context: Readonly<ScientificOpenContext>) {
      return openDocument(context, options, limits)
    },
  })
}

export const veloxEmdReader = createVeloxEmdReader()
