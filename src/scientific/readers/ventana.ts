import { throwIfAborted } from '../../abort.ts'
import { openTiffDocument } from '../../codecs/tiff.ts'
import { isTiff } from '../../codecs/tiff-signature.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
} from '../dataset.ts'
import { hasVentanaSignature, readVentana } from '../formats/ventana.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { arrayDocument, resourceHasHint } from './shared.ts'

export const ventanaReaderDescriptor = Object.freeze({
  id: 'purejsimage/ventana',
  version: '1.0.0',
  format: 'Ventana BIF',
  extensions: Object.freeze(['bif']),
  mediaTypes: Object.freeze(['image/x-ventana-bif']),
  capabilities: Object.freeze({
    resources: 'single',
    datasets: 'pyramid-and-associated-images',
    axes: 'xy',
    rangeReads: true,
  }),
})

type Level = Awaited<ReturnType<typeof readVentana>>['levels'][number]
const linear = (step: number) => ({ type: 'linear', origin: 0, step }) as const

const image = (
  resourceId: string,
  levels: readonly Level[],
  spacing?: number,
): ScientificDataset => {
  const first = levels[0]
  if (!first) throw invalidInput('Missing Ventana level')
  const axis = (id: 'x' | 'y', length: number): ScientificAxisDescriptor => ({
    id,
    kind: 'space',
    length,
    ...(spacing === undefined
      ? { coordinates: { type: 'index' } }
      : {
          unit: 'µm',
          coordinates: linear(spacing),
          calibration: {
            kind: 'embedded',
            resourceId,
            locator: 'tiff:ifd:0/tag:700/iScan@ScanRes',
          },
        }),
  })
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [axis('x', first.width), axis('y', first.height)],
    sampleType: 'uint8',
    components:
      first.directory.samplesPerPixel === 1
        ? [{ id: 'value', kind: 'scalar' }]
        : [
            { id: 'red', kind: 'red' },
            { id: 'green', kind: 'green' },
            { id: 'blue', kind: 'blue' },
          ],
    levels: levels.map(({ width, height, scale }, level) => ({
      level,
      axisLengths: [
        { axisId: 'x', length: width },
        { axisId: 'y', length: height },
      ],
      ...(spacing === undefined
        ? {}
        : {
            axisCoordinates: [
              { axisId: 'x', coordinates: linear(spacing * scale) },
              { axisId: 'y', coordinates: linear(spacing * scale) },
            ],
          }),
    })),
    metadata: { ifds: levels.map(({ directory }) => directory.index) },
    capabilities: {
      regionReads: true,
      resolutionLevels: levels.length > 1,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  return {
    descriptor,
    async *readPlane(request) {
      const selected = normalizeScientificPlaneReadRequest(descriptor, request)
      throwIfAborted(selected.signal)
      if (selected.width * selected.height > 16777216)
        throw limitExceeded('Ventana regions are limited to 16,777,216 pixels')
      const level = levels[selected.resolutionLevel]
      if (!level) throw invalidInput('Missing Ventana pyramid level')
      const decoder = await level.directory.createRasterDecoder(selected)
      if (
        decoder.format.sampleType !== 'uint8' ||
        decoder.format.channels !== descriptor.components.length ||
        decoder.format.planar
      )
        throw invalidInput('Ventana raster disagrees with metadata')
      for (const span of level.spans) {
        const x = Math.max(selected.x, span.start)
        const end = Math.min(selected.x + selected.width, span.end)
        if (end <= x) continue
        for await (const block of decoder.decode({
          ...selected,
          x: x + span.offset,
          width: end - x,
        }))
          yield { ...block, x: x + block.x, y: selected.y + block.y }
      }
    },
  }
}

const bigTiff = (header: Uint8Array) => isTiff(header) && (header[2] === 43 || header[3] === 43)

export const ventanaReader: ScientificReader = Object.freeze({
  descriptor: ventanaReaderDescriptor,
  matchesHeader: bigTiff,
  async probe(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const { extensions, mediaTypes } = ventanaReaderDescriptor
    const hinted = resourceHasHint(context.primary, extensions, mediaTypes)
    return { confidence: hinted && (await hasVentanaSignature(context)) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const doc = await openTiffDocument(context.primary.source, {
      maxInputBytes: 4_398_046_511_104,
      maxWidth: 1_000_000,
      maxHeight: 1_000_000,
      maxPixels: 1_000_000_000_000,
      maxFrames: 32,
      maxDecodedBytes: 268_435_456,
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    })
    const { levels, associated, metadata } = await readVentana(doc, context)
    const id = context.primary.id
    const datasets = [
      { id: 'pyramid', name: 'Ventana slide', dataset: image(id, levels, metadata.spacing) },
    ]
    for (const item of associated) {
      const { directory } = item
      const { width, height } = directory
      datasets.push({
        id: item.id,
        name: item.name,
        dataset: image(id, [
          {
            directory,
            width,
            height,
            scale: 1,
            spans: [{ start: 0, end: width, offset: 0 }],
          },
        ]),
      })
    }
    return arrayDocument(context, ventanaReaderDescriptor, datasets, { ventana: metadata })
  },
})
