import { throwIfAborted } from '../../abort.ts'
import { decodeCcitt2dhBlock } from '../../compression/ccitt.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../../scientific/dataset.ts'
import { arrayDocument, type ScientificOpenContext } from '../../scientific/reader.ts'
import { createContiguousArrayDataset } from '../../scientific/readers/interchange-shared.ts'
import { readExactly } from '../../source.ts'
import type { GeoRasterReader } from './index.ts'
import { nitfImages, nitfLegacySignature, nitfSignature } from './nitf-header.ts'
import { ascii } from './terrain-grid.ts'
import { type TiledRaster, tileDataset, tiledRasterDocument } from './tiled-raster.ts'

const descriptor = Object.freeze({
  id: 'purejsimage/geo/nitf',
  version: '1.0.0',
  format: 'National Imagery Transmission Format',
  extensions: Object.freeze(['ntf', 'nitf']),
  mediaTypes: Object.freeze(['image/nitf']),
  capabilities: Object.freeze({ regionReads: true }),
})
type Segment = Awaited<ReturnType<typeof nitfImages>>[number]

function tiles(context: ScientificOpenContext, segment: Segment): TiledRaster {
  const { width, height, tw, th, compression, start, size, rgb, mode, transform } = segment
  const pixels = tw * th
  const bytes = pixels * (rgb ? 3 : 1)
  return {
    width,
    height,
    tileWidth: tw,
    tileHeight: th,
    bands: rgb ? ['red', 'green', 'blue'] : ['gray'],
    little: false,
    type: 'uint8',
    transform,
    noData: undefined,
    compression,
    metadata: normalizeScientificMetadataObject({ compression, mode }),
    async readTile(index, w, h, options) {
      const raw = compression === 'NC'
      const data = await readExactly(
        context.primary.source,
        start + index * bytes,
        raw ? bytes : size,
        options,
      )
      throwIfAborted(options.signal)
      if (compression === 'C3') {
        const { nitfGrayJpeg } = await import('./raster-jpeg.ts')
        return nitfGrayJpeg(data, w, h)
      }
      if (compression === 'C8') {
        const { decodeJpeg2000NativeGrayFrame } = await import('../../codecs/jpeg2000-native.ts')
        return decodeJpeg2000NativeGrayFrame(data, {
          maxWidth: w,
          maxHeight: h,
          maxPixels: w * h,
          requireLayout: {
            width: w,
            height: h,
            precision: 8,
            signed: false,
            message: 'NITF JPEG 2000 header mismatch',
          },
        }).samplesLittleEndian
      }
      const channels = rgb ? 3 : 1
      if ((!rgb || mode === 'P') && w === tw && h === th) return data
      const output = new Uint8Array(w * h * channels)
      if (rgb && mode === 'B') {
        let p = 0
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const i = y * tw + x
            output[p++] = data[i] ?? 0
            output[p++] = data[i + pixels] ?? 0
            output[p++] = data[i + 2 * pixels] ?? 0
          }
        }
      } else {
        for (let y = 0; y < h; y++)
          output.set(data.subarray(y * tw * channels, (y * tw + w) * channels), y * w * channels)
      }
      return output
    },
  }
}

function bilevelArray(context: ScientificOpenContext, segment: Segment): ScientificDataset {
  const { width, height, start, size } = segment
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      { id: 'x', kind: 'space', length: width, coordinates: { type: 'index' } },
      { id: 'y', kind: 'space', length: height, coordinates: { type: 'index' } },
    ],
    sampleType: 'uint8',
    components: [{ id: 'gray', kind: 'scalar' }],
    metadata: { compression: 'C1', mode: 'B', coding: '2DH', bitsPerSample: 1 },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const stride = Math.ceil(width / 8)
  const format = Object.freeze({ sampleType: 'uint8', channels: 1, planar: false })
  return {
    descriptor,
    async *readPlane(request) {
      const {
        x,
        y,
        width: w,
        height: h,
        signal,
      } = normalizeScientificPlaneReadRequest(descriptor, request)
      throwIfAborted(signal)
      const encoded = await readExactly(context.primary.source, start, size, request)
      throwIfAborted(signal)
      const packed = decodeCcitt2dhBlock(encoded, width, height)
      // Validate the complete dependent stream first. Expand only the requested
      // bits and preserve native codes 0 and 1, including non-byte-aligned edges.
      for (let top = y; top < y + h; top += 32) {
        throwIfAborted(signal)
        const rows = Math.min(32, y + h - top)
        const data = new Uint8Array(w * rows)
        let p = 0
        for (let row = 0; row < rows; row++) {
          const offset = (top + row) * stride
          for (let col = x; col < x + w; col++)
            data[p++] = ((packed[offset + (col >>> 3)] ?? 0) >>> (7 - (col & 7))) & 1
        }
        yield { x, y: top, width: w, height: rows, stride: w, format, data }
      }
    },
  }
}

function pixelArray(context: ScientificOpenContext, segment: Segment) {
  if (segment.compression === 'C1') return bilevelArray(context, segment)
  if (!segment.iq) return tileDataset(tiles(context, segment))
  return createContiguousArrayDataset({
    source: context.primary.source,
    dataOffset: segment.start,
    sourceSampleType: 'float32',
    sourceLittleEndian: false,
    axes: [
      { id: 'x', kind: 'space', length: segment.width, coordinates: { type: 'index' } },
      { id: 'y', kind: 'space', length: segment.height, coordinates: { type: 'index' } },
    ],
    components: [
      { id: 'I', kind: 'scalar' },
      { id: 'Q', kind: 'scalar' },
    ],
    limits: { maxRegionBytes: 8388608, maxReadOperations: 1048576, rowsPerBlock: 32 },
  })
}

const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    const { source } = context.primary
    const signature = ascii(await readExactly(source, 0, Math.min(source.size, 9), context))
    return {
      confidence: signature === nitfSignature || signature === nitfLegacySignature ? 0.99 : 0,
    }
  },
  async open(context) {
    const images = await nitfImages(context)
    const first = images[0]
    if (!first) throw invalidInput('Missing NITF image')
    if (images.length === 1 && first.transform)
      return tiledRasterDocument(context, descriptor, 'nitf', tiles(context, first))
    if (images.some((image) => image.transform))
      throw unsupportedOperation('Multiple registered NITF segments are unsupported')
    const metadata = normalizeScientificMetadataObject({
      segments: images.map((i) => ({ compression: i.compression, mode: i.mode, iq: i.iq })),
    })
    const arrays = images.map((segment, i) => {
      const id = `image-${i + 1}`
      return { id, name: id, dataset: pixelArray(context, segment) }
    })
    return Object.freeze({
      reader: Object.freeze({ id: descriptor.id, version: descriptor.version }),
      format: descriptor.format,
      metadata,
      datasets: Object.freeze([]),
      pixelSpace: await arrayDocument(context, descriptor, arrays, metadata),
      async openDataset() {
        throw invalidInput('NITF images have no usable map transform. Read pixelSpace instead.')
      },
    })
  },
}
export const nitfReader = Object.freeze(reader)
