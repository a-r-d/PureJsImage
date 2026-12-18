import { readFileSync } from 'node:fs'
import { rasterSampleBytes } from '../src/raster.ts'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import type { ScientificReader } from '../src/scientific/reader.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { MemorySource } from '../src/source.ts'

export const instrumentFile = (name: string) =>
  readFileSync(`tests/fixtures/scientific-containers/${name}`)

export const text = (s: string) => new TextEncoder().encode(s)
export function resource(name: string, bytes: Uint8Array) {
  return { primary: { id: 'input', name, source: new MemorySource(bytes) } }
}
export async function inspect(
  reader: ScientificReader,
  name: string,
  bytes: Uint8Array,
  fixedIndices: readonly { axisId: string; index: number }[] = [],
) {
  const context = resource(name, bytes)
  if (!(await reader.probe(context)).confidence) throw new Error(`Missing probe for ${name}`)
  const doc = await reader.open(context)
  try {
    const dataset = await doc.openDataset(doc.datasets[0]?.id ?? '')
    const descriptor = dataset.descriptor
    const axes = descriptor.axes
    const values =
      axes.length === 1
        ? await seriesValues(dataset)
        : await planeValues(dataset, undefined, fixedIndices)
    return { values, axes, descriptor }
  } finally {
    await doc.close?.()
  }
}

export const planeValues = async (
  dataset: ScientificDataset,
  displayAxes?: readonly [string, string],
  fixedIndices: readonly { readonly axisId: string; readonly index: number }[] = [],
): Promise<number[]> => {
  const values: number[] = []
  const resolvedAxes = displayAxes ?? [
    dataset.descriptor.axes[0]?.id ?? '',
    dataset.descriptor.axes[1]?.id ?? '',
  ]
  for await (const block of dataset.readPlane({
    displayAxes: resolvedAxes,
    fixedIndices,
  })) {
    const sampleBytes = rasterSampleBytes(block.format.sampleType)
    const pixelBytes = sampleBytes * block.format.channels
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let y = 0; y < block.height; y += 1) {
      for (let x = 0; x < block.width; x += 1) {
        for (let channel = 0; channel < block.format.channels; channel += 1) {
          values.push(
            readRasterSample(
              block.data,
              view,
              y * block.stride + x * pixelBytes + channel * sampleBytes,
              block.format.sampleType,
            ),
          )
        }
      }
    }
  }
  return values
}

export const seriesValues = async (dataset: ScientificDataset): Promise<number[]> => {
  const values: number[] = []
  const axis = dataset.descriptor.axes[0]
  if (axis === undefined) throw new Error('Test dataset has no series axis')
  const readSeries = dataset.readSeries
  if (readSeries === undefined) throw new Error('Test dataset has no series reader')
  for await (const block of readSeries.call(dataset, { axisId: axis.id, fixedIndices: [] })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const sampleBytes = rasterSampleBytes(block.format.sampleType)
    for (let index = 0; index < block.length; index += 1) {
      values.push(
        readRasterSample(
          block.data,
          view,
          index * sampleBytes * block.format.channels,
          block.format.sampleType,
        ),
      )
    }
  }
  return values
}
