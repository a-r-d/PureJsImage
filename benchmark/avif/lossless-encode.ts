// Run each mode in a fresh process. Time only encoding, including collection
// of the AVIF bytes. The grid case feeds one row at a time to keep all 128
// color and alpha cells active until the last row.
import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { createAvifEncoder } from '../../src/codecs/avif-encode.ts'
import { Uint8ArraySink } from '../../src/sink.ts'

const mode = process.argv[2]
const grid = process.argv[3] === 'grid'
if (!globalThis.gc || (mode !== 'cold' && mode !== 'warm') || (process.argv[3] && !grid))
  throw new Error('Run node --expose-gc benchmark/avif/lossless-encode.ts <cold|warm> [grid]')

const createEncoder = grid
  ? (await import('../../src/codecs/avif-grid-encode.ts')).createAvifGridEncoder
  : createAvifEncoder
const width = grid ? 8192 : 2048,
  height = grid ? 64 : 2048,
  rows = grid ? 1 : 64
const stride = width * 4
const data = new Uint8Array(stride * rows)
if (grid) {
  for (let i = 0; i < data.length; i++) data[i] = (i * 79) & 255
} else
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < width; x++) {
      const i = y * stride + x * 4
      data[i] = x >> 3
      data[i + 1] = 120 + y
      data[i + 2] = 90
      data[i + 3] = x < 512 || x > 1535 ? 0 : (x - 512) & 255
    }

async function encode() {
  const sink = new Uint8ArraySink()
  const encoder = await createEncoder(sink, {
    width,
    height,
    pixelFormat: 'rgba8',
    options: grid ? { tileSize: 64, lossless: 'rgb' } : { lossless: true },
  })
  for (let y = 0; y < height; y += rows)
    await encoder.write({ x: 0, y, width, height: rows, format: 'rgba8', stride, data })
  await encoder.finish()
  return sink.toUint8Array()
}

if (mode === 'warm') for (let i = 0; i < 2; i++) await encode()
const samples: number[] = []
let file: Uint8Array | undefined
let digest: string | undefined
let baseline: NodeJS.MemoryUsage | undefined
for (let i = 0; i < (mode === 'cold' ? 1 : 3); i++) {
  file = undefined
  for (let j = 0; j < 2; j++) {
    await setImmediate()
    globalThis.gc()
  }
  baseline ??= process.memoryUsage()
  const start = performance.now()
  file = await encode()
  samples.push(performance.now() - start)
  const hash = createHash('sha256').update(file).digest('hex')
  digest ??= hash
  if (digest !== hash) throw new Error('Lossless AVIF output changed between runs')
}
const final = process.memoryUsage()
const peakRssMiB = process.resourceUsage().maxRSS / 1024
const ms = samples.sort((a, b) => a - b)[samples.length >> 1]
if (!ms || !file) throw new Error('Missing AVIF measurement')

// Decode after the RSS snapshot to keep verification outside the measurement.
const { avifCodec, inspectAvifBitstreams } = await import('../../src/codecs/avif.ts')
const { MemorySource } = await import('../../src/source.ts')
const source = new MemorySource(file)
if (grid) {
  const { defaultImageLimits } = await import('../../src/limits.ts')
  if (!avifCodec.createDecoder) throw new Error('Missing AVIF decoder')
  const decoder = await avifCodec.createDecoder(source, defaultImageLimits)
  let received = 0
  for await (const block of decoder.decode()) {
    if (block.width !== width || block.format !== 'rgba8' || block.y !== received)
      throw new Error('Unexpected decoded AVIF grid layout')
    for (let y = 0; y < block.height; y++)
      for (let i = 0; i < stride; i++)
        if (block.data[y * block.stride + i] !== data[i])
          throw new Error('Incorrect decoded AVIF grid samples')
    received += block.height
  }
  if (received !== height) throw new Error('Incomplete AVIF grid')
} else {
  // These hashes match the source after BT.709 conversion and 2x2 chroma
  // averaging, and FFmpeg 7.1.5/dav1d rawvideo from streams 0:0 and 0:1.
  const { parseAv1FrameObus } = await import('../../src/codecs/av1-frame.ts')
  const { decodeRestrictedAv1Intra } = await import('../../src/codecs/av1-intra.ts')
  const { codedImages } = await inspectAvifBitstreams(source)
  for (const role of ['color', 'alpha'] as const) {
    const item = codedImages.find((candidate) => candidate.role === role)
    if (!item) throw new Error(`Missing ${role}`)
    const decoded = decodeRestrictedAv1Intra(
      item.sequence,
      parseAv1FrameObus(item.sequence, item.obus),
    )
    const hash = createHash('sha256').update(decoded.y)
    if (role === 'color') hash.update(decoded.u).update(decoded.v)
    const expected =
      role === 'color'
        ? '301b5bfcb38fca229e7bc86be9799cec1ec613a37e61c804c4bf7693fbfb6ea4'
        : 'a649a7b601f000fdbcef59853c04fa3d0dbaeedc6344e30f8aa44169a495f904'
    if (hash.digest('hex') !== expected) throw new Error(`Incorrect decoded ${role} samples`)
  }
}
console.log(
  JSON.stringify({
    mode,
    ...(grid ? { tileSize: 64 } : {}),
    ms,
    megapixelsPerSecond: (width * height) / ms / 1000,
    peakRssMiB,
    baseline,
    final,
    bytes: file.byteLength,
    sha256: digest,
  }),
)
