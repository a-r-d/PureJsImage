import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { jpegCodec } from '../../dist/codecs/jpeg.js'
import { pngCodec } from '../../dist/codecs/png.js'
import { webpCodec } from '../../dist/codecs/webp.js'
import { createImageLibrary } from '../../dist/index.js'

// Run one trial per process. Linux VmHWM includes any warmup iterations.
const [setting, mode] = process.argv.slice(2)
if (
  !global.gc ||
  (setting !== 'default' && setting !== 'lowMemory') ||
  (mode !== 'cold' && mode !== 'warm')
)
  throw new Error(
    'Use node --expose-gc benchmark/scripts/measure-webp-memory.ts default|lowMemory cold|warm',
  )

const input = readFileSync(new URL('../corpus/files/tundra-4000x3000.jpg', import.meta.url))
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
if (sha256(input) !== 'af55711534d744a385a805d7c0ff20c7e32c19f9fb886b468b078af24ddb8ab6')
  throw new Error('Unexpected tundra fixture hash')

const images = createImageLibrary([jpegCodec, webpCodec, pngCodec])
const encode = async () =>
  (await images.open(input))
    .webp({ quality: 80, ...(setting === 'lowMemory' && { lowMemory: true }) })
    .toBuffer()
const collect = async () => {
  for (let i = 0; i < 5; i++) {
    await setImmediate()
    global.gc?.({ type: 'major', execution: 'sync', flavor: 'last-resort' })
  }
  return process.memoryUsage()
}

await collect()
if (mode === 'warm') {
  await encode()
  const first = await collect()
  await encode()
  const second = await collect()
  if (Math.abs(first.arrayBuffers - second.arrayBuffers) > 8192)
    throw new Error('Unstable warmup ArrayBuffer usage')
}
const start = await collect()
const t = performance.now()
const output = await encode()
const wallMs = performance.now() - t
const end = process.memoryUsage()
const highWater = /^VmHWM:\s+(\d+) kB/m.exec(readFileSync('/proc/self/status', 'utf8'))?.[1]
if (!highWater) throw new Error('Missing Linux VmHWM')
const peakMiB = Number(highWater) / 1024
// Keep the independent decoder and its allocations outside the measured interval.
const { default: sharp } = await import('sharp')
const { data, info } = await sharp(output).raw().toBuffer({ resolveWithObject: true })
if (info.width !== 4000 || info.height !== 3000 || info.channels !== 3)
  throw new Error('Incorrect WebP output')
console.log(
  JSON.stringify({
    setting,
    mode,
    wallMs,
    peakMiB,
    start,
    end,
    bytes: output.length,
    sha256: sha256(output),
    pixelSha256: sha256(data),
  }),
)
