import { throwIfAborted } from '../../abort.ts'
import { openTiffDocument } from '../../codecs/tiff.ts'
import { isTiff } from '../../codecs/tiff-signature.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import type { TiffDirectory } from '../../tiff/types.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
} from '../dataset.ts'
import { hasScnSignature, readScnCollection, type ScnImage } from '../formats/scn.ts'
import type {
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { arrayDocument, resourceHasHint } from './shared.ts'

export const scnReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/scn',
  version: '1.0.0',
  format: 'Leica SCN',
  extensions: Object.freeze(['scn']),
  mediaTypes: Object.freeze(['image/x-scn']),
  capabilities: Object.freeze({
    resources: 'single',
    datasets: 'region-pyramids-and-macros',
    axes: 'xy-channel-z',
    rangeReads: true,
  }),
})

const coordinates = (offset: number, size: number, length: number) =>
  ({ type: 'linear', origin: offset / 1000, step: size / (length * 1000) }) as const

const imageDataset = (
  resourceId: string,
  image: ScnImage,
  directories: readonly TiffDirectory[],
): ScientificDataset => {
  const { view, levels, channels, depth } = image
  const base = levels[0]
  if (!base) throw invalidInput('Missing Leica SCN base level')
  const locator = `tiff:ifd:0/tag:270/scn/collection/image/${image.index}/view`
  const spatialAxis = (
    id: 'x' | 'y',
    length: number,
    offset: number,
    size: number,
  ): ScientificAxisDescriptor => ({
    id,
    length,
    kind: 'space',
    unit: 'µm',
    coordinates: coordinates(offset, size, length),
    calibration: {
      kind: 'derived',
      resourceId,
      locator: locator + (id === 'x' ? '@offsetX,sizeX' : '@offsetY,sizeY'),
      formula: 'origin = offset / 1000, step = size / (1000 * level pixels)',
    },
  })
  const fixed: ScientificAxisDescriptor[] = []
  if (image.entries)
    fixed.push({
      id: 'channel',
      kind: 'channel',
      length: channels,
      entries: image.entries,
      coordinates: { type: 'index' },
    })
  if (depth > 1) {
    const z = { id: 'z', kind: 'space', length: depth } as const
    fixed.push(
      view.spacingZ > 0
        ? {
            ...z,
            unit: 'µm',
            coordinates: { type: 'linear', origin: 0, step: view.spacingZ / 1000 },
            calibration: {
              kind: 'derived',
              resourceId,
              locator: `${locator}@spacingZ`,
              formula: 'step = spacingZ / 1000 relative to the first plane',
            },
          }
        : { ...z, coordinates: { type: 'index' } },
    )
  }
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      spatialAxis('x', base.width, view.offsetX, view.sizeX),
      spatialAxis('y', base.height, view.offsetY, view.sizeY),
      ...fixed,
    ],
    sampleType: image.bits === 16 ? 'uint16' : 'uint8',
    components: image.rgb
      ? [
          { id: 'red', kind: 'red' },
          { id: 'green', kind: 'green' },
          { id: 'blue', kind: 'blue' },
        ]
      : [{ id: 'intensity', kind: 'intensity' }],
    levels: levels.map(({ width, height }, level) => ({
      level,
      axisLengths: [
        { axisId: 'x', length: width },
        { axisId: 'y', length: height },
        ...fixed.map(({ id, length }) => ({ axisId: id, length })),
      ],
      axisCoordinates: [
        { axisId: 'x', coordinates: coordinates(view.offsetX, view.sizeX, width) },
        { axisId: 'y', coordinates: coordinates(view.offsetY, view.sizeY, height) },
      ],
    })),
    metadata: {
      scn: {
        kind: image.macro ? 'macro' : 'region',
        imageIndex: image.index,
        view,
        levels,
        ...(image.illumination ? { illumination: image.illumination } : {}),
        ...(image.objective ? { objective: image.objective } : {}),
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: levels.length > 1,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  return Object.freeze({
    descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
      const selected = normalizeScientificPlaneReadRequest(descriptor, request)
      throwIfAborted(selected.signal)
      if (selected.width * selected.height > 16_777_216)
        throw limitExceeded('Leica SCN regions are limited to 16777216 pixels')
      const channel = selected.fixedIndices.find(({ axisId }) => axisId === 'channel')?.index ?? 0
      const z = selected.fixedIndices.find(({ axisId }) => axisId === 'z')?.index ?? 0
      const level = levels[selected.resolutionLevel]
      const ifd = level?.ifds[z * channels + channel]
      const directory = ifd === undefined ? undefined : directories[ifd]
      if (!level || !directory) throw invalidInput('Missing Leica SCN plane')
      const decoder = await directory.createRasterDecoder(selected)
      if (
        decoder.width !== level.width ||
        decoder.height !== level.height ||
        decoder.format.sampleType !== descriptor.sampleType ||
        decoder.format.planar ||
        decoder.format.channels !== descriptor.components.length
      )
        throw invalidInput('Leica SCN raster disagrees with its TIFF directory')
      for await (const block of decoder.decode(selected))
        yield Object.freeze({ ...block, x: selected.x + block.x, y: selected.y + block.y })
    },
  })
}

export const scnReader: ScientificReader = Object.freeze({
  descriptor: scnReaderDescriptor,
  matchesHeader: isTiff,
  async probe(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const hinted = resourceHasHint(
      context.primary,
      scnReaderDescriptor.extensions,
      scnReaderDescriptor.mediaTypes,
    )
    return hinted && (await hasScnSignature(context))
      ? { confidence: 1, reason: 'Tiled TIFF with Leica SCN XML' }
      : { confidence: 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const document = await openTiffDocument(context.primary.source, {
      maxInputBytes: 4_398_046_511_104,
      maxWidth: 1_000_000,
      maxHeight: 1_000_000,
      maxPixels: 1_000_000_000_000,
      maxFrames: 4096,
      maxDecodedBytes: 268_435_456,
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    })
    const { images, metadata } = await readScnCollection(document, context)
    return arrayDocument(
      context,
      scnReaderDescriptor,
      images.map((image) => ({
        id: image.id,
        name: image.name,
        dataset: imageDataset(context.primary.id, image, document.topLevelDirectories),
      })),
      { scn: metadata },
    )
  },
})
