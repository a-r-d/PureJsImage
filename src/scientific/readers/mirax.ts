import { throwIfAborted } from '../../abort.ts'
import { decodeBaselineJpeg, parseBaselineJpeg } from '../../codecs/jpeg-baseline.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { PixelBlock } from '../../pixel.ts'
import { readExactly } from '../../source.ts'
import {
  type NormalizedScientificPlaneReadRequest,
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificPlaneReadRequest,
} from '../dataset.ts'
import { type MiraxPart, readMirax } from '../formats/mirax.ts'
import type {
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { singleDatasetDocument } from './shared.ts'

export const miraxReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/mirax',
  version: '1.0.0',
  format: 'MIRAX MRXS',
  extensions: Object.freeze(['mrxs']),
  mediaTypes: Object.freeze(['application/x-mirax']),
  capabilities: Object.freeze({
    resources: 'companion-set',
    datasets: 'single',
    axes: 'xy',
    rangeReads: true,
  }),
})

type Slide = Awaited<ReturnType<typeof readMirax>>
type Selection = NormalizedScientificPlaneReadRequest
const format = Object.freeze({ sampleType: 'uint8', channels: 4, planar: false })

const composite = (
  data: Uint8Array,
  owners: Uint32Array,
  request: Selection,
  slide: Slide,
  part: MiraxPart,
  block: PixelBlock,
  tileX: number,
  tileY: number,
) => {
  const dx = part.x - part.sx - request.x
  const dy = part.y - part.sy - request.y
  const left = Math.max(tileX, part.sx, -dx)
  const top = Math.max(tileY, part.sy, -dy)
  const right = Math.min(tileX + block.width, part.sx + slide.partWidth, request.width - dx)
  const bottom = Math.min(tileY + block.height, part.sy + slide.partHeight, request.height - dy)
  if (right <= left || bottom <= top) return
  // Tile records need not be in display order.
  for (let row = top; row < bottom; row++) {
    let src = (row - tileY) * block.stride + (left - tileX) * 3
    let dest = (row + dy) * request.width + left + dx
    for (let col = left; col < right; col++, dest++, src += 3) {
      if ((owners[dest] ?? 0) > part.order) continue
      owners[dest] = part.order
      data[dest * 4] = block.data[src] ?? 0
      data[dest * 4 + 1] = block.data[src + 1] ?? 0
      data[dest * 4 + 2] = block.data[src + 2] ?? 0
      data[dest * 4 + 3] = 255
    }
  }
}

const region = async (slide: Slide, request: Selection) => {
  const { x, y, width, height, signal } = request
  throwIfAborted(signal)
  if (width * height > 4194304) throw limitExceeded('MIRAX regions are limited to 4194304 pixels')
  const data = new Uint8Array(width * height * 4)
  const owners = new Uint32Array(width * height)
  const { tileWidth, tileHeight } = slide.grid
  let count = 0
  let encoded = 0
  for (const tile of slide.tiles) {
    let left = tileWidth,
      top = tileHeight,
      right = 0,
      bottom = 0
    for (const part of tile.parts) {
      if (
        part.x >= x + width ||
        part.x + slide.partWidth <= x ||
        part.y >= y + height ||
        part.y + slide.partHeight <= y
      )
        continue
      left = Math.min(left, part.sx + Math.max(x - part.x, 0))
      top = Math.min(top, part.sy + Math.max(y - part.y, 0))
      right = Math.max(right, part.sx + Math.min(x + width - part.x, slide.partWidth))
      bottom = Math.max(bottom, part.sy + Math.min(y + height - part.y, slide.partHeight))
    }
    if (right <= left) continue
    count++
    encoded += tile.length
    if (count > 4096 || count * tileWidth * tileHeight > 67108864 || encoded > 134217728)
      throw limitExceeded('MIRAX selected tile work exceeds region limits')
    const bytes = await readExactly(tile.resource.source, tile.offset, tile.length, request)
    throwIfAborted(signal)
    if (bytes.at(-2) !== 255 || bytes.at(-1) !== 217)
      throw invalidInput('Incomplete MIRAX JPEG tile')
    const jpeg = parseBaselineJpeg(bytes, false)
    if (jpeg?.components.length !== 3)
      throw unsupportedOperation('MIRAX requires three-component baseline JPEG tiles')
    if (jpeg.width !== tileWidth || jpeg.height !== tileHeight)
      throw invalidInput('MIRAX JPEG tile dimensions disagree with Slidedat.ini')
    for await (const block of decodeBaselineJpeg(jpeg, {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
    })) {
      try {
        throwIfAborted(signal)
        if (block.format !== 'rgb8') throw invalidInput('Expected MIRAX RGB tile')
        for (const part of tile.parts)
          composite(data, owners, request, slide, part, block, left + block.x, top + block.y)
      } finally {
        block.release?.()
      }
    }
  }
  return { x, y, width, height, stride: width * 4, data, format }
}

// The primary is a JPEG preview. Require the MRXS name as well, and never
// substitute preview pixels if a required indexed resource is missing.
const preview = (bytes: Uint8Array) => bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
const matches = async ({ primary, signal }: Readonly<ScientificOpenContext>) =>
  primary.name?.toLowerCase().endsWith('.mrxs') &&
  primary.source.size >= 3 &&
  preview(await readExactly(primary.source, 0, 3, signal ? { signal } : {}))

export const miraxReader: ScientificReader = Object.freeze({
  descriptor: miraxReaderDescriptor,
  matchesHeader: preview,
  async probe(context: Readonly<ScientificOpenContext>) {
    return (await matches(context))
      ? { confidence: 0.99, reason: 'Named MIRAX JPEG preview' }
      : { confidence: 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    if (!(await matches(context))) throw invalidInput('Expected a MIRAX .mrxs JPEG preview')
    const image = await readMirax(context)
    const { grid: slide, ini, resources } = image
    const axis = (id: 'x' | 'y') =>
      ({
        id,
        kind: 'space',
        length: slide[id].length,
        unit: 'µm',
        coordinates: { type: 'linear', origin: 0, step: slide[id].step },
        calibration: {
          kind: 'embedded',
          resourceId: ini.id,
          locator: `[${slide.section}] MICROMETER_PER_PIXEL_${id.toUpperCase()}`,
        },
      }) as const
    const metadata = {
      mirax: {
        slideId: slide.slideId,
        level: 0,
        storedLevels: slide.levels,
        tileWidth: slide.tileWidth,
        tileHeight: slide.tileHeight,
        cameraDivisions: slide.divisions,
        concatenation: slide.concat,
        missingTiles: 'transparent',
      },
    }
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes: [axis('x'), axis('y')],
      sampleType: 'uint8',
      components: [
        { id: 'red', kind: 'red' },
        { id: 'green', kind: 'green' },
        { id: 'blue', kind: 'blue' },
        { id: 'alpha', kind: 'alpha' },
      ],
      metadata,
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      },
    })
    return singleDatasetDocument({
      context,
      resources,
      reader: miraxReaderDescriptor,
      datasetId: 'image',
      datasetName: 'Whole slide',
      metadata,
      dataset: {
        descriptor,
        async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
          yield await region(image, normalizeScientificPlaneReadRequest(descriptor, request))
        },
      },
    })
  },
})
