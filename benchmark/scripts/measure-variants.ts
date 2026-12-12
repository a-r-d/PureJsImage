// Run after npm run build. Use a fresh process per trial so VmHWM includes startup and warmup.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'

const [engine, mode, fixture = 'baseline'] = process.argv.slice(2)
if (
  !global.gc ||
  (engine !== 'separate' && engine !== 'variants' && engine !== 'sharp') ||
  (mode !== 'cold' && mode !== 'warm') ||
  (fixture !== 'baseline' && fixture !== 'progressive')
)
  throw new Error(
    'node --expose-gc benchmark/scripts/measure-variants.ts separate|variants|sharp cold|warm [baseline|progressive]',
  )

const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const progressive = fixture === 'progressive'
const input = readFileSync(
  `benchmark/corpus/files/tundra-4000x3000${progressive ? '-progressive' : ''}.jpg`,
)
const fixtureHash = hash(input)
if (
  fixtureHash !==
  (progressive
    ? '680f4c1ab6fc7e40f0ddf314ad1c6006fddc8519f19b7a613cbd9d8b948bc03e'
    : 'af55711534d744a385a805d7c0ff20c7e32c19f9fb886b468b078af24ddb8ab6')
)
  throw new Error('Unexpected tundra fixture hash')

const requests = [320, 640, 1280].flatMap((width) => [
  { name: `jpeg${width}`, width, format: 'jpeg' as const, options: { quality: 80 } },
  { name: `webp${width}`, width, format: 'webp' as const, options: { quality: 80 } },
])
const spec = Object.fromEntries(requests.map(({ name, ...request }) => [name, request]))
let starts = 0
let reads = 0
let bytes = 0

const prepare = async () => {
  if (engine === 'sharp') {
    const { default: sharp } = await import('sharp')
    sharp.concurrency(1)
    sharp.cache(false)
    return async () => {
      const source = sharp(input)
      const outputs: Uint8Array[] = []
      for (const { width, format, options } of requests)
        outputs.push(await source.clone().resize({ width })[format](options).toBuffer())
      return outputs
    }
  }
  const { createImageLibrary } = await import('../../dist/index.js')
  const { jpegCodec } = await import('../../dist/codecs/jpeg.js')
  const { webpCodec } = await import('../../dist/codecs/webp.js')
  const createDecoder = jpegCodec.createDecoder
  if (!createDecoder) throw new Error('Missing JPEG decoder')
  const images = createImageLibrary([
    {
      ...jpegCodec,
      createDecoder(...args) {
        starts++
        return createDecoder(...args)
      },
    },
    webpCodec,
  ])
  const shared =
    engine === 'variants' ? (await import('../../dist/variants.js')).variants : undefined
  return async () => {
    reads = bytes = starts = 0
    const image = await images.open({
      size: input.length,
      async read(offset, length) {
        const data = input.subarray(offset, offset + length)
        reads++
        bytes += data.length
        return data
      },
    })
    if (shared) {
      const files = await shared(image, spec)
      return requests.map(({ name }) => {
        const file = files[name]
        if (!file) throw new Error(`Missing ${name}`)
        return file
      })
    }
    const outputs: Uint8Array[] = []
    for (const { width, format, options } of requests)
      outputs.push(await image.resize({ width })[format](options).toBuffer())
    return outputs
  }
}
const run = await prepare()
const collect = async () => {
  for (let i = 0; i < 5; i++) {
    await setImmediate()
    global.gc?.({ type: 'major', execution: 'sync', flavor: 'last-resort' })
  }
  return process.memoryUsage()
}
await collect()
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
const outputs = await run()
const ms = performance.now() - start
const after = process.memoryUsage()
const peak =
  Number(/^VmHWM:\s+(\d+) kB/m.exec(readFileSync('/proc/self/status', 'utf8'))?.[1]) * 1024
if (!peak) throw new Error('Expected Linux VmHWM')
// Fully decode all six files after timing and peak RSS collection.
const { default: sharp } = await import('sharp')
const files = []
for (const [index, { name, format, width }] of requests.entries()) {
  const file = outputs[index]
  if (!file) throw new Error('Missing variant')
  const { info } = await sharp(file).raw().toBuffer({ resolveWithObject: true })
  if (
    (await sharp(file).metadata()).format !== format ||
    info.width !== width ||
    info.height !== (width * 3) / 4 ||
    info.channels !== 3
  )
    throw new Error(`Invalid ${name}`)
  files.push({ name, bytes: file.length, sha256: hash(file) })
}
console.log(
  JSON.stringify({
    engine,
    mode,
    fixture,
    fixtureHash,
    node: process.version,
    ms,
    peak,
    before,
    after,
    ...(engine === 'sharp' ? { sharp: sharp.versions.sharp } : { starts, reads, bytes }),
    files,
  }),
)
