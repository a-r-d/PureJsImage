import { throwIfAborted } from '../../abort.ts'
import { jpegRasterInput } from '../../codecs/jpeg-input.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { ImageLimitOptions } from '../../limits.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificPlaneReadRequest,
} from '../dataset.ts'
import { createImageCodecScientificReader } from '../image-codec-reader.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { jpegReaderDescriptor } from './jpeg.ts'
import { checkExtent, indexAxis, uint64, viewOf } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const ndpiReaderDescriptor = Object.freeze({
  id: 'purejsimage/ndpi',
  version: '1.0.0',
  format: 'Hamamatsu NDPI',
  extensions: Object.freeze(['ndpi']),
  mediaTypes: Object.freeze(['image/x-ndpi']),
  capabilities: Object.freeze({
    resources: 'single',
    datasets: 'pyramid-and-associated-images',
    axes: 'xy',
  }),
})

const isClassic = (bytes: Uint8Array) =>
  bytes.length === 12 && viewOf(bytes).getUint32(0, true) === 0x002a4949
const readDirectory = async (context: ScientificOpenContext, offset: number) => {
  const source = context.primary.source
  checkExtent(offset, 2, source.size)
  const count = viewOf(await readExactly(source, offset, 2, context)).getUint16(0, true)
  if (count > 512) throw limitExceeded('NDPI directory exceeds 512 tags')
  const view = viewOf(await readExactly(source, offset + 2, count * 12 + 8, context))
  const tags = new Map<number, number>()
  for (let i = 0; i < count; i++) {
    const entry = i * 12
    const tag = view.getUint16(entry, true)
    if (![256, 257, 259, 262, 273, 279, 65420, 65421, 65424].includes(tag)) continue
    if (tags.has(tag)) throw invalidInput('Repeated NDPI tag')
    if (view.getUint32(entry + 4, true) !== 1)
      throw unsupportedOperation('NDPI requires one strip per image')
    const type = view.getUint16(entry + 2, true)
    const pos = entry + 8
    if (type !== 3 && type !== 4 && type !== 9 && type !== 11)
      throw unsupportedOperation('Unsupported NDPI tag type')
    const value =
      type === 3
        ? view.getUint16(pos, true)
        : type === 4
          ? view.getUint32(pos, true)
          : type === 9
            ? view.getInt32(pos, true)
            : view.getFloat32(pos, true)
    if (!Number.isFinite(value)) throw invalidInput('Invalid NDPI tag value')
    tags.set(tag, value)
  }
  return { tags, next: uint64(view, count * 12) }
}

interface Layer {
  readonly width: number
  readonly height: number
  readonly offset: number
  readonly size: number
  readonly lens: number
}

export const createNdpiReader = (limits: ImageLimitOptions = {}): ScientificReader => {
  const jpeg = createImageCodecScientificReader({
    codec: jpegRasterInput,
    descriptor: jpegReaderDescriptor,
    limits,
  })
  return Object.freeze({
    descriptor: ndpiReaderDescriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      const header = await context.primary.source.read(0, 12, context)
      if (!isClassic(header) || !context.primary.name?.toLowerCase().endsWith('.ndpi'))
        return { confidence: 0 }
      const position = Number(viewOf(header).getBigUint64(4, true))
      if (position < 12 || position >= context.primary.source.size) return { confidence: 0 }
      const { tags } = await readDirectory(context, position)
      if (tags.get(65420) !== 1 || !tags.has(65421)) return { confidence: 0 }
      return { confidence: 1, reason: 'NDPI marker and source lens tags' }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      const source = context.primary.source
      if (source.size > 0xffffffff)
        throw unsupportedOperation('NDPI extended strip offsets are unsupported')
      const header = await readExactly(source, 0, 12, context)
      if (!isClassic(header))
        throw unsupportedOperation('NDPI requires a little-endian classic header')
      let position = uint64(viewOf(header), 4)
      const seen = new Set<number>()
      const groups = new Map<string, Layer[]>()
      while (position !== 0) {
        throwIfAborted(context.signal)
        if (seen.has(position)) throw invalidInput('Cyclic NDPI directory chain')
        if (seen.size >= 256) throw limitExceeded('Too many NDPI directories')
        seen.add(position)
        const { tags, next } = await readDirectory(context, position)
        position = next
        const lens = tags.get(65421)
        if (tags.get(65420) !== 1 || lens === undefined)
          throw invalidInput('Missing NDPI private tags')
        if (lens === -2) continue
        if (tags.get(259) !== 7 || ![2, 6].includes(tags.get(262) ?? 0))
          throw unsupportedOperation('NDPI requires RGB or YCbCr JPEG strips')
        const width = tags.get(256) ?? 0,
          height = tags.get(257) ?? 0,
          offset = tags.get(273) ?? 0,
          size = tags.get(279) ?? 0
        if (
          !Number.isInteger(width) ||
          !Number.isInteger(height) ||
          width < 1 ||
          height < 1 ||
          size < 4 ||
          offset < 12
        )
          throw invalidInput('Invalid NDPI image')
        if (width > 65535 || height > 65535)
          throw unsupportedOperation('NDPI oversized JPEG dimensions are unsupported')
        checkExtent(offset, size, source.size)
        const z = tags.get(65424) ?? 0
        const id = lens === -1 ? 'macro' : z === 0 ? 'image' : `focus-${z}`
        const layers = groups.get(id) ?? []
        layers.push({ width, height, offset, size, lens })
        groups.set(id, layers)
      }
      if (!groups.size) throw invalidInput('No NDPI images')
      const arrays = []
      for (const [id, layers] of groups) {
        layers.sort((a, b) => b.width - a.width)
        const base = layers[0]
        if (!base) throw invalidInput('Missing NDPI base image')
        const descriptor = normalizeScientificDatasetDescriptor({
          schemaVersion: 1,
          axes: [indexAxis('x', base.width, 'space'), indexAxis('y', base.height, 'space')],
          sampleType: 'uint8',
          components: [
            { id: 'red', kind: 'red' },
            { id: 'green', kind: 'green' },
            { id: 'blue', kind: 'blue' },
          ],
          levels: layers.map(({ width, height }, level) => ({
            level,
            axisLengths: [
              { axisId: 'x', length: width },
              { axisId: 'y', length: height },
            ],
          })),
          metadata: { ndpi: { sourceLens: layers.map((layer) => layer.lens) } },
          capabilities: {
            regionReads: true,
            resolutionLevels: layers.length > 1,
            planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
          },
        })
        const dataset = {
          descriptor,
          async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
            const selected = normalizeScientificPlaneReadRequest(descriptor, request)
            const layer = layers[selected.resolutionLevel]
            if (!layer) throw invalidInput('Missing NDPI resolution')
            const strip: ImageSource = {
              size: layer.size,
              read(offset, length, options) {
                return source.read(
                  layer.offset + offset,
                  Math.max(0, Math.min(length, layer.size - offset)),
                  options,
                )
              },
            }
            const doc = await jpeg.open({
              primary: { id, source: strip },
              ...(selected.signal ? { signal: selected.signal } : {}),
            })
            const image = await doc.openDataset('image')
            if (
              image.descriptor.axes[0]?.length !== layer.width ||
              image.descriptor.axes[1]?.length !== layer.height ||
              image.descriptor.components.length !== 3
            )
              throw invalidInput('NDPI JPEG does not match directory')
            yield* image.readPlane({ ...selected, resolutionLevel: 0 })
          },
        }
        arrays.push({ id, name: id, dataset })
      }
      return arrayDocument(context, ndpiReaderDescriptor, arrays)
    },
  })
}
export const ndpiReader = createNdpiReader()
