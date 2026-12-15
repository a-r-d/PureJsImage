import { once } from 'node:events'
import { link, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable, Writable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { netpbmCodec } from '../src/codec-entries/netpbm.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { encodeToSize } from '../src/encode-to-size.ts'
import { createImageLibrary, FileSource, Uint8ArraySink } from '../src/index.ts'
import { nodeSink, nodeSource } from '../src/node-streams.ts'
import { responseSource, streamSource, webSink } from '../src/streams.ts'
import { explainVariants, variants } from '../src/variants.ts'

const lib = createImageLibrary([jpegCodec, pngCodec, avifCodec])
const photo = lib.create({ width: 18, height: 12, background: '#4488cc' })
it.each(['inside', 'outside', 'contain', 'cover', 'fill'] as const)(
  'matches Sharp size bounds for %s while preserving legacy dimensions',
  async (fit) => {
    for (const [w, h] of [
      [12, 8],
      [23, 2],
      [11, 20],
      [32, 32],
      [2, 14],
    ] as const) {
      const image = lib.create({ width: w, height: h, background: '#225566' })
      for (const down of [true, false]) {
        const target = { width: 18, height: 12, fit }
        const expected = await sharp({
          create: { width: w, height: h, channels: 4, background: '#225566' },
        })
          .resize({ ...target, withoutReduction: down, withoutEnlargement: !down })
          .raw()
          .toBuffer({ resolveWithObject: true })
        const result = image.resize({
          ...target,
          withoutReduction: down,
          withoutEnlargement: down ? false : 'clamp',
        })
        const box = { width: expected.info.width, height: expected.info.height }
        expect(await result.metadata()).toMatchObject(box)
        expect(await result.toRaw()).toMatchObject(box)
      }
    }
    if (fit === 'cover' || fit === 'fill')
      expect(
        await photo.resize({ width: 54, height: 48, fit, withoutEnlargement: true }).metadata(),
      ).toMatchObject({ width: 54, height: 48 })
    expect(await photo.resize({ width: 12, withoutReduction: true }).metadata()).toMatchObject({
      width: 18,
      height: 12,
    })
  },
)

it('infers the encoder only when requested, respecting explicit encoders and recording bytes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pji-export-'))
  try {
    const dest = join(dir, 'asset.JPG')
    const info = await photo.toFile(dest, { inferFormat: true, resolveWithObject: true })
    const bytes = await readFile(dest)
    expect(info).toEqual({
      width: 18,
      height: 12,
      format: 'jpeg',
      mimeType: 'image/jpeg',
      size: bytes.length,
    })
    expect((await sharp(bytes).metadata()).format).toBe('jpeg')
    expect(await photo.png().toFile(dest, { inferFormat: true })).toBeUndefined()
    expect(await readFile(dest)).toEqual(await photo.png().toBuffer())
    await expect(photo.toFile(join(dir, 'x.zzz'), { inferFormat: true })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
it('writes a Node stream and opens fragmented bytes including page boundaries', async () => {
  const bytes = await photo.png().toBuffer()
  const chunks: Buffer[] = []
  const target = new Writable({
    highWaterMark: 1,
    write(chunk, _enc, cb) {
      setImmediate(() => {
        chunks.push(Buffer.from(chunk))
        cb()
      })
    },
  })
  const info = await photo.png().toSink(nodeSink(target), { resolveWithObject: true })
  expect(target.writableFinished).toBe(true)
  expect(Buffer.concat(chunks)).toEqual(bytes)
  expect(info).toMatchObject({ size: bytes.length, format: 'png' })
  const source = await nodeSource(Readable.from([bytes.subarray(0, 9), bytes.subarray(9)]))
  expect(await (await lib.open(source)).toRaw()).toMatchObject({ width: 18, height: 12 })
  const many = Uint8Array.from({ length: 152000 }, (_, i) => i % 249)
  const input = await nodeSource(Readable.from([many.subarray(0, 349), many.subarray(349)]))
  expect(await input.read(65000, 100000)).toEqual(many.slice(65000))
  expect((await input.read(many.length, 1000)).length).toBe(0)
})
it('processes an HTTP upload and streams the thumbnail into the server response', async () => {
  const server = createServer(async (request, response) => {
    try {
      const upload = await lib.open(await nodeSource(request))
      response.setHeader('Content-Type', 'image/png')
      await upload.resize({ width: 9 }).png().toSink(nodeSink(response))
    } catch (error) {
      if (response.headersSent) response.destroy()
      else response.writeHead(500).end(String(error))
    }
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No HTTP port')
    const result = await fetch(`http://127.0.0.1:${address.port}/thumbnail`, {
      method: 'POST',
      body: Uint8Array.from(await photo.png().toBuffer()),
      signal: AbortSignal.timeout(5000),
    })
    const bytes = Buffer.from(await result.arrayBuffer())
    expect(result.status, result.ok ? undefined : bytes.toString()).toBe(200)
    expect(result.headers.get('content-type')).toBe('image/png')
    expect(await sharp(bytes).metadata()).toMatchObject({ format: 'png', width: 9, height: 6 })
    expect(bytes).toEqual(await photo.resize({ width: 9 }).png().toBuffer())
  } finally {
    server.close()
    server.closeAllConnections()
  }
})

it('propagates write failures and cancels an oversized or stalled stream', async () => {
  const error = new Error('broken target')
  const stream = new WritableStream<Uint8Array>({
    write() {
      throw error
    },
  })
  await expect(photo.png().toSink(webSink(stream))).rejects.toThrow('broken target')
  expect(stream.locked).toBe(false)
  await expect(
    photo.png().toSink(
      nodeSink(
        new Writable({
          write(_chunk, _enc, cb) {
            cb(error)
          },
        }),
      ),
    ),
  ).rejects.toThrow('broken target')
  let cancelled = false
  const pending = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true
    },
  })
  const ac = new AbortController()
  const read = streamSource(pending, { signal: ac.signal })
  ac.abort()
  await expect(read).rejects.toMatchObject({ name: 'AbortError' })
  expect(cancelled).toBe(true)
  expect(pending.locked).toBe(false)
  await expect(responseSource(new Response('12345'), { maxInputBytes: 4 })).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
  await expect(responseSource(new Response('bad', { status: 400 }))).rejects.toMatchObject({
    code: 'INVALID_INPUT',
  })
})
it('shares resized rows across AVIF and PNG and separates incompatible constraints', async () => {
  const sink = new Uint8ArraySink()
  const jobs = {
    a: { width: 10, format: 'avif', options: { quality: 81 }, sink },
    b: { width: 10, format: 'png' },
    c: { width: 10, format: 'png', withoutReduction: true },
  } as const
  const plan = await explainVariants(photo, jobs)
  const out = plan.flatMap((p) => p.outputs)
  expect(out[0]?.resizeGroup).toEqual(out[1]?.resizeGroup)
  expect(out[2]?.width).toBe(18)
  const result = await variants(photo, jobs)
  expect(result.a).toBeUndefined()
  expect(Buffer.from(sink.toUint8Array())).toEqual(
    await photo.resize({ width: 10 }).avif({ quality: 81 }).toUint8Array(),
  )
  expect((await sharp(result.b).metadata()).width).toBe(10)
  expect((await sharp(result.c).metadata()).width).toBe(18)
})

it('waits for a slow Node consumer before the encoder reuses its backing buffer', async () => {
  const values: number[] = []
  const sink = nodeSink(
    new Writable({
      write(chunk, _encoding, callback) {
        setImmediate(() => {
          values.push(chunk[0])
          callback()
        })
      },
    }),
  )
  const bytes = Uint8Array.of(10)
  await sink.write(bytes)
  bytes[0] = 20
  await sink.write(bytes)
  await sink.close()
  expect(values).toEqual([10, 20])
})

it('keeps a destination untouched when a cancelled info request fails before the first write', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pji-cancel-'))
  try {
    const dest = join(dir, 'asset.png')
    await photo.png().toFile(dest)
    const original = await readFile(dest)
    await expect(
      photo.png().toFile(dest, { signal: AbortSignal.abort(), resolveWithObject: true }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(await readFile(dest)).toEqual(original)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('crops original detail instead of downscaling with withoutReduction on cover', async () => {
  const raw = { width: 11, height: 9, channels: 3 } as const
  const data = Buffer.from(
    Uint8Array.from({ length: raw.width * raw.height * 3 }, (_, i) => i % 255),
  )
  const target = { fit: 'cover', width: 5, height: 3, withoutReduction: true } as const
  const image = lib.fromRaw(data, { width: raw.width, height: raw.height, format: 'rgb8' })
  const expected = await sharp(data, { raw }).resize(target).raw().toBuffer()
  expect(Buffer.from((await image.resize(target).toRaw()).data)).toEqual(expected)
})

it('protects the input from direct, hard-linked and symbolic output paths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pji-same-file-'))
  try {
    const file = join(dir, 'upload.png')
    const alias = join(dir, 'alias.png')
    const other = join(dir, 'linked.png')
    await photo.png().toFile(file)
    await link(file, alias)
    await symlink(file, other)
    const bytes = await readFile(file)
    for (const source of [file, await FileSource.open(file)]) {
      const job = (await lib.open(source)).resize({ width: 5 })
      for (const path of [file, alias, other]) {
        await expect(job.toFile(path, { inferFormat: true })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        })
        expect(await readFile(path)).toEqual(bytes)
      }
      const copy = join(dir, 'copy.png')
      await job.toFile(copy, { inferFormat: true })
      expect(await readFile(copy)).toEqual(await job.png().toBuffer())
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('protects both the original and replacement input when a path changes after open', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pji-replaced-upload-'))
  try {
    const file = join(dir, 'upload.png')
    const original = join(dir, 'original.png')
    const next = join(dir, 'new.png')
    const alias = join(dir, 'alias.png')
    const other = join(dir, 'linked.png')
    await photo.png().toFile(file)
    await link(file, original)
    const before = await readFile(original)
    const jobs = [await lib.open(file), await lib.open(await FileSource.open(file))]
    await lib.create({ width: 18, height: 12, background: '#ff0000' }).png().toFile(next)
    const replacement = await readFile(next)
    await rename(next, file)
    await link(file, alias)
    await symlink(file, other)
    for (const job of jobs) {
      for (const path of [file, alias, other, original]) {
        await expect(job.resize({ width: 5 }).png().toFile(path)).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        })
      }
    }
    expect(await readFile(file)).toEqual(replacement)
    expect(await readFile(original)).toEqual(before)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('preserves a queued chunk after the encoder recycles its Buffer', async () => {
  const pass = new PassThrough()
  const collected = new Uint8ArraySink()
  const chunks: Uint8Array[] = []
  const web = new WritableStream<Uint8Array>({
    write(chunk) {
      chunks.push(chunk)
    },
  })
  for (const target of [nodeSink(pass), collected, webSink(web)]) {
    const bytes = Buffer.from([7])
    await target.write(bytes)
    bytes[0] = 42
    await target.close()
  }
  expect(pass.read()).toEqual(Buffer.from([7]))
  expect(collected.toUint8Array()).toEqual(Uint8Array.of(7))
  expect(chunks).toEqual([Uint8Array.of(7)])
})

it('rejects a replacement upload when a render needs more than the cached header', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pji-replaced-source-'))
  try {
    const path = join(dir, 'upload.ppm')
    const next = join(dir, 'replacement.ppm')
    const header = Buffer.from('P6\n512 512\n255\n')
    const ppm = (value: number) => Buffer.concat([header, Buffer.alloc(512 * 512 * 3, value)])
    await writeFile(path, ppm(0))
    await writeFile(next, ppm(255))
    const source = await FileSource.open(path)
    const images = createImageLibrary([netpbmCodec])
    const jobs = [await images.open(path), await images.open(source)]
    await rename(next, path)
    for (const job of jobs) {
      await expect(job.toRaw()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    await expect(source.read(0, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('keeps queued duplex output readable after either signal is cancelled following success', async () => {
  const pass = new PassThrough()
  const adapter = new AbortController()
  const job = new AbortController()
  await photo.png().toSink(nodeSink(pass, { signal: adapter.signal }), { signal: job.signal })
  job.abort()
  adapter.abort()
  expect(await buffer(pass)).toEqual(await photo.png().toBuffer())
})

it('still interrupts a blocked duplex writer before writable completion', async () => {
  const pass = new PassThrough({ highWaterMark: 1 })
  const ac = new AbortController()
  pass.once('readable', () => ac.abort())
  await expect(photo.png().toSink(nodeSink(pass), { signal: ac.signal })).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(pass.destroyed).toBe(true)
})

it('releases a directly used Web sink on cancellation during and between writes', async () => {
  for (const blocked of [false, true]) {
    const ac = new AbortController()
    const stream = new WritableStream<Uint8Array>({
      write() {
        if (blocked) {
          ac.abort()
          return new Promise<void>(() => {})
        }
      },
    })
    const sink = webSink(stream, { signal: ac.signal })
    const write = sink.write(Uint8Array.of(1))
    if (blocked) await expect(write).rejects.toMatchObject({ name: 'AbortError' })
    else {
      await write
      ac.abort()
      await expect(sink.close()).rejects.toMatchObject({ name: 'AbortError' })
    }
    expect(stream.locked).toBe(false)
  }
})

it('releases a Web sink if cancellation interrupts cleanup after a pipeline failure', async () => {
  const ac = new AbortController()
  const started = Promise.withResolvers<unknown>()
  const stream = new WritableStream<Uint8Array>({
    abort(reason) {
      started.resolve(reason)
      return new Promise<void>(() => {})
    },
  })
  const output = photo
    .crop({ x: 18, y: 0, width: 1, height: 1 })
    .png()
    .toSink(webSink(stream), { signal: ac.signal })
  const failure = await started.promise
  expect(failure).toMatchObject({ code: 'INVALID_INPUT' })
  ac.abort()
  await expect(output).rejects.toBe(failure)
  expect(stream.locked).toBe(false)
})

it('rejects a split stream immediately and leaves its other reader usable', async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(Uint8Array.of(1, 2, 3))
    },
  })
  const [first, second] = stream.tee()
  try {
    await expect(streamSource(first, { maxInputBytes: 2 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    expect(first.locked).toBe(false)
    const reader = second.getReader()
    expect((await reader.read()).value).toEqual(Uint8Array.of(1, 2, 3))
    reader.releaseLock()
  } finally {
    await second.cancel()
  }
})

it('cancels stalled writes through the pipeline signal and releases the stream', async () => {
  for (const phase of ['write', 'close'] as const) {
    const ac = new AbortController()
    const web = new WritableStream<Uint8Array>({
      [phase]() {
        ac.abort(new Error('upload cancelled'))
        return new Promise<void>(() => {})
      },
    })
    await expect(
      photo.png().toSink(webSink(web), { signal: ac.signal, resolveWithObject: true }),
    ).rejects.toThrow('upload cancelled')
    expect(web.locked).toBe(false)
  }
  const ac = new AbortController()
  const node = new Writable({
    write() {
      ac.abort()
    },
  })
  await expect(photo.png().toSink(nodeSink(node), { signal: ac.signal })).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(node.destroyed).toBe(true)
})

it('keeps operation tags private and rejects missing layer inputs before rendering', async () => {
  const request = { type: 'thumbnail', width: 7 }
  expect((await photo.resize(request).toRaw()).width).toBe(7)
  expect((await photo.crop({ ...request, x: 0, y: 0, height: 3 }).toRaw()).width).toBe(7)
  expect(() => Reflect.apply(photo.crop, photo, [{ x: 0, width: 1, height: 2 }])).toThrow(/crop y/i)
  expect(() =>
    Reflect.apply(photo.resize, photo, [{ width: 1, height: 2, fit: 'invalid' }]),
  ).toThrow(/resize fit/i)
  expect(() => photo.composite(new Array(2))).toThrow(/overlay input/i)
})

it.each([false, true])(
  'keeps full JPEG detail for cover without reduction, progressive=%s',
  async (progressive) => {
    const input = await sharp({
      create: { width: 128, height: 128, channels: 3, background: 'black' },
    })
      .composite([
        { input: { create: { width: 32, height: 32, channels: 3, background: 'white' } } },
      ])
      .jpeg({ quality: 100, progressive })
      .toBuffer()
    const image = await lib.open(input)
    const options = { width: 16, height: 16, fit: 'cover', withoutReduction: true } as const
    const expected = await image.crop({ x: 56, y: 56, width: 16, height: 16 }).png().toBuffer()
    const files = await variants(image, {
      crop: { ...options, format: 'png' },
      thumb: { width: 16, format: 'png' },
    })
    expect(files.thumb).toEqual(await image.resize({ width: 16 }).png().toBuffer())
    expect(files.thumb).not.toEqual(expected)
    expect(await image.resize(options).png().toBuffer()).toEqual(expected)
    expect(files.crop).toEqual(expected)
  },
)

it.each([
  ['variants', 'node'],
  ['variants', 'web'],
  ['encodeToSize', 'node'],
  ['encodeToSize', 'web'],
] as const)('cancels a blocked %s %s writer via the operation signal', async (operation, kind) => {
  const ac = new AbortController()
  const node = new Writable({
    write() {
      ac.abort()
    },
  })
  const web = new WritableStream<Uint8Array>({
    write() {
      ac.abort()
      return new Promise<void>(() => {})
    },
  })
  const sink = kind === 'node' ? nodeSink(node) : webSink(web)
  const writing =
    operation === 'variants'
      ? variants(photo, { preview: { width: 9, format: 'png', sink } }, { signal: ac.signal })
      : encodeToSize(photo.jpeg(), { maxBytes: 4096, sink, signal: ac.signal })
  await expect(writing).rejects.toMatchObject({ name: 'AbortError' })
  if (kind === 'node') expect(node.destroyed).toBe(true)
  else expect(web.locked).toBe(false)
})
