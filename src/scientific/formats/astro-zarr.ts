import { type AbortOptions, combineAbortSignals, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type RasterBlock, rasterSampleBytes } from '../../raster.ts'
import {
  discoverZarrRoot,
  normalizeZarrObjectPath,
  type ZarrArrayMetadata,
  type ZarrStore,
  type ZarrStoreLimits,
} from '../../zarr/core.ts'
import {
  type NormalizedScientificDatasetDescriptor,
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
  normalizeScientificPlaneReadRequest,
  normalizeScientificSeriesReadRequest,
  type ScientificAxisIndex,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  type ScientificSeriesBlock,
  type ScientificSeriesReadRequest,
} from '../dataset.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { singleDatasetDocument } from '../readers/shared.ts'
import { arrayUnit, readSkyAxes } from './astro-zarr-coordinates.ts'

export interface AstroZarrLimits extends ZarrStoreLimits {
  /** Aggregate number of coordinate values materialized during open. */
  readonly maxCoordinateValues: number
  /** Aggregate number of coordinate storage chunks or outer shards at open. */
  readonly maxCoordinateChunks: number
  /** Maximum bytes in one output block. Transposed planes also need one block of scratch. */
  readonly maxRegionBytes: number
  readonly rowsPerBlock: number
}

const transpose = (
  input: Uint8Array,
  width: number,
  height: number,
  sampleBytes: number,
): Uint8Array => {
  const output = new Uint8Array(input.byteLength)
  let source = 0
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      const target = (y * width + x) * sampleBytes
      for (let byte = 0; byte < sampleBytes; byte++) {
        output[target + byte] = input[source++] ?? 0
      }
    }
  }
  return output
}

const skyDataset = (
  store: ZarrStore,
  image: ZarrArrayMetadata,
  descriptor: NormalizedScientificDatasetDescriptor,
  lifetime: AbortSignal,
  limits: Readonly<AstroZarrLimits>,
): ScientificDataset => {
  const names = descriptor.axes.map(({ id }) => id)
  const sampleBytes = rasterSampleBytes(image.dataType)
  const maxBytes = Math.min(limits.maxRegionBytes, limits.maxDecodedChunkBytes)
  const format = Object.freeze({ sampleType: image.dataType, channels: 1, planar: false })

  async function* blocks(
    fixedIndices: readonly ScientificAxisIndex[],
    axis: number,
    begin: number,
    count: number,
    blockSize: number,
    requestedSignal: AbortSignal | undefined,
    horizontal?: { readonly axis: number; readonly x: number; readonly width: number },
  ) {
    const signal = combineAbortSignals(lifetime, requestedSignal)
    throwIfAborted(signal)
    const start = names.map(() => 0)
    const shape = names.map(() => 1)
    for (const fixed of fixedIndices) start[names.indexOf(fixed.axisId)] = fixed.index
    if (horizontal !== undefined) {
      start[horizontal.axis] = horizontal.x
      shape[horizontal.axis] = horizontal.width
    }
    const session = store.createReadSession()
    try {
      for (let offset = 0; offset < count; offset += blockSize) {
        throwIfAborted(signal)
        const length = Math.min(blockSize, count - offset)
        start[axis] = begin + offset
        shape[axis] = length
        const bytes = await store.readRegion(image, start, shape, signal, session)
        throwIfAborted(signal)
        // All other axes have extent one, so only the relative order of these two matters.
        const data =
          horizontal !== undefined && horizontal.axis < axis && horizontal.width > 1 && length > 1
            ? transpose(bytes, horizontal.width, length, sampleBytes)
            : bytes
        yield Object.freeze({
          start: begin + offset,
          length,
          data,
          format,
          release() {
            data.fill(0)
          },
        })
      }
    } finally {
      session.release()
    }
  }

  return Object.freeze({
    descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
      const plane = normalizeScientificPlaneReadRequest(descriptor, request)
      const { x, width, displayAxes, fixedIndices, signal } = plane
      const stride = width * sampleBytes
      if (!Number.isSafeInteger(stride) || stride > maxBytes) {
        throw limitExceeded('Astronomy Zarr row exceeds the block byte limit')
      }
      const rows = Math.min(limits.rowsPerBlock, Math.floor(maxBytes / stride))
      const horizontal = { axis: names.indexOf(displayAxes[0]), x, width }
      const vertical = names.indexOf(displayAxes[1])
      for await (const block of blocks(
        fixedIndices,
        vertical,
        plane.y,
        plane.height,
        rows,
        signal,
        horizontal,
      )) {
        yield Object.freeze({
          x,
          y: block.start,
          width,
          height: block.length,
          stride,
          format,
          data: block.data,
          release: block.release,
        })
      }
    },
    async *readSeries(
      request: Readonly<ScientificSeriesReadRequest>,
    ): AsyncIterable<ScientificSeriesBlock> {
      const series = normalizeScientificSeriesReadRequest(descriptor, request)
      const { axisId, start, length, fixedIndices, signal } = series
      const size = Math.floor(maxBytes / sampleBytes)
      if (size < 1) throw limitExceeded('Astronomy Zarr sample exceeds the block byte limit')
      yield* blocks(fixedIndices, names.indexOf(axisId), start, length, size, signal)
    },
  })
}

export const openSkyStore = async (
  context: Readonly<ScientificOpenContext>,
  limits: Readonly<AstroZarrLimits>,
) => {
  const { primary, companions, signal } = context
  throwIfAborted(signal)
  if (companions === undefined)
    throw invalidInput('Astronomy Zarr requires a directory of companion objects')
  const name = normalizeZarrObjectPath(primary.name)
  const leaf = name.slice(name.lastIndexOf('/') + 1)
  if (leaf !== '.zgroup' && leaf !== 'zarr.json') {
    throw unsupportedOperation('Astronomy Zarr requires a group .zgroup or zarr.json')
  }
  const root = await discoverZarrRoot(
    {
      async resolve(relative, readSignal) {
        throwIfAborted(readSignal)
        if (relative === name) return primary
        const object = await companions.resolve(
          { kind: 'relative-name', name: relative },
          readSignal ? { signal: readSignal } : {},
        )
        throwIfAborted(readSignal)
        return object
      },
    },
    name,
    limits,
    signal,
  )
  const { store, format } = root
  try {
    if (root.nodeType !== 'group') throw unsupportedOperation('Astronomy Zarr requires a group')
    if ((format === 2) !== (leaf === '.zgroup')) {
      throw invalidInput('Astronomy Zarr group name is inconsistent with its format')
    }
    const group = root.metadata.attributes
    if (group.ome !== undefined || group.multiscales !== undefined || group.omero !== undefined) {
      throw unsupportedOperation('Astronomy Zarr does not interpret OME or multiscale groups')
    }
    return { store, format, group }
  } catch (error) {
    await store.close()
    throw error
  }
}

export const openAstroZarr = async (
  context: Readonly<ScientificOpenContext>,
  reader: ScientificReaderDescriptor,
  arrayPath: string,
  limits: Readonly<AstroZarrLimits>,
): Promise<ScientificDocument> => {
  const { signal } = context
  const { store, format, group } = await openSkyStore(context, limits)
  try {
    const image = await store.openArray(arrayPath, signal)
    const unit = arrayUnit(image)
    const variable =
      typeof image.attributes.long_name === 'string' ? image.attributes.long_name : arrayPath
    const { axes, metadataPaths, coordinateAttributes } = await readSkyAxes(
      store,
      image,
      limits,
      signal,
    )
    const metadata = normalizeScientificMetadataObject({
      zarrFormat: format,
      path: arrayPath,
      chunkShape: image.chunkShape,
      groupAttributes: group,
      attributes: image.attributes,
      coordinateAttributes,
    })
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes,
      components: [
        { id: 'value', kind: 'scalar', name: variable, ...(unit === undefined ? {} : { unit }) },
      ],
      sampleType: image.dataType,
      metadata,
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'any-axis-pair' },
        seriesReads: { kind: 'any-axis' },
      },
    })
    if (format === 2)
      metadataPaths.push('.zgroup', '.zattrs', `${arrayPath}/.zarray`, `${arrayPath}/.zattrs`)
    else metadataPaths.push('zarr.json', `${arrayPath}/zarr.json`)
    const lifetime = new AbortController()
    const document = await singleDatasetDocument({
      context,
      reader,
      datasetId: arrayPath,
      datasetName: variable,
      metadata,
      dataset: skyDataset(store, image, descriptor, lifetime.signal, limits),
      resources: await store.identityResources(metadataPaths, signal),
    })
    throwIfAborted(signal)
    return Object.freeze({
      ...document,
      async openDataset(id: string, options?: Readonly<AbortOptions>) {
        throwIfAborted(lifetime.signal)
        return document.openDataset(id, options)
      },
      close() {
        lifetime.abort(invalidInput('Astronomy Zarr document is closed'))
        return store.close()
      },
    })
  } catch (error) {
    await store.close()
    throw error
  }
}
