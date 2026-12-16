// Run once per fixture and revision, e.g. node --expose-gc benchmark/jpegxl/measure-modular.ts screen
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { jpegxlCodec } from '../../src/codec-entries/jpegxl.ts'
import { pngCodec } from '../../src/codec-entries/png.ts'
import { createImageLibrary } from '../../src/index.ts'

const fixture = process.argv[2]
if (!globalThis.gc || (fixture !== 'screen' && fixture !== 'photo'))
  throw new Error('Usage: node --expose-gc benchmark/jpegxl/measure-modular.ts screen|photo')

const { path, sha256, effort } =
  fixture === 'screen'
    ? {
        path: 'benchmark/fixtures/jpegxl/pr35-holdout/workbench-screen.png',
        sha256: 'f1ebc3d9a8ef300ad2008a157d6c5c42e7e020690cc009bada64a873088088ab',
        effort: 1 as const,
      }
    : {
        path: 'benchmark/jpegxl/production-program/visual-contrast-20260929/original-im26-1030-center.png',
        sha256: 'fa411c9198e7eed95f8c4c98339f0d9bfa266c7724805a2b8100b07a24f05152',
        effort: 3 as const,
      }
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const png = await readFile(path)
if (hash(png) !== sha256) throw new Error('Changed input fixture')
const images = createImageLibrary([pngCodec, jpegxlCodec])
const { width, height, format, data } = await (await images.open(png)).toRaw()
if (format !== 'rgb8' || !(data instanceof Uint8Array)) throw new Error('Expected RGB8 input')
const expected = hash(data)
const source = images.fromRaw(data, { width, height, format, ownership: 'borrow' })
const roundTrip = async () => {
  const started = performance.now()
  const bytes = await source.jpegxl({ mode: 'lossless', effort }).toUint8Array()
  const encoded = performance.now()
  const output = await (await images.open(bytes)).toRaw()
  const finished = performance.now()
  if (
    output.width !== width ||
    output.height !== height ||
    output.format !== format ||
    !(output.data instanceof Uint8Array) ||
    hash(output.data) !== expected
  )
    throw new Error('Lossless round trip changed the pixels')
  return {
    encodeMs: encoded - started,
    decodeMs: finished - encoded,
    bytes: bytes.length,
    sha256: hash(bytes),
    peakRssBytes: process.resourceUsage().maxRSS * 1024,
    arrayBuffers: process.memoryUsage().arrayBuffers,
  }
}

const samples: Awaited<ReturnType<typeof roundTrip>>[] = []
for (let i = 0; i < 7; i++) {
  globalThis.gc()
  globalThis.gc()
  const sample = await roundTrip()
  if (i > 0 && sample.sha256 !== samples[0]?.sha256) throw new Error('Unstable JPEG XL output')
  samples.push(sample)
}
const median = (key: 'encodeMs' | 'decodeMs') => {
  const ms = samples
    .slice(2)
    .map((sample) => sample[key])
    .sort((a, b) => a - b)[2]
  if (!ms) throw new Error('Missing warm samples')
  return { ms, megapixelsPerSecond: (width * height) / ms / 1000 }
}
console.log(
  JSON.stringify(
    {
      runtime: process.version,
      fixture,
      width,
      height,
      effort,
      pixelSha256: expected,
      cold: samples[0],
      warmEncode: median('encodeMs'),
      warmDecode: median('decodeMs'),
      warm: samples.slice(2),
    },
    null,
    2,
  ),
)
