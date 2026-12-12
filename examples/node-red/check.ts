import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import RED from 'node-red'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { fitJpeg } from './fit-jpeg.mts'
import flow from './flow.json' with { type: 'json' }

const sample = new URL(
  '../../docs-astro/public/assets/readme/whole-slide-viewer.jpg',
  import.meta.url,
)

test('both Inject buttons reach their Debug nodes in Node-RED', async (t) => {
  const userDir = await mkdtemp(join(tmpdir(), 'jpeg-flow-'))
  t.after(() => rm(userDir, { recursive: true, force: true }))
  await writeFile(join(userDir, 'photo.jpg'), await readFile(sample))
  // Trigger the two buttons automatically in the test copy only.
  const nodes = flow.map((node) => (node.type === 'inject' ? { ...node, once: true } : node))
  await writeFile(join(userDir, 'flows.json'), JSON.stringify(nodes))

  const helper: unknown = createRequire(import.meta.url)('./fit-jpeg.mts')
  assert.ok(helper && typeof helper === 'object' && 'fitJpeg' in helper)
  assert.equal(helper.fitJpeg, fitJpeg)
  const settings = {
    userDir,
    flowFile: 'flows.json',
    fileWorkingDirectory: userDir,
    uiHost: '127.0.0.1',
    uiPort: 0,
    httpAdminRoot: false,
    httpNodeRoot: false,
    functionExternalModules: false,
    functionGlobalContext: { fitJpeg: helper.fitJpeg },
    telemetry: { enabled: false },
  } as const
  RED.init(createServer(), settings)
  t.after(() => RED.stop())
  const received = new Map<string, Record<string, unknown>>()
  const done = Promise.withResolvers<void>()
  RED.hooks.add('onReceive', ({ destination, msg }) => {
    if (destination.node.type === 'debug') {
      received.set(destination.node.name ?? '', msg)
      if (received.size === 2) done.resolve()
    }
  })
  await RED.start()
  const timeout = setTimeout(() => done.reject(new Error('Missing Debug message')), 10000)
  t.after(() => clearTimeout(timeout))
  await done.promise
  const success = received.get('JPEG info')
  assert.ok(success && Buffer.isBuffer(success.payload))
  assert.equal(success.filename, undefined)
  assert.equal(success.payload.length, 87677)
  assert.deepEqual(success.photo, {
    inputBytes: 231879,
    maxBytes: 100000,
    bytes: 87677,
    width: 640,
    height: 395,
    quality: 90,
    attempts: 3,
    format: 'jpeg',
  })
  const image = await createImageLibrary([jpegCodec]).open(success.payload)
  const pixels = await image.toRaw({ format: 'rgba8' })
  assert.deepEqual([pixels.width, pixels.height], [640, 395])
  const rejected = received.get('Error code')
  assert.equal(rejected?.payload, 'LIMIT_EXCEEDED')
  assert.equal(rejected?.photo, undefined)
})

test('uses a 100,000-byte default and keeps small photos small', async () => {
  const photo = createImageLibrary([jpegCodec]).fromRaw(new Uint8Array(24 * 18 * 3), {
    width: 24,
    height: 18,
    format: 'rgb8',
  })
  const result = await fitJpeg(await photo.jpeg().toBuffer())
  assert.ok(result.photo)
  assert.deepEqual(
    [result.photo.maxBytes, result.photo.width, result.photo.height],
    [100000, 24, 18],
  )
})

test('rejects paths, invalid budgets, oversized inputs and broken images', async () => {
  assert.equal((await fitJpeg('photo.jpg')).error, 'EXPECTED_BUFFER')
  assert.equal((await fitJpeg(Buffer.alloc(1), 0)).error, 'INVALID_BUDGET')
  assert.equal((await fitJpeg(Buffer.alloc(1), 100_001)).error, 'INVALID_BUDGET')
  assert.equal((await fitJpeg(Buffer.alloc(2_000_001))).error, 'LIMIT_EXCEEDED')
  assert.ok((await fitJpeg(Buffer.from('not a JPEG'))).error)
  const large = await readFile(sample)
  const header = large.indexOf(Buffer.from([0xff, 0xc0]))
  assert.ok(header > 0)
  large.writeUInt16BE(2001, header + 5)
  large.writeUInt16BE(2000, header + 7)
  assert.equal((await fitJpeg(large)).error, 'LIMIT_EXCEEDED')
})
