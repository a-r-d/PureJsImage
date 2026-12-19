import { canonicalJson } from '../../analysis/canonical-json.ts'
import { normalizeScientificPlaneReadRequest, type ScientificDataset } from '../dataset.ts'
import { copyNativePlane } from '../native-plane.ts'
import type { OmeZarrStackPlan } from './plan.ts'

export const receiptKey = 'purejsimage.json'
export const groupKey = '.zgroup'
export const encode = (value: unknown): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(canonicalJson(value, { maxBytes: 1_048_576, maxValues: 100_000 }))

export const groupBytes = () => encode({ zarr_format: 2 })

export const stackMetadata = (plan: OmeZarrStackPlan) => {
  const { sampleType, channels, scale, translation, spaceUnits, shape, chunks, dtype } = plan
  const min = sampleType === 'int16' ? -32768 : 0
  const max =
    sampleType === 'int16'
      ? 32767
      : sampleType === 'uint16'
        ? 65535
        : sampleType === 'uint8'
          ? 255
          : 1
  const window = { min, max, start: min, end: max }
  const axes = [
    { name: 'c', type: 'channel' },
    ...['z', 'y', 'x'].map((name, i) => ({ name, type: 'space', unit: spaceUnits[i] })),
  ]
  const datasets = [
    {
      path: '0',
      coordinateTransformations: [
        { type: 'scale', scale },
        { type: 'translation', translation },
      ],
    },
  ]
  return {
    '.zattrs': {
      multiscales: [{ version: '0.4', axes, datasets }],
      omero: { channels: channels.map((channel) => ({ ...channel, window })) },
    },
    '0/.zattrs': { _ARRAY_DIMENSIONS: ['c', 'z', 'y', 'x'] },
    '0/.zarray': {
      zarr_format: 2,
      shape,
      chunks,
      dtype,
      compressor: null,
      filters: null,
      order: 'C',
      fill_value: 0,
      dimension_separator: '/',
    },
  }
}

export interface StackChunk {
  readonly index: number
  readonly key: string
  readonly c: number
  readonly z: number
  readonly x: number
  readonly y: number
}

export function* stackChunks(plan: OmeZarrStackPlan): Generator<StackChunk> {
  const [channels, depth, height, width] = plan.shape
  const [, , rows, cols] = plan.chunks
  let index = 0
  for (let c = 0; c < channels; c++)
    for (let z = 0; z < depth; z++)
      for (let y = 0; y < height; y += rows)
        for (let x = 0; x < width; x += cols)
          yield { index: index++, key: `0/${c}/${z}/${y / rows}/${x / cols}`, c, z, y, x }
}

export const readStackChunk = async (
  dataset: ScientificDataset,
  plan: OmeZarrStackPlan,
  chunk: StackChunk,
  buffer: Uint8Array,
  signal?: AbortSignal,
) => {
  const [, , rows, cols] = plan.chunks
  const { x, y, c, z } = chunk
  const width = Math.min(cols, plan.shape[3] - x)
  const height = Math.min(rows, plan.shape[2] - y)
  const request = normalizeScientificPlaneReadRequest(dataset.descriptor, {
    displayAxes: ['x', 'y'],
    fixedIndices: [
      { axisId: plan.channelAxis, index: c },
      { axisId: 'z', index: plan.reverseZ ? plan.shape[1] - 1 - z : z },
    ],
    x,
    y,
    width,
    height,
    ...(signal ? { signal } : {}),
  })
  // Reuse one tile. Only edge chunks need their padding cleared.
  if (width !== cols || height !== rows) buffer.fill(0)
  await copyNativePlane(dataset, request, buffer, cols)
}
