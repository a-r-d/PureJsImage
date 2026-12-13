import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { POST } from '../examples/image-endpoints/app/api/thumbnail/route.ts'
import { thumbnail } from '../examples/image-endpoints/thumbnail.ts'
import worker from '../examples/image-endpoints/worker.ts'

const url = 'https://example.com/api/thumbnail'

function upload(body: Uint8Array<ArrayBuffer>, type = 'image/jpeg') {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': type, 'Content-Length': String(body.length) },
    body,
  })
}

describe('JPEG thumbnail endpoints', () => {
  it('returns the same decodable thumbnail through both Web Request entry points', async () => {
    const sample = await readFile('docs-astro/public/assets/readme/whole-slide-viewer.jpg')
    const next = await POST(upload(sample))
    const edge = await worker.fetch(upload(sample))
    for (const response of [next, edge]) {
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('image/jpeg')
      expect(response.headers.get('cache-control')).toBe('no-store')
    }
    const bytes = Buffer.from(await next.arrayBuffer())
    expect(bytes.equals(Buffer.from(await edge.arrayBuffer()))).toBe(true)
    const preview = sharp(bytes)
    expect(await preview.metadata()).toMatchObject({ format: 'jpeg', width: 320, height: 197 })
    expect(await preview.raw().toBuffer()).toHaveLength(320 * 197 * 3)
  })

  it('accepts a split upload without a length, rotates it and avoids enlarging it', async () => {
    const photo = await sharp({
      create: { width: 80, height: 40, channels: 3, background: 'navy' },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()
    async function* chunks() {
      yield photo.subarray(0, 3)
      yield photo.subarray(3)
    }
    const response = await thumbnail('image/jpeg', null, chunks())
    const output = await sharp(await response.arrayBuffer()).metadata()
    expect(output).toMatchObject({ width: 40, height: 80 })
    expect(output.exif).toBeUndefined()
  })

  it('rejects oversized declarations before reading and stops when a chunk exceeds the cap', async () => {
    let reads = 0
    async function* chunks() {
      reads++
      yield new Uint8Array(2_000_000)
      reads++
      yield new Uint8Array(1)
      reads++
      yield new Uint8Array(1)
    }
    expect((await thumbnail('image/jpeg', '2000001', chunks())).status).toBe(413)
    expect(reads).toBe(0)
    expect((await thumbnail('image/jpeg', null, chunks())).status).toBe(413)
    expect(reads).toBe(2)
  })

  it('rejects malformed, empty, incomplete and underreported uploads', async () => {
    async function* chunks() {
      yield new Uint8Array(8)
    }
    for (const length of ['-1', '0', '7', '9']) {
      expect((await thumbnail('image/jpeg', length, chunks())).status).toBe(400)
    }
    expect((await thumbnail('image/jpeg', null, null)).status).toBe(400)
    expect((await POST(upload(new Uint8Array(8)))).status).toBe(422)
    expect((await POST(upload(new Uint8Array(8), 'multipart/form-data'))).status).toBe(415)
  })

  it('reports an interrupted upload after the last byte and hides the cause', async () => {
    const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } })
      .jpeg()
      .toBuffer()
    async function* interruptedBytes() {
      yield jpeg
      throw new Error('private upload ID')
    }
    async function* interruptedWithLength() {
      yield jpeg
      throw new Error('private upload ID')
    }

    for (const response of [
      await thumbnail('image/jpeg', null, interruptedBytes()),
      await thumbnail('image/jpeg', String(jpeg.length), interruptedWithLength()),
    ]) {
      expect(response.status).toBe(400)
      expect(await response.text()).toBe('Upload interrupted')
    }
  })

  it('rejects a small file whose dimensions exceed the pixel limit', async () => {
    const jpeg = await sharp({
      create: { width: 2001, height: 2000, channels: 3, background: 'blue' },
    })
      .jpeg()
      .toBuffer()
    expect(jpeg.length).toBeLessThan(2_000_000)
    expect((await POST(upload(jpeg))).status).toBe(413)
  })

  it('restricts the Worker to the thumbnail path and HTTP POST', async () => {
    expect((await worker.fetch(new Request('https://example.com/'))).status).toBe(404)
    const get = await worker.fetch(new Request(url))
    expect(get.status).toBe(405)
    expect(get.headers.get('allow')).toBe('POST')
  })
})
