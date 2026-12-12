// Build first, then use a fresh Linux process for each measurement.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { jpegCodec } from '../../dist/codecs/jpeg.js'
import { pngCodec } from '../../dist/codecs/png.js'
import { webpCodec } from '../../dist/codecs/webp.js'
import { encodeToSize } from '../../dist/encode-to-size.js'
import { createImageLibrary } from '../../dist/index.js'

const [fixture, format, cache, mode] = process.argv.slice(2)
if (
  !global.gc ||
  (fixture !== 'photo' && fixture !== 'mms' && fixture !== 'screen' && fixture !== 'logo') ||
  (format !== 'jpeg' && format !== 'webp') ||
  (cache !== 'cached' && cache !== 'uncached') ||
  (mode !== 'cold' && mode !== 'warm')
)
  throw new Error(
    'node --expose-gc benchmark/scripts/measure-encode-to-size.ts photo|mms|screen|logo jpeg|webp cached|uncached cold|warm',
  )

const photo = {
  path: 'benchmark/corpus/files/tundra-4000x3000.jpg',
  sha256: 'af55711534d744a385a805d7c0ff20c7e32c19f9fb886b468b078af24ddb8ab6',
  width: 1600,
  height: 1200,
  maxBytes: 500_000,
}
const { path, sha256, width, height, maxBytes } = {
  photo,
  mms: { ...photo, width: 1024, height: 768, maxBytes: 250_000 },
  screen: {
    path: 'benchmark/fixtures/jpegxl/pr35-holdout/workbench-screen.png',
    sha256: 'f1ebc3d9a8ef300ad2008a157d6c5c42e7e020690cc009bada64a873088088ab',
    width: 960,
    height: 720,
    maxBytes: 70_000,
  },
  logo: {
    path: 'benchmark/corpus/files/transparent-logo-1200x480.png',
    sha256: '9c8a0d21e5094ca6080068ddc0bed3d2b0b660b4ad11535605a82b8086340d4b',
    width: 800,
    height: 320,
    maxBytes: 20_000,
  },
}[fixture]
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const input = readFileSync(path)
if (hash(input) !== sha256) throw new Error('Unexpected fixture hash')
const source = path.endsWith('.jpg') ? jpegCodec : pngCodec
const decode = source.createDecoder
if (!decode) throw new Error('Missing decoder')
let starts = 0
const images = createImageLibrary([
  {
    ...source,
    createDecoder(...args) {
      starts++
      return decode(...args)
    },
  },
  ...(source === jpegCodec ? [] : [jpegCodec]),
  webpCodec,
])
const run = async () => {
  starts = 0
  const image = (await images.open(input)).resize({ width })
  return encodeToSize(image[format](), {
    maxBytes,
    ...(cache === 'uncached' && { maxCacheBytes: 0 }),
  })
}
const collect = async () => {
  for (let i = 0; i < 5; i++) {
    await setImmediate()
    global.gc?.({ type: 'major', execution: 'sync', flavor: 'last-resort' })
  }
  return process.memoryUsage()
}
if (mode === 'warm') {
  await run()
  const first = await collect()
  await run()
  const second = await collect()
  if (Math.abs(first.arrayBuffers - second.arrayBuffers) > 8192)
    throw new Error('Unstable warmup buffers')
}
const before = await collect()
const start = performance.now()
const { data, ...result } = await run()
const ms = performance.now() - start
const after = process.memoryUsage()
const peak =
  Number(/^VmHWM:\s+(\d+) kB/m.exec(readFileSync('/proc/self/status', 'utf8'))?.[1]) * 1024
const decodes = starts
if (
  !peak ||
  result.bytes !== data.length ||
  data.length > maxBytes ||
  result.width !== width ||
  result.height !== height ||
  result.attempts > 10
)
  throw new Error('Invalid result')
// Verify against a direct encode and an independent decoder after measuring.
const direct = await (await images.open(input))
  .resize({ width })
  [format]({ quality: result.quality })
  .toBuffer()
if (direct.length !== data.length || direct.some((byte, index) => byte !== data[index]))
  throw new Error('Bytes differ from a standalone write')
const { default: sharp } = await import('sharp')
const { info } = await sharp(data).raw().toBuffer({ resolveWithObject: true })
if (
  info.width !== width ||
  info.height !== height ||
  (await sharp(data).metadata()).format !== format ||
  (fixture === 'logo' && format === 'webp' && info.channels !== 4)
)
  throw new Error('Independent decode failed')
console.log(
  JSON.stringify({
    fixture,
    cache,
    mode,
    node: process.version,
    maxBytes,
    ...result,
    decodes,
    ms,
    peak,
    before,
    after,
    sha256: hash(data),
  }),
)
