import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import register from '@purejsimage/node-red'
import RED, { type NodeInitializer, type NodeMessage } from 'node-red'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'
import { webpCodec } from 'purejsimage/codecs/webp'

const images = createImageLibrary([jpegCodec, pngCodec, webpCodec])

test('Node-RED discovers the package and sends success and Catch messages', async (t) => {
  const initializer: NodeInitializer = register
  assert.equal(typeof initializer, 'function')
  const userDir = await mkdtemp(join(tmpdir(), 'purejsimage-flow-'))
  t.after(() => rm(userDir, { recursive: true, force: true }))
  const scope = join(userDir, 'node_modules', '@purejsimage')
  await mkdir(scope, { recursive: true })
  const entry = import.meta.resolve('@purejsimage/node-red')
  await symlink(fileURLToPath(new URL('../', entry)), join(scope, 'node-red'), 'junction')

  const source = images.fromRaw(new Uint8Array(32 * 16 * 3).fill(80), {
    width: 32,
    height: 16,
    format: 'rgb8',
  })
  const jpeg = await source.jpeg().toBuffer()
  const png = await source.png().toBuffer()
  const webp = await source.webp().toBuffer()
  const pattern = images.fromRaw(
    Uint8Array.from({ length: 64 * 64 * 3 }, (_, i) => (73 * i) & 255),
    {
      width: 64,
      height: 64,
      format: 'rgb8',
    },
  )
  const detailed = await pattern.png().toBuffer()
  const target = (await pattern.jpeg({ quality: 45 }).toBuffer()).length
  const malformedMpf = Buffer.concat([
    jpeg.subarray(0, 2),
    Buffer.from([0xff, 0xe2, 0, 6, 0x4d, 0x50, 0x46, 0]),
    jpeg.subarray(2),
  ])
  const broken = Buffer.from(png)
  const idat = broken.indexOf('IDAT')
  assert.ok(idat > 0)
  broken.writeUInt16BE(0, idat + 4)
  const z = 'flow'
  const nodes: object[] = [
    { id: z, type: 'tab', label: 'Process images' },
    { z, id: 'catch', type: 'catch', scope: null, wires: [['error']] },
    { z, id: 'error', type: 'debug', name: 'error', wires: [] },
    { z, id: 'out', type: 'debug', name: 'out', wires: [] },
  ]
  const topics: string[] = []
  function run(topic: string, action: string, payload: Uint8Array | string, config: object = {}) {
    topics.push(topic)
    const input =
      typeof payload === 'string'
        ? { vt: 'str', v: payload }
        : { vt: 'bin', v: JSON.stringify([...payload]) }
    nodes.push(
      {
        z,
        id: `inject-${topic}`,
        type: 'inject',
        once: true,
        onceDelay: 0.1,
        props: [
          { p: 'payload', ...input },
          { p: 'topic', vt: 'str', v: topic },
        ],
        wires: [[topic]],
      },
      { z, id: topic, type: `purejsimage-${action}`, ...config, wires: [['out']] },
    )
  }
  run('info', 'metadata', broken)
  run('corrupt', 'validate', broken)
  run('valid', 'validate', png)
  run('resize', 'transform', jpeg, { maxWidth: '12', maxHeight: '12', format: 'webp' })
  run('crop', 'transform', webp, { fit: 'cover', maxWidth: 10, maxHeight: 10, format: 'png' })
  run('convert', 'transform', png, { fit: 'original', maxWidth: 10, quality: '75' })
  run('jpeg', 'compress', png)
  run('webp', 'compress', jpeg, {
    maxBytes: '1000',
    format: 'webp',
    minQuality: '80',
    fallbackWidth: '0',
  })
  run('budget', 'compress', png, { maxBytes: 1 })
  run('retry', 'compress', detailed, { maxBytes: target, minQuality: 70, fallbackWidth: '8' })
  run('no-retry', 'compress', detailed, { maxBytes: target, minQuality: 70, fallbackWidth: 0 })
  run('bytes', 'metadata', jpeg, { maxInputBytes: jpeg.length - 1 })
  run('pixels', 'validate', png, { maxPixels: 511 })
  run('path', 'compress', 'photo.jpg')
  run('bad-limit', 'transform', jpeg, { maxInputBytes: true })
  run('bad-format', 'compress', png, { format: 'png' })
  run('bad-fit', 'transform', png, { fit: 'elsewhere' })
  run('bad-quality', 'transform', png, { quality: '101' })
  run('bad-floor', 'compress', png, { minQuality: '91' })
  run('bad-fallback', 'compress', png, { fallbackWidth: -1 })
  run('mpf', 'validate', malformedMpf)
  await writeFile(
    join(userDir, 'flows.json'),
    JSON.stringify(nodes.map((node) => ({ x: 100, y: 100, ...node }))),
  )
  const settings = {
    userDir,
    flowFile: 'flows.json',
    uiHost: '127.0.0.1',
    uiPort: 0,
    httpAdminRoot: false,
    httpNodeRoot: false,
    functionExternalModules: false,
    telemetry: { enabled: false },
  } as const
  RED.init(createServer(), settings)
  t.after(() => RED.stop())
  const messages = new Map<string, NodeMessage>()
  const received = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Missing Debug messages')), 10000)
    t.after(() => clearTimeout(timeout))
    RED.hooks.add('onReceive', ({ destination, msg }) => {
      if (destination.node.type !== 'debug') return
      const topic = msg.topic ?? ''
      assert.ok(topics.includes(topic) && !messages.has(topic))
      assert.equal(destination.node.name, msg.error ? 'error' : 'out')
      messages.set(topic, msg)
      if (messages.size === topics.length) resolve()
    })
  })
  await RED.start()
  await received
  function result(topic: string) {
    const msg = messages.get(topic)
    assert.ok(msg && Buffer.isBuffer(msg.payload))
    assert.equal(msg.error, undefined)
    const info = msg.image
    assert.ok(info && typeof info === 'object' && 'bytes' in info)
    assert.equal(info.bytes, msg.payload.length)
    return { payload: msg.payload, info }
  }
  const header = result('info')
  assert.deepEqual(
    result('convert').payload,
    Buffer.from(await source.jpeg({ quality: 75 }).toBuffer()),
  )
  assert.deepEqual(header.payload, broken)
  assert.equal('validated' in header.info, false)
  const valid = result('valid')
  assert.deepEqual(valid.payload, Buffer.from(png))
  assert.deepEqual(valid.info, {
    format: 'png',
    mimeType: 'image/png',
    width: 32,
    height: 16,
    bytes: png.length,
    orientation: 1,
    hasAlpha: false,
    validated: true,
    averageColor: { r: 80, g: 80, b: 80 },
  })
  for (const [topic, format, width, height] of [
    ['resize', 'webp', 12, 6],
    ['crop', 'png', 10, 10],
    ['convert', 'jpeg', 32, 16],
    ['jpeg', 'jpeg', 32, 16],
    ['webp', 'webp', 32, 16],
    ['retry', 'jpeg', 8, 8],
  ] as const) {
    const { info, payload } = result(topic)
    const image = await images.open(payload)
    const pixels = await image.toRaw()
    assert.deepEqual(
      [pixels.width, pixels.height, (await image.metadata()).format],
      [width, height, format],
    )
    assert.deepEqual(info, { ...info, width, height, format, mimeType: `image/${format}` })
    if (topic === 'crop') assert.equal('quality' in info, false)
    else assert.ok('quality' in info && info.quality === (topic === 'convert' ? 75 : 90))
    if (topic === 'webp' || topic === 'jpeg' || topic === 'retry') {
      const maxBytes = topic === 'retry' ? target : topic === 'webp' ? 1000 : 100_000
      assert.ok(payload.length <= maxBytes && 'maxBytes' in info && info.maxBytes === maxBytes)
    }
  }
  for (const topic of [
    'corrupt',
    'budget',
    'no-retry',
    'bytes',
    'pixels',
    'path',
    'bad-limit',
    'bad-format',
    'bad-fit',
    'bad-quality',
    'bad-floor',
    'bad-fallback',
    'mpf',
  ]) {
    const failure = messages.get(topic)
    const error = failure?.error
    assert.ok(error && typeof error === 'object' && 'message' in error)
    assert.equal(failure.image, undefined)
    const expected = ['budget', 'no-retry', 'bytes', 'pixels', 'mpf'].includes(topic)
      ? /LIMIT_EXCEEDED:/
      : /INVALID_INPUT:/
    assert.match(String(error.message), expected)
  }
})
