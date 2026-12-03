// Run after preparing the benchmark corpus and JPEG XL quality tools:
// node benchmark/avif/encode-quality.ts <output-directory> [purejsimage sharp jsquash]
// AVIF_EFFORT=2 measures the optional search. AVIF_METRICS_DIR selects the
// directory containing ssimulacra2 and butteraugli_main. Native YUV uses FFmpeg/dav1d.
// AVIF_FIXTURE_SET=held-out measures three complete curves and calibrates the
// PureJsImage curve to both peer defaults. The result includes matched.json.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import encodeAvif, { init } from '@jsquash/avif/encode.js'
import sharp from 'sharp'
import { Av1LossyTile } from '../../src/codecs/av1-encode-intra.ts'
import { parseAv1FrameObus } from '../../src/codecs/av1-frame.ts'
import { decodeRestrictedAv1Intra } from '../../src/codecs/av1-intra.ts'
import { applyAv1DeblockAndCdef } from '../../src/codecs/av1-post-filter.ts'
import { avifCodec, inspectAvifBitstreams } from '../../src/codecs/avif.ts'
import { jpegCodec } from '../../src/codecs/jpeg.ts'
import { pngCodec } from '../../src/codecs/png.ts'
import { createNodeImageLibrary } from '../../src/node-image.ts'
import { MemorySource } from '../../src/source.ts'

const directory = process.argv[2] ?? '.tmp/hillclimb/avif-encode/quality'
const engines = process.argv.slice(3)
const effort = Number(process.env.AVIF_EFFORT ?? 1)
if (effort !== 1 && effort !== 2) throw new Error('AVIF_EFFORT must be 1 or 2')
const tools =
  process.env.AVIF_METRICS_DIR ?? '.tmp/jpegxl-oracles/libjxl-v0.12.0/source/build-m7-metrics/tools'
const tuningFixtures = [
  ['tundra', 'benchmark/corpus/files/tundra-4000x3000.jpg', 800],
  ['fox', 'benchmark/corpus/files/avif/fox.profile0.8bpc.yuv420.avif', 512],
  ['kodim03', 'benchmark/corpus/files/avif/kodim03_yuv420_8bpc.avif', 512],
  ['logo', 'benchmark/corpus/files/transparent-logo-1200x480.png', 600],
] as const
// Download kodim05.png and kodim15.png from https://r0k.us/graphics/kodak/kodak/
// to AVIF_KODAK_DIR. The other held-out inputs come from the repository corpus.
const kodakDirectory = process.env.AVIF_KODAK_DIR ?? '.tmp/hillclimb/avif-pass4/kodak'
const heldOutFixtures = [
  ['kodim05', join(kodakDirectory, 'kodim05.png'), 512],
  ['kodim15', join(kodakDirectory, 'kodim15.png'), 384],
  ['earthrise', 'benchmark/corpus/files/earthrise-2400x2400.jpg', 512],
  ['old-faithful', 'benchmark/corpus/files/old-faithful-6000x4000.jpg', 640],
  ['rose', 'benchmark/corpus/files/webp-lossless-rose-400x301.webp', 400],
  ['cherry', 'benchmark/corpus/files/webp-gallery-cherry-1024x772.webp', 480],
  ['tux', 'benchmark/corpus/files/webp-lossless-tux-386x395.webp', 386],
  [
    'header',
    'benchmark/jpegxl/production-program/visual-contrast-20260929/screenshot-header.png',
    768,
  ],
  ['workbench', 'benchmark/fixtures/jpegxl/pr35-holdout/workbench-screen.png', 640],
  ['chart', 'docs-astro/public/assets/competitors-quality-2026-08-10.png', 800],
  ['portrait', 'benchmark/corpus/files/portrait-2400x3000.jpg', 448],
  ['fire', 'benchmark/corpus/files/webp-gallery-fire-1024x752.webp', 512],
] as const
const heldOut = process.env.AVIF_FIXTURE_SET === 'held-out'
const fixtures = heldOut ? heldOutFixtures : tuningFixtures
const images = createNodeImageLibrary(
  heldOut
    ? [jpegCodec, pngCodec, avifCodec, (await import('../../src/codecs/webp.ts')).webpCodec]
    : [jpegCodec, pngCodec, avifCodec],
)

interface RatePoint {
  quality: number
  bytes: number
  ssimulacra2: number
}

// A graphic can cross the same score more than once. Use the tightest
// rising interval in quality order, as in the original tuning comparison.
const scoreBracket = (points: readonly RatePoint[], score: number) => {
  const sorted = [...points].sort((a, b) => a.quality - b.quality)
  let best: readonly [RatePoint, RatePoint] | undefined
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1],
      b = sorted[i]
    if (
      !a ||
      !b ||
      a.ssimulacra2 > score ||
      b.ssimulacra2 < score ||
      b.ssimulacra2 <= a.ssimulacra2
    )
      continue
    if (!best || b.ssimulacra2 - a.ssimulacra2 < best[1].ssimulacra2 - best[0].ssimulacra2)
      best = [a, b]
  }
  return best
}

/** Non-overlapping 8x8 windows on BT.709 luma, including partial edge windows. */
const quality = (source: Buffer, decoded: Buffer, w: number, h: number) => {
  if (source.length !== w * h * 3 || decoded.length !== source.length)
    throw new Error('Invalid RGB raster')
  let squaredError = 0,
    ssim = 0,
    windows = 0
  for (let y = 0; y < h; y += 8)
    for (let x = 0; x < w; x += 8) {
      let sx = 0,
        sy = 0,
        sxx = 0,
        syy = 0,
        sxy = 0,
        count = 0
      for (let j = y; j < Math.min(y + 8, h); j++)
        for (let i = x; i < Math.min(x + 8, w); i++) {
          const offset = (j * w + i) * 3
          let a = 0,
            b = 0
          for (let c = 0; c < 3; c++) {
            const ref = source[offset + c] ?? 0,
              actual = decoded[offset + c] ?? 0
            squaredError += (ref - actual) ** 2
            const weight = c === 0 ? 0.2126 : c === 1 ? 0.7152 : 0.0722
            a += weight * ref
            b += weight * actual
          }
          sx += a
          sy += b
          sxx += a * a
          syy += b * b
          sxy += a * b
          count++
        }
      const mx = sx / count,
        my = sy / count
      const c1 = 6.5025,
        c2 = 58.5225
      ssim +=
        ((2 * mx * my + c1) * (2 * (sxy / count - mx * my) + c2)) /
        ((mx * mx + my * my + c1) * (sxx / count - mx * mx + syy / count - my * my + c2))
      windows++
    }
  return { psnr: 10 * Math.log10((255 ** 2 * source.length) / squaredError), ssim: ssim / windows }
}

// This offline oracle encodes one image at a time. Hash each padded reference
// plane as the encoder releases its band. The timed workflow uses the ordinary encoder.
const encodeWithReferenceHashes = async (encode: () => Promise<Uint8Array>) => {
  const digests = [createHash('sha256'), createHash('sha256'), createHash('sha256')]
  const original = Av1LossyTile.prototype.encodeBand
  Av1LossyTile.prototype.encodeBand = function (band, top, rows) {
    original.call(this, band, top, rows)
    for (const [i, data] of [band.y, band.u, band.v].entries()) {
      const stride = i ? band.chromaStride : band.yStride
      const count = i ? rows / 2 : rows
      digests[i]?.update(data.subarray(stride, (count + 1) * stride))
    }
  }
  try {
    const file = await encode()
    return { file, hashes: digests.map((digest) => digest.digest('hex')) }
  } finally {
    Av1LossyTile.prototype.encodeBand = original
  }
}

// Compare in the coded color space. Display decoders can choose different
// 4:2:0 chroma upsampling filters and still reconstruct the same AV1 picture.
const verifyNativeYuv = async (
  file: Uint8Array,
  path: string,
  referenceHashes: readonly string[],
): Promise<string> => {
  const item = (await inspectAvifBitstreams(new MemorySource(file))).codedImages.find(
    (image) => image.role === 'color',
  )
  if (!item) throw new Error('Missing AVIF color item')
  const frame = decodeRestrictedAv1Intra(
    item.sequence,
    parseAv1FrameObus(item.sequence, item.obus),
    () => {
      throw new Error('Unexpected AV1 loop restoration')
    },
    (planes, header, state) => {
      for (const [i, plane] of planes.entries()) {
        if (
          !(plane.data instanceof Uint8Array) ||
          createHash('sha256').update(plane.data).digest('hex') !== referenceHashes[i]
        )
          throw new Error(`Encoder and decoder reference plane ${i} differ in ${path}`)
      }
      return applyAv1DeblockAndCdef(planes, header, state)
    },
  )
  const native = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-c:v',
      'libdav1d',
      '-i',
      path,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-threads',
      '1',
      'pipe:1',
    ],
    { maxBuffer: 32 << 20 },
  )
  let offset = 0
  for (const [plane, width, height, stride] of [
    [frame.y, frame.width, frame.height, frame.yStride],
    [frame.u, frame.chromaWidth, frame.chromaHeight, frame.chromaStride],
    [frame.v, frame.chromaWidth, frame.chromaHeight, frame.chromaStride],
  ] as const) {
    if (!(plane instanceof Uint8Array)) throw new Error('Expected 8-bit reconstruction')
    for (let row = 0; row < height; row++) {
      if (
        !native
          .subarray(offset, offset + width)
          .equals(plane.subarray(row * stride, row * stride + width))
      )
        throw new Error(`Native AV1 plane mismatch at byte ${offset} in ${path}`)
      offset += width
    }
  }
  if (offset !== native.length) throw new Error('Native AV1 plane sizes differ')
  return createHash('sha256').update(native).digest('hex')
}

await mkdir(directory, { recursive: true })
sharp.concurrency(1)
if (!engines.length || engines.includes('jsquash')) {
  const wasm = await readFile(
    new URL('codec/enc/avif_enc.wasm', import.meta.resolve('@jsquash/avif')),
  )
  await init(await WebAssembly.compile(wasm))
}
const defaultQualities = [20, 35, 50, 54, 55, 56, 57, 58, 59, 60, 62, 65, 69, 75, 80, 88, 95]
// Narrow brackets around the two peer defaults, including the less monotonic graphic.
const calibrationQualities: Readonly<Partial<Record<string, readonly number[]>>> = {
  tundra: [],
  fox: [61, 63, 64, 66, 67, 68],
  kodim03: [61, 70, 71, 72, 73, 74],
  logo: [
    25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49,
    51, 52, 53, 84, 85, 86, 87, 89, 90, 91, 92, 93, 94,
  ],
} as const
const configuredQualities = process.env.AVIF_QUALITIES?.split(',').map(Number)
if (configuredQualities?.some((q) => !Number.isInteger(q) || q < 1 || q > 100))
  throw new Error('AVIF_QUALITIES must contain integers from 1 to 100')
const records = []
const matches = []
for (const [id, path, width] of fixtures) {
  if (process.env.AVIF_FIXTURE && id !== process.env.AVIF_FIXTURE) continue
  const qualities = heldOut
    ? [25, 40, 50, 57, 65, 75, 85, 95, 100]
    : [...defaultQualities, ...(calibrationQualities[id] ?? [])].sort((a, b) => a - b)
  const image = await images.open(path)
  const png = await image.resize({ width }).png().toBuffer()
  const refPath = join(directory, `${id}-source.png`)
  await sharp(png).flatten({ background: 'white' }).removeAlpha().png().toFile(refPath)
  const { data: ref, info } = await sharp(refPath)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const { height } = info
  const rgba = await sharp(refPath).ensureAlpha().raw().toBuffer()
  const input = await images.open(refPath)
  const peerDefaults = new Map<string, RatePoint>()
  const candidate: RatePoint[] = []
  const order = heldOut
    ? (['sharp', 'jsquash', 'purejsimage'] as const)
    : (['purejsimage', 'sharp', 'jsquash'] as const)
  for (const engine of order) {
    if (engines.length && !engines.includes(engine)) continue
    const queue = [
      ...(configuredQualities ?? (engine === 'purejsimage' ? qualities : [30, 40, 50, 60, 75])),
    ]
    for (const q of queue) {
      let file: Uint8Array
      let referenceHashes: readonly string[] | undefined
      if (engine === 'purejsimage') {
        const encoded = await encodeWithReferenceHashes(() =>
          input.avif({ quality: q, effort }).toBuffer(),
        )
        file = encoded.file
        referenceHashes = encoded.hashes
      } else if (engine === 'sharp') file = await sharp(refPath).avif({ quality: q }).toBuffer()
      else
        file = new Uint8Array(
          await encodeAvif(
            { data: Uint8ClampedArray.from(rgba), width, height, colorSpace: 'srgb' },
            { quality: q },
          ),
        )
      const prefix = join(directory, `${id}-${engine}-${q}`)
      const resultPath = `${prefix}.png`
      await writeFile(`${prefix}.avif`, file)
      await sharp(file).removeAlpha().png().toFile(resultPath)
      const decoded = await sharp(resultPath).removeAlpha().raw().toBuffer()
      const metric = (name: string) => {
        const output = execFileSync(join(tools, name), [refPath, resultPath], { encoding: 'utf8' })
        const score = Number.parseFloat(output)
        if (!Number.isFinite(score)) throw new Error(`Invalid ${name} output: ${output}`)
        return score
      }
      const record = {
        id,
        engine,
        quality: q,
        ...(engine === 'purejsimage' ? { effort } : {}),
        width,
        height,
        bytes: file.length,
        ...(heldOut ? { avifSha256: createHash('sha256').update(file).digest('hex') } : {}),
        ...(referenceHashes
          ? { nativeYuvSha256: await verifyNativeYuv(file, `${prefix}.avif`, referenceHashes) }
          : {}),
        sourceSha256: createHash('sha256').update(ref).digest('hex'),
        ...quality(ref, decoded, width, height),
        ssimulacra2: metric('ssimulacra2'),
        butteraugli: metric('butteraugli_main'),
      }
      records.push(record)
      console.log(JSON.stringify(record))
      if (!heldOut) continue
      if (engine !== 'purejsimage') {
        if (q === 50) peerDefaults.set(engine, record)
        continue
      }
      candidate.push(record)
      if (configuredQualities || candidate.length !== queue.length) continue
      for (const peer of peerDefaults.values()) {
        const bracket = scoreBracket(candidate, peer.ssimulacra2)
        if (!bracket) {
          if (!queue.includes(1)) queue.push(1)
          continue
        }
        const [a, b] = bracket
        for (let next = a.quality + 1; next < b.quality; next++)
          if (!queue.includes(next)) queue.push(next)
      }
    }
  }
  if (candidate.length)
    for (const [peer, point] of peerDefaults) {
      const bracket = scoreBracket(candidate, point.ssimulacra2)
      let estimate: number | undefined
      if (bracket) {
        const [a, b] = bracket
        const f = (point.ssimulacra2 - a.ssimulacra2) / (b.ssimulacra2 - a.ssimulacra2)
        estimate = Math.round(Math.exp((1 - f) * Math.log(a.bytes) + f * Math.log(b.bytes)))
      }
      matches.push({
        id,
        peer,
        targetSsimulacra2: point.ssimulacra2,
        peerBytes: point.bytes,
        qualityBracket: bracket?.map((p) => p.quality) ?? null,
        estimatedBytes: estimate ?? null,
      })
    }
}
await writeFile(join(directory, 'scores.json'), `${JSON.stringify(records, null, 2)}\n`)
if (heldOut)
  await writeFile(join(directory, 'matched.json'), `${JSON.stringify(matches, null, 2)}\n`)
