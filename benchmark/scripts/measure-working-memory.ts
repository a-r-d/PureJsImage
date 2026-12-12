// One Linux process per trial. Measure the process high-water mark before validation.
import { rejects } from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { jpegCodec } from '../../dist/codecs/jpeg.js'
import { createImageLibrary } from '../../dist/index.js'
import { explainVariants, variants } from '../../dist/variants.js'

const [fixture, mode] = process.argv.slice(2)
if (
  !global.gc ||
  (fixture !== 'baseline' && fixture !== 'progressive') ||
  (mode !== 'cold' && mode !== 'warm' && mode !== 'concurrent')
)
  throw new Error(
    'node --expose-gc benchmark/scripts/measure-working-memory.ts baseline|progressive cold|warm|concurrent',
  )
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const progressive = fixture === 'progressive'
const path = `benchmark/corpus/files/tundra-4000x3000${progressive ? '-progressive' : ''}.jpg`
const input = readFileSync(path)
if (
  hash(input) !==
  (progressive
    ? '680f4c1ab6fc7e40f0ddf314ad1c6006fddc8519f19b7a613cbd9d8b948bc03e'
    : 'af55711534d744a385a805d7c0ff20c7e32c19f9fb886b468b078af24ddb8ab6')
)
  throw new Error('Unexpected input hash')
const images = createImageLibrary([jpegCodec])
const budget = { maxWorkingBytes: 64 * 1024 * 1024 }
const requests = {
  small: { width: 320, format: 'jpeg' },
  medium: { width: 640, format: 'jpeg' },
  large: { width: 1280, format: 'jpeg' },
} as const
const run = async () => variants(await images.open(input), requests, budget)
const collect = async () => {
  for (let i = 0; i < 5; i++) {
    await setImmediate()
    global.gc?.({ type: 'major', execution: 'sync', flavor: 'last-resort' })
  }
  return process.memoryUsage()
}
if (mode !== 'cold') {
  await run()
  const first = await collect()
  await run()
  const second = await collect()
  if (Math.abs(first.arrayBuffers - second.arrayBuffers) > 8192)
    throw new Error('Unstable warmup buffers')
}
const concurrency = mode === 'concurrent' ? 2 : 1
const before = await collect()
const start = performance.now()
const batches = await Promise.all(Array.from({ length: concurrency }, run))
const ms = performance.now() - start
const after = process.memoryUsage()
const peak =
  Number(/^VmHWM:\s+(\d+) kB/m.exec(readFileSync('/proc/self/status', 'utf8'))?.[1]) * 1024
if (!peak) throw new Error('Missing peak RSS')
const source = await images.open(input)
const plan = await explainVariants(source, requests, budget)
const memory = plan[0]?.workingMemory
if (plan.length !== 1 || !memory?.fits || memory.requiredBytes > budget.maxWorkingBytes)
  throw new Error('Expected one bounded pass')
const tooLarge = { file: { width: 3000, format: 'jpeg' } } as const
const rejected = (await explainVariants(source, tooLarge, budget))[0]?.workingMemory
if (!rejected || rejected.fits) throw new Error('Expected oversized collection')
await rejects(variants(source, tooLarge, budget), { code: 'LIMIT_EXCEEDED' })
const digest = createHash('sha256')
const streamed = {
  file: {
    ...tooLarge.file,
    sink: {
      async write(chunk: Uint8Array) {
        digest.update(chunk)
      },
      async close() {},
      async abort() {},
    },
  },
}
const streamedMemory = (await explainVariants(source, streamed, budget))[0]?.workingMemory
if (!streamedMemory?.fits) throw new Error('Expected the streamed JPEG to fit')
await variants(source, streamed, budget)
if (digest.digest('hex') !== hash(await source.resize({ width: 3000 }).jpeg().toBuffer()))
  throw new Error('Streamed JPEG differs from standalone output')
const { default: sharp } = await import('sharp')
const files = []
for (const name of ['small', 'medium', 'large'] as const) {
  const { width } = requests[name]
  const direct = await source.resize({ width }).jpeg().toBuffer()
  for (const batch of batches) {
    const bytes = batch[name]
    if (Buffer.compare(bytes, direct) !== 0) throw new Error('Bytes differ from standalone output')
    const { info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true })
    if (info.width !== width || info.height !== (width * 3) / 4 || info.channels !== 3)
      throw new Error('Invalid JPEG')
  }
  files.push({ width, bytes: direct.length, sha256: hash(direct) })
}
console.log(
  JSON.stringify({
    fixture,
    mode,
    concurrency,
    ms,
    peak,
    before,
    after,
    memory,
    rejectedBytes: rejected.requiredBytes,
    streamedBytes: streamedMemory.requiredBytes,
    files,
    node: process.version,
  }),
)
