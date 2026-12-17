import { throwIfAborted } from '../../abort.ts'
import { unsupportedOperation } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  normalizeScientificSeriesReadRequest,
  type ScientificDataset,
} from '../dataset.ts'
import { isMat5, type Mat5Variable, mat5Order, mat5Variables } from '../formats/mat5.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { indexAxis, microscopyLimits } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const mat5ReaderDescriptor = Object.freeze({
  id: 'purejsimage/mat5',
  version: '1.0.0',
  format: 'MATLAB Level 5',
  extensions: Object.freeze(['mat']),
  mediaTypes: Object.freeze(['application/x-matlab-data']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

const mat5Dataset = (variable: Mat5Variable, little: boolean): ScientificDataset => {
  const { name, lengths, sampleType, storage, offset, compressed } = variable
  let stride = 1
  const strides = new Map<string, number>()
  const axes = lengths.map((length, i) => {
    const id = i === 0 ? 'row' : i === 1 ? 'column' : `dim${i + 1}`
    strides.set(id, stride)
    stride *= length
    return indexAxis(id, length)
  })
  const components = [{ id: 'value', kind: 'scalar' as const }]
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType,
    components,
    metadata: {
      matlab: {
        path: `/${name}`,
        class:
          sampleType === 'float64' ? 'double' : sampleType === 'float32' ? 'single' : sampleType,
        storage,
        compressed,
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'any-axis-pair' },
      seriesReads: { kind: 'any-axis' },
    },
  })
  const layout = {
    sourceSampleType: storage,
    sourceLittleEndian: little,
    components,
    limits: microscopyLimits,
    ...(sampleType === storage ? {} : { transform: { scale: 1, offset: 0 } }),
  }
  return {
    descriptor,
    async *readPlane(request) {
      const selected = normalizeScientificPlaneReadRequest(descriptor, request)
      throwIfAborted(selected.signal)
      const source = await variable.pixels(selected)
      // Read in the order of the stored samples. Reading one displayed row
      // across a column-major matrix would transfer almost the entire plane.
      const [horizontal, vertical] = selected.displayAxes
      const transpose = (strides.get(horizontal) ?? 0) > (strides.get(vertical) ?? 0)
      const displayAxes: readonly [string, string] = transpose
        ? [vertical, horizontal]
        : selected.displayAxes
      const array = createContiguousArrayDataset({
        ...layout,
        source,
        dataOffset: offset,
        axes,
        planePairs: [displayAxes],
      })
      if (!transpose) {
        yield* array.readPlane(selected)
        return
      }
      const bytes = rasterSampleBytes(sampleType)
      for await (const block of array.readPlane({
        ...selected,
        displayAxes,
        x: selected.y,
        y: selected.x,
        width: selected.height,
        height: selected.width,
      })) {
        const { width, height, format } = block
        const data = new Uint8Array(width * height * bytes)
        let out = 0
        for (let x = 0; x < width; x++) {
          let start = x * bytes
          for (let y = 0; y < height; y++) {
            for (let k = 0; k < bytes; k++) data[out++] = block.data[start + k] ?? 0
            start += block.stride
          }
        }
        block.release?.()
        yield {
          x: block.y,
          y: block.x,
          width: height,
          height: width,
          format,
          data,
          stride: height * bytes,
        }
      }
    },
    async *readSeries(request) {
      const selected = normalizeScientificSeriesReadRequest(descriptor, request)
      throwIfAborted(selected.signal)
      const source = await variable.pixels(selected)
      let first = 0
      for (const fixed of selected.fixedIndices)
        first += fixed.index * (strides.get(fixed.axisId) ?? 0)
      const array = createContiguousArrayDataset({
        ...layout,
        source,
        dataOffset: offset + first * rasterSampleBytes(storage),
        axes: axes.filter((axis) => axis.id === selected.axisId),
        axisStrides: [strides.get(selected.axisId) ?? 1],
      })
      if (!array.readSeries) throw unsupportedOperation('Missing MAT series reader')
      yield* array.readSeries({ ...selected, fixedIndices: [] })
    },
  }
}

export const mat5Reader: ScientificReader = Object.freeze({
  descriptor: mat5ReaderDescriptor,
  matchesHeader: isMat5,
  async probe(context: Readonly<ScientificOpenContext>) {
    return { confidence: (await mat5Order(context.primary.source, context)) === undefined ? 0 : 1 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { source } = context.primary
    const little = await mat5Order(source, context)
    if (little === undefined)
      throw unsupportedOperation('Expected a MATLAB Level 5 header and endian marker')
    const entries = []
    for await (const variable of mat5Variables(source, little, context)) {
      entries.push({
        id: variable.name,
        name: variable.name,
        dataset: mat5Dataset(variable, little),
      })
    }
    if (!entries.length) throw unsupportedOperation('No dense real MATLAB Level 5 variables')
    return arrayDocument(context, mat5ReaderDescriptor, entries, {
      byteOrder: little ? 'little' : 'big',
    })
  },
})
