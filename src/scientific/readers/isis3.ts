import { invalidInput, limitExceeded } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../dataset.ts'
import { openIsis3Core } from '../formats/isis3.ts'
import { scaleImage } from '../formats/planetary-image.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { readRasterSample } from '../samples.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits } from './microscopy-shared.ts'
import { arrayDocument, resourceHasHint } from './shared.ts'

export const isis3ReaderDescriptor = Object.freeze({
  id: 'purejsimage/isis3',
  version: '1.0.0',
  format: 'USGS ISIS3',
  extensions: Object.freeze(['cub', 'lbl']),
  mediaTypes: Object.freeze(['application/x-isis3']),
  capabilities: Object.freeze({
    resources: 'companion-pair',
    datasets: 'multiple',
    axes: 'ranked',
  }),
})

export interface Isis3ReaderOptions {
  /** The image dataset defaults to stored samples. Physical values mask special pixels before scaling. */
  readonly values?: 'raw' | 'physical'
}

const boundedTiles = (dataset: ScientificDataset, tileWidth: number | null): ScientificDataset => {
  if (!tileWidth) return dataset
  return {
    descriptor: dataset.descriptor,
    readPlane(request) {
      const selected = normalizeScientificPlaneReadRequest(dataset.descriptor, request)
      const tiles =
        Math.floor((selected.x + selected.width - 1) / tileWidth) -
        Math.floor(selected.x / tileWidth) +
        1
      if (tiles * selected.height > microscopyLimits.maxReadOperations)
        throw limitExceeded('Too many ISIS3 tile ranges')
      return dataset.readPlane(selected)
    },
  }
}

const classifications = (
  raw: ScientificDataset,
  classes: ReadonlyMap<number, number>,
  metadata: Awaited<ReturnType<typeof openIsis3Core>>['metadata'],
): ScientificDataset => {
  const { axes, capabilities } = raw.descriptor
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    capabilities,
    sampleType: 'uint8',
    components: [{ id: 'class', kind: 'scalar' }],
    metadata: { isis3: { ...metadata, values: 'special' } },
  })
  return {
    descriptor,
    async *readPlane(request) {
      for await (const block of raw.readPlane(request)) {
        const type = block.format.sampleType
        const bytes = rasterSampleBytes(type)
        const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        const data = new Uint8Array(block.width * block.height)
        for (let i = 0; i < data.length; i++) {
          const value = readRasterSample(block.data, view, i * bytes, type)
          data[i] = classes.get(value) ?? 0
        }
        block.release?.()
        yield {
          x: block.x,
          y: block.y,
          width: block.width,
          height: block.height,
          stride: block.width,
          data,
          format: { sampleType: 'uint8', channels: 1, planar: false },
        }
      }
    },
  }
}

export const createIsis3Reader = (options: Readonly<Isis3ReaderOptions> = {}): ScientificReader => {
  const values = options.values ?? 'raw'
  if (values !== 'raw' && values !== 'physical')
    throw invalidInput('ISIS3 values must be raw or physical')
  const physical = values === 'physical'
  const descriptor = physical
    ? Object.freeze({
        ...isis3ReaderDescriptor,
        version: '1.0.0+physical',
        capabilities: Object.freeze({ ...isis3ReaderDescriptor.capabilities, values }),
      })
    : isis3ReaderDescriptor
  return Object.freeze({
    descriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      const { primary } = context
      if (!resourceHasHint(primary, descriptor.extensions, descriptor.mediaTypes))
        return { confidence: 0 }
      const prefix = new TextDecoder().decode(
        await primary.source.read(0, Math.min(4096, primary.source.size), context),
      )
      return { confidence: /^\s*object\s*=\s*["']?IsisCube\b/imu.test(prefix) ? 0.98 : 0 }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      const { metadata, axes, sampleType, data, resource } = await openIsis3Core(context)
      const { specialPixels, multiplier, base, tileWidth } = metadata
      const nullPixel = specialPixels[0]
      if (!nullPixel) throw invalidInput('Missing ISIS3 special pixel classes')
      const classes = new Map(specialPixels.map((entry) => [entry.stored, entry.code]))
      const makeImage = (scaled: boolean) =>
        boundedTiles(
          createContiguousArrayDataset({
            ...data,
            axes,
            sourceSampleType: sampleType,
            sourceLittleEndian: metadata.byteOrder === 'LSB',
            components: [{ id: 'value', kind: 'scalar' }],
            limits: microscopyLimits,
            metadata: { isis3: { ...metadata, values: scaled ? 'physical' : 'raw' } },
            noDataValue: scaled ? Number.NaN : nullPixel.stored,
            ...(scaled ? { transform: { scale: 1, offset: 0 } } : {}),
          }),
          tileWidth,
        )
      const raw = makeImage(false)
      const image = physical
        ? scaleImage(makeImage(true), multiplier, base, new Set(classes.keys()))
        : raw
      const resources =
        resource === context.primary ? [context.primary] : [context.primary, resource]
      return arrayDocument(
        context,
        descriptor,
        [
          { id: 'image', name: 'Image', resources, dataset: image },
          {
            id: 'special',
            name: 'Special pixel classes',
            resources,
            dataset: classifications(raw, classes, metadata),
          },
        ],
        { isis3: { ...metadata, values } },
      )
    },
  })
}
export const isis3Reader = createIsis3Reader()
