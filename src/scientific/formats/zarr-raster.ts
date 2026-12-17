import { combineAbortSignals, throwIfAborted } from '../../abort.ts'
import { limitExceeded } from '../../errors.ts'
import { type RasterBlock, rasterSampleBytes } from '../../raster.ts'
import type { ZarrArrayMetadata, ZarrStore, ZarrStoreLimits } from '../../zarr/core.ts'
import {
  type NormalizedScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  normalizeScientificSeriesReadRequest,
  type ScientificAxisIndex,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  type ScientificSeriesBlock,
  type ScientificSeriesReadRequest,
} from '../dataset.ts'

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

export const createZarrRasterDataset = (
  store: ZarrStore,
  image: ZarrArrayMetadata,
  descriptor: NormalizedScientificDatasetDescriptor,
  lifetime: AbortSignal,
  limits: Readonly<
    Pick<ZarrStoreLimits, 'maxDecodedChunkBytes'> & { maxRegionBytes: number; rowsPerBlock: number }
  >,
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
        throw limitExceeded('Zarr row exceeds the block byte limit')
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
      if (size < 1) throw limitExceeded('Zarr sample exceeds the block byte limit')
      yield* blocks(fixedIndices, names.indexOf(axisId), start, length, size, signal)
    },
  })
}
