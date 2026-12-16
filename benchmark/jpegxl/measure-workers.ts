// Run npm run build first, then measure each engine and fixture in a separate process with node --expose-gc.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegxlCodec } from 'purejsimage/codecs/jpegxl'
import { pngCodec } from 'purejsimage/codecs/png'
import photo from '../../tests/fixtures/jpegxl/m7-effort1-context-map/manifest.json' with {
  type: 'json',
}

const [, , fixture, engine] = process.argv
if (
  !globalThis.gc ||
  (fixture !== 'decode' &&
    fixture !== 'screen' &&
    fixture !== 'tiled' &&
    fixture !== 'photo' &&
    fixture !== 'modular' &&
    fixture !== 'alpha' &&
    fixture !== 'lossy') ||
  (engine !== 'purejsimage' && engine !== 'purejsimage-threads')
)
  throw new Error(
    'Usage: node --expose-gc benchmark/jpegxl/measure-workers.ts decode|screen|tiled|photo|modular|alpha|lossy purejsimage|purejsimage-threads',
  )

const images = createImageLibrary([jpegxlCodec, pngCodec])
const options = engine === 'purejsimage-threads' ? { threads: 4 } : {}
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const input = async (path: string, digest: string) => {
  const bytes = await readFile(path)
  if (hash(bytes) !== digest) throw new Error('Changed benchmark input')
  return bytes
}
let responses = 0
process.on('worker', (worker) => {
  worker.on('message', (data: unknown) => {
    if (data instanceof Uint8Array && data.length) responses++
  })
})

const decode = async () => {
  const bytes = await input(
    'tests/fixtures/jpegxl/m7-effort1-context-map/image.jxl',
    photo.encodedSha256,
  )
  const { width, height } = photo
  return {
    width,
    height,
    run: async () => {
      const start = performance.now()
      const raw = await (await images.open(bytes, options)).toRaw({ format: 'rgba8' })
      const ms = performance.now() - start
      if (raw.width !== width || raw.height !== height || !(raw.data instanceof Uint8Array))
        throw new Error('Unexpected photo output')
      for (const { pixel, rgb } of photo.samples) {
        for (let c = 0; c < 3; c++) {
          if (
            Math.abs((raw.data[pixel * 4 + c] ?? -1000) - (rgb[c] ?? 1000)) >
            photo.maximumDifference
          )
            throw new Error('Photo differs from the native reference')
        }
      }
      return { ms, bytes: bytes.length, pixelSha256: hash(raw.data) }
    },
  }
}

const encode = async () => {
  const png =
    fixture === 'photo'
      ? await input(
          'benchmark/jpegxl/production-program/visual-contrast-20260929/original-im26-1030-center.png',
          'fa411c9198e7eed95f8c4c98339f0d9bfa266c7724805a2b8100b07a24f05152',
        )
      : await input(
          'benchmark/fixtures/jpegxl/pr35-holdout/workbench-screen.png',
          'f1ebc3d9a8ef300ad2008a157d6c5c42e7e020690cc009bada64a873088088ab',
        )
  const raw = await (await images.open(png)).toRaw({ format: 'rgba8' })
  if (!(raw.data instanceof Uint8Array)) throw new Error('Expected RGBA bytes')
  const width = fixture === 'tiled' ? 2048 : raw.width
  const height = fixture === 'tiled' ? 1024 : raw.height
  const pixels = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const row = (y % raw.height) * raw.width * 4
    for (let x = 0; x < width; x += raw.width)
      pixels.set(
        raw.data.subarray(row, row + Math.min(width - x, raw.width) * 4),
        (y * width + x) * 4,
      )
  }
  const pixelSha256 = hash(pixels)
  const source = images.fromRaw(pixels, {
    width,
    height,
    format: 'rgba8',
    ownership: 'borrow',
    ...options,
  })
  return {
    width,
    height,
    run: async () => {
      const start = performance.now()
      const bytes = await source.jpegxl({ mode: 'lossless', effort: 1 }).toUint8Array()
      const ms = performance.now() - start
      const result = await (await images.open(bytes)).toRaw({ format: 'rgba8' })
      if (
        result.width !== width ||
        result.height !== height ||
        !(result.data instanceof Uint8Array) ||
        hash(result.data) !== pixelSha256
      )
        throw new Error('Lossless round trip changed pixels')
      return { ms, bytes: bytes.length, pixelSha256, encodedSha256: hash(bytes) }
    },
  }
}

// Prepare these inputs once with prepare-worker-inputs.ts. The serial build at
// a3a341eb defines the reference digests for all three worker paths.
const directory = 'benchmark/.tmp/jpegxl-workers'
const rgbDigest = '451208519e2966cebb04df9830404306fd42b4c3d81c5ce67d2c6c6452dbd4c0'
const largePhoto = async (name: 'modular' | 'alpha' | 'lossy') => {
  const { width, height } = photo
  if (name === 'lossy') {
    const pixels = await input(`${directory}/photo.rgb`, rgbDigest)
    const source = images.fromRaw(pixels, {
      width,
      height,
      format: 'rgb8',
      ownership: 'borrow',
      ...options,
    })
    return {
      width,
      height,
      run: async () => {
        const start = performance.now()
        const encoded = await source
          .jpegxl({ mode: 'lossy', effort: 1, distance: 1 })
          .toUint8Array()
        const ms = performance.now() - start
        const encodedSha256 = hash(encoded)
        if (encodedSha256 !== '01be34e17cbdcac34148811f52e03529fd03a4ec73b62fcbc3c03ec751ddb0d2')
          throw new Error('Lossy output changed')
        return { ms, bytes: encoded.length, pixelSha256: rgbDigest, encodedSha256 }
      },
    }
  }
  const alpha = name === 'alpha'
  const bytes = await input(
    `${directory}/${name}.jxl`,
    alpha
      ? '37980fc7ea4dd983b0e222976fc330012731f6339dc901193af761eff663c859'
      : 'e1f91d82c8dc6ffd865e75b14ba4d30deed0f9aac6fe9f3bd99a5573215d3a09',
  )
  const expected = alpha
    ? 'd084db5a62d91fceebcda0420fb0f1a0714e7a5ff581f6535f09d550a730f778'
    : rgbDigest
  return {
    width,
    height,
    run: async () => {
      const start = performance.now()
      const raw = await (await images.open(bytes, options)).toRaw()
      const ms = performance.now() - start
      if (
        !(raw.data instanceof Uint8Array) ||
        raw.width !== width ||
        raw.height !== height ||
        hash(raw.data) !== expected
      )
        throw new Error('Decoded pixels changed')
      return { ms, bytes: bytes.length, pixelSha256: expected }
    },
  }
}

const { width, height, run } = await (fixture === 'modular' ||
fixture === 'alpha' ||
fixture === 'lossy'
  ? largePhoto(fixture)
  : fixture === 'decode'
    ? decode()
    : encode())
const results = []
let firstDigest: string | undefined
for (let i = 0; i < 4; i++) {
  globalThis.gc()
  globalThis.gc()
  responses = 0
  const result = await run()
  const { arrayBuffers, external } = process.memoryUsage()
  const usedWorkers = responses > 0
  if ((engine === 'purejsimage-threads') !== usedWorkers)
    throw new Error('Requested engine did not run')
  const digest = 'encodedSha256' in result ? result.encodedSha256 : result.pixelSha256
  if (typeof digest !== 'string') throw new Error('Missing output digest')
  firstDigest ??= digest
  if (digest !== firstDigest) throw new Error('Output changed between samples')
  results.push({
    ...result,
    responses,
    peakRssBytes: process.resourceUsage().maxRSS * 1024,
    arrayBuffers,
    external,
    megapixelsPerSecond: (width * height) / result.ms / 1000,
  })
}
console.log(
  JSON.stringify({
    fixture,
    engine,
    runtime: process.version,
    width,
    height,
    cold: results[0],
    warm: results.slice(1),
  }),
)
