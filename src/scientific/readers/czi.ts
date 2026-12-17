import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { decodeZstd } from '../../compression/zstd/decode.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import { type ImageSource, MemorySource, readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificPlaneReadRequest,
} from '../dataset.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { type CziTile, cziLayout, cziScenes, cziLabel as label } from './czi-layout.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import {
  checkExtent,
  indexAxis,
  indexedPlaneSource,
  microscopyLimits,
  uint64,
  viewOf,
} from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const cziReaderDescriptor = Object.freeze({
  id: 'purejsimage/czi',
  version: '1.0.0',
  format: 'Zeiss CZI',
  extensions: Object.freeze(['czi']),
  mediaTypes: Object.freeze(['application/x-czi']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xyzct' }),
})
const segment = (bytes: Uint8Array, name: string, position: number, size: number) => {
  if (label(bytes.subarray(0, 16)) !== name) throw invalidInput(`Missing ${name} segment`)
  const view = viewOf(bytes)
  const allocated = uint64(view, 16)
  const used = uint64(view, 24) || allocated
  checkExtent(position + 32, allocated, size)
  if (used > allocated || used < bytes.length - 32) throw invalidInput('Invalid CZI segment extent')
  return used
}

type Layout = ReturnType<typeof cziLayout>

const decompress = (
  tile: CziTile,
  input: Uint8Array,
  expected: number,
  sampleType: Layout['sampleType'],
) => {
  let split = false
  let start = 0
  if (tile.compression === 6) {
    // Zstd1 prefixes the frame with a header length and optional byte-plane flags.
    if (input[0] === 1) start = 1
    else if (input[0] === 3 && input[1] === 1 && (input[2] === 0 || input[2] === 1)) {
      start = 3
      split = input[2] === 1
    } else throw unsupportedOperation('Unknown CZI Zstd1 header')
  }
  if (split && sampleType !== 'uint16') throw unsupportedOperation('CZI byte planes require Gray16')
  const raw = decodeZstd(input.subarray(start), {
    expectedOutputBytes: expected,
    maxOutputBytes: expected,
  })
  if (!split) return raw
  const pixels = new Uint8Array(expected)
  const count = expected / 2
  for (let i = 0; i < count; i++) {
    pixels[i * 2] = raw[i] ?? 0
    pixels[i * 2 + 1] = raw[i + count] ?? 0
  }
  return pixels
}

const tileRange = async (
  source: ImageSource,
  tile: CziTile,
  sampleType: Layout['sampleType'],
  options: AbortOptions,
) => {
  const prefix = Math.max(256, 16 + tile.entry.length)
  const sub = await readExactly(source, tile.position, 32 + prefix, options)
  const used = segment(sub, 'ZISRAWSUBBLOCK', tile.position, source.size)
  const fields = viewOf(sub)
  const metadataBytes = fields.getUint32(32, true)
  const attachmentBytes = fields.getUint32(36, true)
  const length = uint64(fields, 40)
  const expected = tile.width * tile.height * rasterSampleBytes(sampleType)
  if (
    !Number.isSafeInteger(expected) ||
    !length ||
    (tile.compression === 0 && length !== expected) ||
    length > used - prefix - metadataBytes - attachmentBytes ||
    !tile.entry.every((value, i) => sub[48 + i] === value)
  )
    throw invalidInput('CZI subblock disagrees with its directory')
  return { dataOffset: tile.position + 32 + prefix + metadataBytes, length, expected }
}

const tileDataset = async (
  source: ImageSource,
  tile: CziTile,
  sampleType: Layout['sampleType'],
  options: AbortOptions,
) => {
  const range = await tileRange(source, tile, sampleType, options)
  const { length, expected } = range
  let dataOffset = range.dataOffset
  let payload = source
  if (tile.compression !== 0) {
    if (length > microscopyLimits.maxRegionBytes || expected > microscopyLimits.maxRegionBytes)
      throw limitExceeded('CZI compressed tile exceeds 64 MiB')
    const input = await readExactly(source, dataOffset, length, options)
    throwIfAborted(options.signal)
    payload = new MemorySource(decompress(tile, input, expected, sampleType))
    dataOffset = 0
  }
  return createContiguousArrayDataset({
    source: payload,
    dataOffset,
    sourceSampleType: sampleType,
    sourceLittleEndian: true,
    axes: [indexAxis('x', tile.width, 'space'), indexAxis('y', tile.height, 'space')],
    components: [{ id: 'value', kind: 'intensity' }],
    limits: microscopyLimits,
  })
}

const sceneDataset = (source: ImageSource, scene: number, layout: Layout) => {
  const { levels, sampleType, channels, depth, times, left, top } = layout
  const base = levels[0]
  if (!base) throw invalidInput('Missing CZI base level')
  const axes = [indexAxis('x', base.width, 'space'), indexAxis('y', base.height, 'space')]
  if (channels > 1) axes.push(indexAxis('channel', channels, 'channel'))
  if (depth > 1) axes.push(indexAxis('z', depth, 'space'))
  if (times > 1) axes.push(indexAxis('time', times, 'time'))
  const metadata = {
    czi: {
      scene,
      origin: [left, top],
      downsample: levels.map((l) => l.scale),
      overlap: 'highest-m-index',
    },
  }
  // Keep full raw planes on the indexed path. Repeated crops share a validated
  // subblock offset without retaining any pixels or per-tile dataset wrappers.
  if (layout.rawPlanes) {
    const planeBytes = base.width * base.height * rasterSampleBytes(sampleType)
    const planes = indexedPlaneSource(
      source,
      base.planes.size,
      planeBytes,
      async (key, options) => {
        const tile = base.planes.get(key)?.[0]
        if (!tile) throw invalidInput('Missing CZI plane')
        return (await tileRange(source, tile, sampleType, options)).dataOffset
      },
    )
    return createContiguousArrayDataset({
      source: planes,
      dataOffset: 0,
      sourceSampleType: sampleType,
      sourceLittleEndian: true,
      axes,
      components: [{ id: 'value', kind: 'intensity' }],
      metadata,
      limits: microscopyLimits,
    })
  }
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType,
    components: [{ id: 'value', kind: 'intensity' }],
    levels: levels.map(({ width, height }, level) => ({
      level,
      axisLengths: axes.map(({ id, length }) => ({
        axisId: id,
        length: id === 'x' ? width : id === 'y' ? height : length,
      })),
    })),
    metadata,
    capabilities: {
      regionReads: true,
      resolutionLevels: levels.length > 1,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  return {
    descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
      const selected = normalizeScientificPlaneReadRequest(descriptor, request)
      const { x, y, width, height, signal } = selected
      const options = signal ? { signal } : {}
      const fixed = new Map(selected.fixedIndices.map(({ axisId, index }) => [axisId, index]))
      const index =
        (fixed.get('channel') ?? 0) +
        channels * ((fixed.get('z') ?? 0) + depth * (fixed.get('time') ?? 0))
      const tiles = levels[selected.resolutionLevel]?.planes.get(index)
      if (!tiles) throw invalidInput('Missing CZI plane')
      if (tiles.length === 1 && tiles[0]) {
        const data = await tileDataset(source, tiles[0], sampleType, options)
        yield* data.readPlane({ ...selected, resolutionLevel: 0, fixedIndices: [] })
        return
      }
      const bytes = rasterSampleBytes(sampleType)
      const stride = width * bytes
      if (stride > microscopyLimits.maxRegionBytes) throw limitExceeded('CZI row exceeds 64 MiB')
      const rows = Math.max(1, Math.floor(8_388_608 / stride))
      const format = Object.freeze({ sampleType, channels: 1, planar: false })
      const visible = tiles.filter(
        (t) => t.x < x + width && t.x + t.width > x && t.y < y + height && t.y + t.height > y,
      )
      if (visible.length * Math.ceil(height / rows) > microscopyLimits.maxReadOperations)
        throw limitExceeded('CZI mosaic selection exceeds tile work limit')
      // Composite bounded strips in M order so the highest-index tile owns an overlap.
      let operations = 0
      for (let start = y; start < y + height; start += rows) {
        throwIfAborted(signal)
        const end = Math.min(start + rows, y + height)
        const data = new Uint8Array(stride * (end - start))
        for (const tile of visible) {
          const first = Math.max(start, tile.y)
          const last = Math.min(end, tile.y + tile.height)
          if (first >= last) continue
          const left = Math.max(x, tile.x)
          const right = Math.min(x + width, tile.x + tile.width)
          operations += last - first
          if (operations > microscopyLimits.maxReadOperations)
            throw limitExceeded('CZI mosaic exceeds row read limit')
          const input = await tileDataset(source, tile, sampleType, options)
          for await (const block of input.readPlane({
            displayAxes: ['x', 'y'],
            fixedIndices: [],
            x: left - tile.x,
            y: first - tile.y,
            width: right - left,
            height: last - first,
            ...options,
          })) {
            const dest = (block.y + tile.y - start) * stride + (left - x) * bytes
            for (let row = 0; row < block.height; row++) {
              const offset = row * block.stride
              data.set(
                block.data.subarray(offset, offset + block.width * bytes),
                dest + row * stride,
              )
            }
            block.release?.()
          }
        }
        yield { x, y: start, width, height: end - start, stride, data, format }
      }
    },
  }
}

export const cziReader: ScientificReader = Object.freeze({
  descriptor: cziReaderDescriptor,
  matchesHeader: (bytes: Uint8Array) => label(bytes.subarray(0, 16)) === 'ZISRAWFILE',
  async probe(context: Readonly<ScientificOpenContext>) {
    return {
      confidence: label(await context.primary.source.read(0, 16, context)) === 'ZISRAWFILE' ? 1 : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const source = context.primary.source
    const header = await readExactly(source, 0, 112, context)
    segment(header, 'ZISRAWFILE', 0, source.size)
    const view = viewOf(header)
    if (
      view.getUint32(32, true) !== 1 ||
      view.getUint32(80, true) !== 0 ||
      view.getUint32(100, true) !== 0
    )
      throw unsupportedOperation('Unsupported multipart, incomplete or non-v1 CZI')
    const offset = uint64(view, 84)
    const table = await readExactly(source, offset, 160, context)
    const length = segment(table, 'ZISRAWDIRECTORY', offset, source.size) - 128
    const count = viewOf(table).getUint32(32, true)
    if (!count || count > 100000 || length > 16777216)
      throw limitExceeded('Unsupported CZI directory size')
    const bytes = Uint8Array.from(await readExactly(source, offset + 160, length, context))
    const scenes = cziScenes(bytes, count)
    const arrays = []
    for (const [scene, tiles] of [...scenes].sort(([a], [b]) => a - b)) {
      const id = scenes.size === 1 ? 'image' : `scene-${scene}`
      arrays.push({
        id,
        name: `Scene ${scene}`,
        dataset: sceneDataset(source, scene, cziLayout(tiles)),
      })
    }
    return arrayDocument(context, cziReaderDescriptor, arrays, { subblocks: count })
  },
})
