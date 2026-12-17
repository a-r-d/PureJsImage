import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { type ImageSource, MemorySource, readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
  type ScientificMetadataObject,
} from '../dataset.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReaderDescriptor,
} from '../reader.ts'
import { createContiguousArrayDataset } from '../readers/interchange-shared.ts'
import { indexAxis, microscopyLimits } from '../readers/microscopy-shared.ts'
import { singleDatasetDocument } from '../readers/shared.ts'

export const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export const jsonPrefix = (prefix: Uint8Array) => {
  const start = new TextDecoder().decode(prefix).trimStart()
  return !start || start.startsWith('{')
}

// Inspect top-level keys so metadata embedded inside another container does
// not identify its enclosing document. Large manifests get a prefix probe.
export const probeDirectory = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  const bytes = await readExactly(source, 0, Math.min(source.size, 1024), context)
  const text = new TextDecoder().decode(bytes).trimStart()
  if (!text.startsWith('{')) return
  if (bytes.length < source.size) return text
  try {
    const root: unknown = JSON.parse(text)
    return isObject(root) ? root : undefined
  } catch {
    return
  }
}

export const directoryMetadata = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  if (source.size > 1048576) throw limitExceeded('Array metadata exceeds 1 MiB')
  const bytes = await readExactly(source, 0, source.size, context)
  let metadata: unknown
  try {
    metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw invalidInput('Invalid JSON array metadata')
  }
  if (!isObject(metadata)) throw invalidInput('Expected an array metadata object')
  return metadata
}

export const blockResolver = (context: ScientificOpenContext) => {
  const { companions } = context
  if (!companions) throw invalidInput('Array chunks require a companion resolver')
  // A browser directory selection retains the parent path of attributes.json
  // or info. Node already scopes its resolver to that parent directory.
  const name = context.primary.name ?? ''
  const prefix = name.slice(0, name.lastIndexOf('/') + 1)
  return async (path: string, options: AbortOptions) => {
    throwIfAborted(options.signal)
    const chunk = await companions.resolve(
      {
        kind: 'relative-name',
        name: normalizeScientificRelativeName(prefix + path),
      },
      options,
    )
    throwIfAborted(options.signal)
    return chunk?.source
  }
}

export const positiveSizes = (value: unknown, rank: number, label: string) => {
  if (!Array.isArray(value) || value.length !== rank) throw invalidInput(`Invalid ${label} rank`)
  return value.map((n: unknown) => {
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1)
      throw invalidInput(`Invalid ${label}`)
    return n
  })
}

export const chunkBytes = (sampleType: RasterSampleType, shape: readonly number[]) => {
  const size = shape.reduce((n, v) => n * v, rasterSampleBytes(sampleType))
  if (!Number.isSafeInteger(size) || size > 64 * 1024 * 1024)
    throw limitExceeded('Directory array chunk exceeds 64 MiB')
  return size
}

interface Chunk {
  readonly source: ImageSource
  readonly dataOffset: number
  readonly shape: readonly number[]
}

export interface DirectoryGrid {
  readonly axes: readonly ScientificAxisDescriptor[]
  readonly blockSize: readonly number[]
  load(
    index: readonly number[],
    extent: readonly number[],
    options: AbortOptions,
  ): Promise<Chunk | undefined>
}

// Both N5 and raw Neuroglancer volumes store the first dimension contiguously.
// Emit one crop per intersecting tile, so no plane-sized staging area or cache
// of open companion objects is needed.
export const directoryDocument = (
  context: ScientificOpenContext,
  reader: ScientificReaderDescriptor,
  sampleType: RasterSampleType,
  little: boolean,
  grids: readonly DirectoryGrid[],
  metadata: ScientificMetadataObject,
) => {
  const axes = grids[0]?.axes
  const x = axes?.[0]?.id
  const y = axes?.[1]?.id
  if (!axes || !x || !y) throw invalidInput('Expected a directory array with two or more axes')
  const components = [{ id: 'value', kind: 'scalar' as const }]
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType,
    components,
    metadata,
    levels: grids.map(({ axes }, level) => ({
      level,
      axisLengths: axes.map(({ id, length }) => ({ axisId: id, length })),
      axisCoordinates: axes.map(({ id, coordinates }) => ({ axisId: id, coordinates })),
    })),
    capabilities: {
      regionReads: true,
      resolutionLevels: grids.length > 1,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [[x, y]] },
    },
  })
  const bytes = rasterSampleBytes(sampleType)
  const dataset: ScientificDataset = {
    descriptor,
    async *readPlane(request) {
      const selected = normalizeScientificPlaneReadRequest(descriptor, request)
      const grid = grids[selected.resolutionLevel]
      if (!grid) throw invalidInput('Array scale is unavailable')
      const { blockSize } = grid
      const dx = blockSize[0] ?? 1
      const dy = blockSize[1] ?? 1
      const right = selected.x + selected.width
      const bottom = selected.y + selected.height
      const left = Math.floor(selected.x / dx)
      const top = Math.floor(selected.y / dy)
      const columns = Math.ceil(right / dx)
      const rows = Math.ceil(bottom / dy)
      if ((columns - left) * (rows - top) > 65536)
        throw limitExceeded('Directory array selection exceeds 65536 chunks')
      const origin = [selected.x, selected.y, ...selected.fixedIndices.map((f) => f.index)]
      const index = origin.map((v, i) => Math.floor(v / (blockSize[i] ?? 1)))
      for (let by = top; by < rows; by++)
        for (let bx = left; bx < columns; bx++) {
          index[0] = bx
          index[1] = by
          const start = index.map((value, i) => value * (blockSize[i] ?? 1))
          const extent = grid.axes.map(({ length }, i) =>
            Math.min(blockSize[i] ?? 1, length - (start[i] ?? 0)),
          )
          const leftEdge = bx * dx
          const topEdge = by * dy
          const x0 = Math.max(selected.x, leftEdge)
          const y0 = Math.max(selected.y, topEdge)
          const width = Math.min(right, leftEdge + (extent[0] ?? 1)) - x0
          const height = Math.min(bottom, topEdge + (extent[1] ?? 1)) - y0
          const chunk = await grid.load(
            index,
            extent,
            selected.signal ? { signal: selected.signal } : {},
          )
          if (!chunk) {
            // Only sparse stores can have an absent chunk. The fill value is
            // zero in the native type, including floats and 64-bit integers.
            yield {
              x: x0,
              y: y0,
              width,
              height,
              stride: width * bytes,
              data: new Uint8Array(width * height * bytes),
              format: { sampleType, channels: 1, planar: false },
            }
            continue
          }
          const { source, dataOffset, shape } = chunk
          let offset = dataOffset
          let stride = (shape[0] ?? 1) * (shape[1] ?? 1) * bytes
          for (let i = 2; i < shape.length; i++) {
            offset += ((origin[i] ?? 0) - (start[i] ?? 0)) * stride
            stride *= shape[i] ?? 1
          }
          const plane = createContiguousArrayDataset({
            source,
            dataOffset: offset,
            axes: [indexAxis(x, shape[0] ?? 1), indexAxis(y, shape[1] ?? 1)],
            components,
            limits: microscopyLimits,
            sourceSampleType: sampleType,
            sourceLittleEndian: little,
          })
          for await (const b of plane.readPlane({
            ...selected,
            resolutionLevel: 0,
            fixedIndices: [],
            x: x0 - leftEdge,
            y: y0 - topEdge,
            width,
            height,
          }))
            yield { ...b, x: b.x + leftEdge, y: b.y + topEdge }
        }
    },
  }
  return singleDatasetDocument({
    context,
    reader,
    metadata,
    dataset,
    datasetId: 'image-0',
    datasetName: reader.format,
    // Resolving the same JSON with another set of chunks must not reuse the
    // identity of a previous store. A fresh session scopes lazy chunk reads.
    resources: [
      context.primary,
      { id: `${context.primary.id}#chunks`, source: new MemorySource(new Uint8Array()) },
    ],
  })
}
