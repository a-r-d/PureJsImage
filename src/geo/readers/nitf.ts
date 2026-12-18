import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { normalizeScientificMetadataObject } from '../../scientific/dataset.ts'
import { arrayDocument, type ScientificOpenContext } from '../../scientific/reader.ts'
import { createContiguousArrayDataset } from '../../scientific/readers/interchange-shared.ts'
import { readExactly } from '../../source.ts'
import type { GeoRasterReader } from './index.ts'
import { nitfImages, nitfSignature } from './nitf-header.ts'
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
        const frame = decodeJpeg2000NativeGrayFrame(data, {
          maxWidth: w,
          maxHeight: h,
          maxPixels: w * h,
        })
        if (frame.width !== w || frame.height !== h || frame.precision !== 8 || frame.signed)
          throw invalidInput('NITF JPEG 2000 header mismatch')
        return frame.samplesLittleEndian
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

function pixelArray(context: ScientificOpenContext, segment: Segment) {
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
    return {
      confidence:
        ascii(await readExactly(source, 0, Math.min(source.size, 9), context)) === nitfSignature
          ? 0.99
          : 0,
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
