import { unsupportedOperation } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import type { ImageSource } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  readScientificSeriesFromPlane,
  type ScientificAxisDescriptor,
  type ScientificDataset,
  type ScientificMetadataObject,
  type ScientificSeriesReadRequest,
} from '../dataset.ts'
import { createContiguousArrayDataset } from '../readers/interchange-shared.ts'
import { indexAxis, microscopyLimits } from '../readers/microscopy-shared.ts'

interface CameraSequence {
  readonly source: ImageSource
  readonly dataOffset: number
  readonly frameStride: number
  readonly frames: number
  readonly sampleType: 'uint16' | 'float32'
  readonly x: ScientificAxisDescriptor
  readonly y: ScientificAxisDescriptor
  readonly unit?: string
  readonly metadata: ScientificMetadataObject
}

// Native XY frames and row-by-frame spectral selections share the same
// interleaved acquisition. Do not concatenate ROIs or read frame metadata
// as samples. The detector's horizontal axis carries spectra when calibrated.
export const cameraSequence = (camera: CameraSequence): ScientificDataset => {
  const { source, dataOffset, x, y, frames, sampleType, frameStride, unit, metadata } = camera
  const bytes = rasterSampleBytes(sampleType)
  if (frameStride % bytes !== 0)
    throw unsupportedOperation('Unaligned camera frame strides are unsupported')
  const image = createContiguousArrayDataset({
    source,
    dataOffset,
    sourceSampleType: sampleType,
    sourceLittleEndian: true,
    axes: [x, y, indexAxis('frame', frames)],
    axisStrides: [1, x.length, frameStride / bytes],
    components: [{ id: 'value', kind: 'intensity', ...(unit ? { unit } : {}) }],
    limits: microscopyLimits,
    planePairs: [
      ['x', 'y'],
      ['y', 'frame'],
      ['x', 'frame'],
    ],
    metadata,
  })
  const descriptor = normalizeScientificDatasetDescriptor({
    ...image.descriptor,
    capabilities: {
      ...image.descriptor.capabilities,
      seriesReads: { kind: 'axes', axes: ['x', 'y'] },
    },
  })
  return Object.freeze({
    descriptor,
    readPlane: image.readPlane.bind(image),
    readSeries(request: Readonly<ScientificSeriesReadRequest>) {
      return readScientificSeriesFromPlane(image, ['x', 'y'], request)
    },
  })
}
