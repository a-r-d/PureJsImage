import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary, Uint8ArraySink } from '../src/index.ts'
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
