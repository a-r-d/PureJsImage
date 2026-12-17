import { throwIfAborted } from '../../abort.ts'
import { decodeBaselineJpeg } from '../../codecs/jpeg-baseline.ts'
import { openTiffDocument } from '../../codecs/tiff.ts'
import { readTiffTilePresence } from '../../codecs/tiff-read.ts'
import { isTiff } from '../../codecs/tiff-signature.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import type { RasterBlock } from '../../raster.ts'
import {
  type NormalizedScientificPlaneReadRequest,
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
} from '../dataset.ts'
import {
  hasPhilipsSignature,
  type PhilipsAssociatedImage,
  type PhilipsLevel,
  philipsRegionPixels,
  readPhilipsSlide,
} from '../formats/philips-tiff.ts'
import type {
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { indexAxis } from './microscopy-shared.ts'
import { arrayDocument, resourceHasHint } from './shared.ts'

export const philipsTiffReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/philips-tiff',
  version: '1.0.0',
  format: 'Philips TIFF',
  extensions: Object.freeze(['tif', 'tiff']),
  mediaTypes: Object.freeze(['image/tiff', 'image/x-tiff']),
  capabilities: Object.freeze({
    resources: 'single',
    datasets: 'pyramid-and-associated-images',
    axes: 'xy',
    rangeReads: true,
  }),
})

const rgb = [
  { id: 'red', kind: 'red' },
  { id: 'green', kind: 'green' },
  { id: 'blue', kind: 'blue' },
] as const
const rgbFormat = Object.freeze({ sampleType: 'uint8', channels: 3, planar: false })
const rgbaFormat = Object.freeze({ sampleType: 'uint8', channels: 4, planar: false })
const planeReads = { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] } as const

const opaque = (block: RasterBlock, x: number, y: number): RasterBlock => {
  if (block.format.sampleType !== 'uint8' || block.format.channels !== 3 || block.format.planar)
    throw invalidInput('Philips TIFF tile is not RGB8')
  const stride = block.width * 4
  const data = new Uint8Array(stride * block.height)
  for (let row = 0; row < block.height; row++) {
    let src = row * block.stride
    let dest = row * stride
    for (let i = 0; i < block.width; i++) {
      data[dest++] = block.data[src++] ?? 0
      data[dest++] = block.data[src++] ?? 0
      data[dest++] = block.data[src++] ?? 0
      data[dest++] = 255
    }
  }
  return {
    x: x + block.x,
    y: y + block.y,
    width: block.width,
    height: block.height,
    stride,
    format: rgbaFormat,
    data,
  }
}

async function* readRegion(
  level: PhilipsLevel,
  request: NormalizedScientificPlaneReadRequest,
): AsyncGenerator<RasterBlock> {
  throwIfAborted(request.signal)
  if (request.width * request.height > philipsRegionPixels)
    throw limitExceeded('Philips TIFF regions are limited to 16777216 pixels')
  const { tileWidth, tileHeight } = level
  const decoder = await level.directory.createRasterDecoder(request)
  const right = request.x + request.width
  const bottom = request.y + request.height
  const first = Math.floor(request.x / tileWidth)
  const last = Math.floor((right - 1) / tileWidth)
  // Split each intersecting tile row into occupied and empty spans. Only
  // occupied spans reach the decoder, preserving the distinction between
  // missing tiles and white pixels stored in lower-resolution tiles.
  const maxRun = Math.floor(philipsRegionPixels / (tileWidth * tileHeight))
  for (let row = Math.floor(request.y / tileHeight); row * tileHeight < bottom; row++) {
    const present = await readTiffTilePresence(decoder, row, first, last, request)
    const top = Math.max(request.y, row * tileHeight)
    const end = Math.min(bottom, (row + 1) * tileHeight)
    let index = 0
    while (index < present.length) {
      throwIfAborted(request.signal)
      const start = index++
      while (index < present.length && index - start < maxRun && present[index] === present[start])
        index++
      const x = Math.max(request.x, (first + start) * tileWidth)
      const width = Math.min(right, (first + index) * tileWidth) - x
      if (!present[start]) {
        const stride = width * 4
        for (let y = top; y < end; y += 32) {
          throwIfAborted(request.signal)
          const height = Math.min(32, end - y)
          yield {
            x,
            y,
            width,
            height,
            stride,
            format: rgbaFormat,
            data: new Uint8Array(stride * height),
          }
        }
        continue
      }
      for await (const block of decoder.decode({
        ...request,
        x,
        y: top,
        width,
        height: end - top,
      })) {
        try {
          yield opaque(block, x, top)
        } finally {
          block.release?.()
        }
      }
    }
  }
}

const linear = (step: number) => ({ type: 'linear', origin: 0, step }) as const

const pyramid = (
  resourceId: string,
  levels: readonly PhilipsLevel[],
  spacing: { x: number; y: number },
): ScientificDataset => {
  const base = levels[0]
  if (!base) throw invalidInput('Missing Philips pyramid')
  const axis = (id: 'x' | 'y', length: number) =>
    ({
      id,
      kind: 'space',
      length,
      unit: 'µm',
      coordinates: linear(spacing[id]),
      calibration: {
        kind: 'derived',
        resourceId,
        locator: `tiff:ifd:0/tag:270/WSI/DICOM_PIXEL_SPACING[${id === 'x' ? 1 : 0}]`,
        formula: 'WSI spacing in mm * 1000 * level spacing ratio',
      },
    }) as const
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [axis('x', base.width), axis('y', base.height)],
    sampleType: 'uint8',
    components: [...rgb, { id: 'alpha', kind: 'alpha' }],
    levels: levels.map(({ width, height, downsample }, level) => ({
      level,
      axisLengths: [
        { axisId: 'x', length: width },
        { axisId: 'y', length: height },
      ],
      axisCoordinates: [
        { axisId: 'x', coordinates: linear(spacing.x * downsample) },
        { axisId: 'y', coordinates: linear(spacing.y * downsample) },
      ],
    })),
    metadata: {
      philips: {
        kind: 'pyramid',
        missingTiles: 'transparent',
        levels: levels.map(({ directory, downsample, tileWidth, tileHeight }) => ({
          ifd: directory.index,
          downsample,
          tileWidth,
          tileHeight,
          paddedWidth: directory.width,
          paddedHeight: directory.height,
        })),
      },
    },
    capabilities: { regionReads: true, resolutionLevels: levels.length > 1, planeReads },
  })
  return Object.freeze({
    descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
      const selected = normalizeScientificPlaneReadRequest(descriptor, request)
      const level = levels[selected.resolutionLevel]
      if (!level) throw invalidInput('Missing Philips pyramid level')
      yield* readRegion(level, selected)
    },
  })
}

const associatedDataset = (id: string, source: PhilipsAssociatedImage): ScientificDataset => {
  const { width, height } = source.image
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [indexAxis('x', width, 'space'), indexAxis('y', height, 'space')],
    sampleType: 'uint8',
    components: rgb,
    metadata: {
      philips: {
        kind: id,
        storage: source.kind,
        ...(source.kind === 'directory' ? { ifd: source.image.index } : {}),
      },
    },
    capabilities: { regionReads: true, resolutionLevels: false, planeReads },
  })
  return Object.freeze({
    descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
      const selected = normalizeScientificPlaneReadRequest(descriptor, request)
      throwIfAborted(selected.signal)
      const blocks =
        source.kind === 'directory'
          ? (await source.image.createRasterDecoder(selected)).decode(selected)
          : decodeBaselineJpeg(source.image, selected)
      for await (const block of blocks) {
        if (selected.signal?.aborted) {
          block.release?.()
          throwIfAborted(selected.signal)
        }
        yield { ...block, x: selected.x + block.x, y: selected.y + block.y, format: rgbFormat }
      }
    },
  })
}

export const philipsTiffReader: ScientificReader = Object.freeze({
  descriptor: philipsTiffReaderDescriptor,
  matchesHeader: isTiff,
  async probe(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const hinted = resourceHasHint(
      context.primary,
      philipsTiffReaderDescriptor.extensions,
      philipsTiffReaderDescriptor.mediaTypes,
    )
    return hinted && (await hasPhilipsSignature(context))
      ? { confidence: 1, reason: 'Philips tiled TIFF with DPUfsImport XML' }
      : { confidence: 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const document = await openTiffDocument(context.primary.source, {
      maxInputBytes: 4_398_046_511_104,
      maxWidth: 1_000_000,
      maxHeight: 1_000_000,
      maxPixels: 1_000_000_000_000,
      maxFrames: 128,
      maxDecodedBytes: 268_435_456,
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    })
    const { levels, spacing, associated, software } = await readPhilipsSlide(document, context)
    const datasets = [
      { id: 'pyramid', name: 'Whole slide', dataset: pyramid(context.primary.id, levels, spacing) },
    ]
    for (const id of ['macro', 'label']) {
      const source = associated.get(id)
      if (source)
        datasets.push({
          id,
          name: id === 'macro' ? 'Macro' : 'Label',
          dataset: associatedDataset(id, source),
        })
    }
    return arrayDocument(context, philipsTiffReaderDescriptor, datasets, { philips: { software } })
  },
})
