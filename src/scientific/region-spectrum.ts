import { throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { rasterSampleBytes } from '../raster.ts'
import {
  normalizeScientificPlaneReadRequest,
  resolveScientificAxisAtResolutionLevel,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  type ScientificSeriesBlock,
  supportsScientificSeriesRead,
} from './dataset.ts'
import { rasterBlockToNumericTile } from './numeric-tile.ts'
import { type ScalarNoData, scalarNoData, usableScalar } from './scalar-no-data.ts'
import { readScalarStrips } from './scalar-strips.ts'
import { isSignalAxis } from './spectral.ts'

export interface RegionSpectrumOptions extends ScientificPlaneReadRequest {
  /** Leave this axis out of fixedIndices. Each returned value represents one channel. */
  readonly spectralAxis: string
  readonly reduction: 'sum' | 'mean'
}

export interface RegionSpectrum {
  /** Calibrated channel centers in acquisition order. */
  readonly coordinates: Float64Array<ArrayBuffer>
  /** A missing or non-finite sample makes that channel NaN. */
  readonly values: Float64Array<ArrayBuffer>
  readonly coordinateUnit?: string
  readonly valueUnit?: string
  readonly pixels: number
  readonly reduction: 'sum' | 'mean'
}

const accumulate = (block: ScientificSeriesBlock, values: Float64Array, missing: ScalarNoData) => {
  const stride = rasterSampleBytes(block.format.sampleType) * block.length
  const tile = rasterBlockToNumericTile(
    {
      x: 0,
      y: 0,
      width: block.length,
      height: 1,
      format: block.format,
      stride,
      ...(block.format.planar ? { planeStride: stride } : {}),
      data: block.data,
    },
    { targetSampleType: 'float64' },
  )
  try {
    const input = tile.data
    if (!(input instanceof Float64Array)) throw invalidInput('Expected numeric spectrum values')
    let target = block.start
    for (let i = 0; i < block.length; i++, target++) {
      const value = input[i] ?? Number.NaN
      values[target] = usableScalar(value, missing) ? (values[target] ?? 0) + value : Number.NaN
    }
  } finally {
    tile.release()
  }
}

/** Compute a spectrum over a rectangular region without materializing a spectral cube. */
export async function readRegionSpectrum(
  dataset: ScientificDataset,
  options: Readonly<RegionSpectrumOptions>,
): Promise<RegionSpectrum> {
  const { spectralAxis, reduction, ...region } = options
  const { descriptor } = dataset
  const { components } = descriptor
  throwIfAborted(region.signal)
  if (reduction !== 'sum' && reduction !== 'mean')
    throw invalidInput('Choose a spatial sum or mean')
  if (components.length !== 1 || !descriptor.capabilities.regionReads)
    throw unsupportedOperation('A region spectrum requires single-component region reads')
  const first = normalizeScientificPlaneReadRequest(descriptor, {
    ...region,
    fixedIndices: [...region.fixedIndices, { axisId: spectralAxis, index: 0 }],
  })
  const axis = resolveScientificAxisAtResolutionLevel(
    descriptor,
    spectralAxis,
    first.resolutionLevel,
  )
  const calibration = axis.coordinates
  if (!isSignalAxis(axis) || (calibration.type !== 'linear' && calibration.type !== 'lookup'))
    throw invalidInput('Select a calibrated spectral axis')
  const pixels = first.width * first.height
  if (!Number.isSafeInteger(pixels) || axis.length > 1_000_000)
    throw limitExceeded('Region spectrum exceeds safe pixel count or 1,000,000 channels')
  const coordinates = new Float64Array(axis.length)
  if (calibration.type === 'lookup') coordinates.set(calibration.values)
  else
    for (let i = 0; i < axis.length; i++) coordinates[i] = calibration.origin + calibration.step * i
  const values = new Float64Array(axis.length)
  const { signal, displayAxes, resolutionLevel } = first
  const missing = scalarNoData(descriptor, resolutionLevel)
  const fixed = first.fixedIndices.filter(({ axisId }) => axisId !== spectralAxis)
  if (dataset.readSeries && supportsScientificSeriesRead(descriptor, spectralAxis)) {
    // Spectrometer records are contiguous in many acquisition files. Consume each once.
    const column = { axisId: displayAxes[0], index: 0 }
    const row = { axisId: displayAxes[1], index: 0 }
    const request = {
      axisId: spectralAxis,
      fixedIndices: [...fixed, column, row],
      resolutionLevel,
      ...(signal ? { signal } : {}),
    }
    for (row.index = first.y; row.index < first.y + first.height; row.index++) {
      for (column.index = first.x; column.index < first.x + first.width; column.index++) {
        throwIfAborted(signal)
        let next = 0
        for await (const block of dataset.readSeries(request)) {
          try {
            throwIfAborted(signal)
            if (
              block.start !== next ||
              !Number.isSafeInteger(block.length) ||
              block.length <= 0 ||
              block.length > axis.length - next ||
              block.format.channels !== 1 ||
              block.format.sampleType !== descriptor.sampleType ||
              block.data.byteLength !== block.length * rasterSampleBytes(block.format.sampleType)
            )
              throw invalidInput('Invalid or out-of-order spectral series block')
            accumulate(block, values, missing)
            next += block.length
          } finally {
            block.release?.()
          }
        }
        if (next !== axis.length) throw invalidInput('Incomplete spectral series')
      }
    }
  } else {
    // Plane-only datasets (including ENVI) can read a spatial crop one band at a time.
    for (let i = 0; i < axis.length; i++) {
      throwIfAborted(signal)
      const plane = { ...first, fixedIndices: [...fixed, { axisId: spectralAxis, index: i }] }
      let total = 0
      for await (const strip of readScalarStrips(dataset, plane)) {
        throwIfAborted(signal)
        for (let row = 0; row < strip.height; row++) {
          let offset = row * strip.rowStrideElements
          for (let x = 0; x < strip.width; x++) {
            const value = strip.data[offset++] ?? Number.NaN
            total += usableScalar(value, missing) ? value : Number.NaN
          }
        }
      }
      values[i] = total
    }
  }
  throwIfAborted(signal)
  if (reduction === 'mean')
    for (let i = 0; i < values.length; i++) values[i] = (values[i] ?? 0) / pixels
  const valueUnit = components[0]?.unit
  return {
    coordinates,
    values,
    pixels,
    reduction,
    ...(axis.unit === undefined ? {} : { coordinateUnit: axis.unit }),
    ...(valueUnit === undefined ? {} : { valueUnit }),
  }
}
