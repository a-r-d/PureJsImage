import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'
import { server } from '@nifrajs/core/server'
import { selfHostedLoader } from '@nifrajs/image'
import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'
import { webpCodec } from 'purejsimage/codecs/webp'
import { limits, photoBackend } from './backend.ts'
import { createPhotoHandler } from './handler.ts'

const images = createImageLibrary([jpegCodec, pngCodec, webpCodec])
const samples = fileURLToPath(new URL('../../docs-astro/public/fixtures/exif/', import.meta.url))
const serve = createPhotoHandler(samples)
const app = server().get('/_image', (c) => serve(c.req))
const load = selfHostedLoader({ endpoint: '/_image' })
const root = await mkdtemp(join(tmpdir(), 'nifra-images-'))
after(() => rm(root, { recursive: true, force: true }))
const local = createPhotoHandler(root)

function request(src: string, width = 192, headers: Record<string, string> = {}) {
  const path = load({ src, width, quality: 75 })
  return new Request(new URL(path, 'http://localhost'), { headers })
}

test('all eight JPEG orientations through the Nifra router and WebP negotiation', async () => {
  for (let tag = 1; tag <= 8; tag++) {
    for (const format of ['jpeg', 'webp']) {
      const src = `/orientation-${tag}.jpg`
      const response = await app.fetch(request(src, 192, { Accept: `image/${format}` }))
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-type'), `image/${format}`)
      const data = await response.bytes()
      assert.equal(response.headers.get('content-length'), String(data.length))
      const output = await images.open(data)
      assert.equal((await output.metadata()).format, format)
      const pixels = await output.toRaw({ format: 'rgba8' })
      assert.deepEqual([pixels.width, pixels.height], [192, 128])
      // Check all four corners. Width and height alone cannot detect a mirror.
      for (const [x, y, r, g, b] of [
        [28, 26, 255, 202, 88],
        [164, 26, 255, 247, 233],
        [28, 102, 25, 62, 53],
        [164, 102, 72, 213, 207],
      ] as const) {
        const at = y * pixels.stride + x * 4
        for (const [channel, target] of [r, g, b].entries()) {
          assert.ok(Math.abs((pixels.data[at + channel] ?? -255) - target) <= 24, src)
        }
      }
    }
  }
})

test('Nifra caps a rotated PNG at its display width and rotates the pixels', async () => {
  const pixels = new Uint8Array(120 * 80)
  pixels.fill(255, 120 * 40)
  const png = await images
    .fromRaw(pixels, { width: 120, height: 80, format: 'gray8' })
    .png()
    .toUint8Array()
  // Insert a TIFF orientation 6 entry in a PNG eXIf chunk immediately after IHDR.
  const exif = Buffer.from('4d4d002a00000008000101120003000000010006000000000000', 'hex')
  const chunk = Buffer.alloc(12 + exif.length)
  chunk.writeUInt32BE(exif.length, 0)
  chunk.write('eXIf', 4)
  exif.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  const bytes = Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)])
  assert.deepEqual(await photoBackend.probe(bytes), { width: 80, height: 120, format: 'png' })
  await writeFile(join(root, 'rotated.png'), bytes)
  const response = await local(request('/rotated.png', 100))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/png')
  const output = await images.open(await response.bytes())
  const raw = await output.toRaw({ format: 'rgba8' })
  assert.deepEqual([raw.width, raw.height], [80, 120])
  // A clockwise turn moves the white bottom half to the left.
  assert.deepEqual([raw.data[0], raw.data[79 * 4]], [255, 0])
})

test('ETags track format and width, and HEAD sends no body', async () => {
  const src = '/orientation-6.jpg'
  const first = await serve(request(src, 800))
  const tag = first.headers.get('etag')
  assert.ok(tag)
  assert.equal(first.headers.get('vary'), 'Accept')
  assert.equal(first.headers.get('cache-control'), 'public, max-age=3600')
  const photo = await images.open(await first.bytes())
  const { width, height } = await photo.metadata()
  assert.deepEqual([width, height], [384, 256])
  const validators = { 'If-None-Match': tag }
  const same = await serve(request(src, 800, validators))
  assert.equal(same.status, 304)
  assert.equal(same.headers.get('etag'), tag)
  assert.equal(same.headers.get('vary'), 'Accept')
  assert.equal(same.body, null)
  for (const [size, type] of [
    [800, 'image/webp'],
    [192, 'image/jpeg'],
  ] as const) {
    const changed = await serve(request(src, size, { ...validators, Accept: type }))
    assert.equal(changed.status, 200)
    assert.equal(changed.headers.get('content-type'), type)
    assert.equal(changed.headers.get('vary'), 'Accept')
    const next = changed.headers.get('etag')
    assert.ok(next && next !== tag)
  }
  const head = await serve(new Request(request(src, 800), { method: 'HEAD' }))
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('etag'), tag)
  assert.equal(head.body, null)
})

test('WebP input and multi-frame PNG are outside this example', async () => {
  const frame = await serve(request('/orientation-1.jpg', 32, { Accept: 'image/webp' }))
  assert.equal(frame.headers.get('content-type'), 'image/webp')
  await writeFile(join(root, 'photo.webp'), await frame.bytes())
  assert.equal((await local(request('/photo.webp'))).status, 415)
  const animation = new URL('../../tests/fixtures/apng/valid/2frame_simple.png', import.meta.url)
  await writeFile(join(root, 'frames.png'), await readFile(animation))
  assert.equal((await local(request('/frames.png'))).status, 413)
})

test('transparent PNG stays PNG unless WebP is requested', async () => {
  const pixels = Uint8Array.of(255, 0, 0, 255, 0, 0, 0, 0)
  const icon = images.fromRaw(pixels, { width: 2, height: 1, format: 'rgba8', alpha: 'straight' })
  await writeFile(join(root, 'icon.png'), await icon.png().toUint8Array())
  for (const format of ['png', 'webp']) {
    const result = await local(request('/icon.png', 64, { Accept: `image/${format}` }))
    assert.equal(result.status, 200)
    assert.equal(result.headers.get('content-type'), `image/${format}`)
    const image = await images.open(await result.bytes())
    const raw = await image.toRaw({ format: 'rgba8' })
    assert.deepEqual([raw.width, raw.height, raw.data[3], raw.data[7]], [2, 1, 255, 0])
  }
})

test('the handler clamps width and rejects invalid queries and remote origins', async () => {
  const photo = images.fromRaw(new Uint8Array(1800 * 9 * 3), {
    width: 1800,
    height: 9,
    format: 'rgb8',
  })
  await writeFile(join(root, 'wide.jpg'), await photo.jpeg().toUint8Array())
  const output = await local(request('/wide.jpg', 2000))
  assert.equal(output.status, 200)
  const meta = await (await images.open(await output.bytes())).metadata()
  assert.deepEqual([meta.width, meta.height], [1600, 8])
  assert.equal((await local(new Request('http://localhost/_image?src=/wide.jpg&w=0'))).status, 400)
  assert.equal((await local(request('https://example.invalid/photo.jpg'))).status, 403)
  assert.equal((await local(request('/missing.jpg'))).status, 404)
})

test('a JPEG header alone passes the probe but fails to decode', async () => {
  const bytes = await readFile(join(samples, 'orientation-6.jpg'))
  const scan = bytes.indexOf(Buffer.from([0xff, 0xda]))
  assert.ok(scan > 0)
  const header = bytes.subarray(0, scan + 2 + bytes.readUInt16BE(scan + 2))
  assert.deepEqual(await photoBackend.probe(header), { width: 384, height: 256, format: 'jpeg' })
  await writeFile(join(root, 'truncated.jpg'), header)
  assert.equal((await local(request('/truncated.jpg'))).status, 415)
  await writeFile(join(root, 'broken.jpg'), 'not a JPEG')
  assert.equal((await local(request('/broken.jpg'))).status, 415)
})

test('source byte and pixel limits reject large inputs before resizing', async () => {
  await writeFile(join(root, 'large.jpg'), new Uint8Array(limits.maxInputBytes + 1))
  assert.equal((await local(request('/large.jpg'))).status, 413)
  const bytes = await readFile(join(samples, 'orientation-1.jpg'))
  const frame = bytes.indexOf(Buffer.from([0xff, 0xc0]))
  assert.ok(frame > 0)
  // A tiny file can declare a large canvas. Alter only this in-memory copy.
  bytes.writeUInt16BE(2001, frame + 5)
  bytes.writeUInt16BE(2000, frame + 7)
  await writeFile(join(root, 'huge.jpg'), bytes)
  assert.equal((await local(request('/huge.jpg'))).status, 413)
})
