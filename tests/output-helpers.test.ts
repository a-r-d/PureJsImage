import sharp from 'sharp'
import { expect, it } from 'vitest'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { gifCodec } from '../src/codec-entries/gif.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { jpegxlCodec } from '../src/codec-entries/jpegxl.ts'
import { netpbmCodec } from '../src/codec-entries/netpbm.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { qoiCodec } from '../src/codec-entries/qoi.ts'
import { webpCodec } from '../src/codec-entries/webp.ts'
import { explainImage } from '../src/explain.ts'
import { createImageLibrary, type ImageCodec, type ImageOutputInfo } from '../src/index.ts'
import { toBase64, toDataURL } from '../src/output.ts'
import { Uint8ArraySink } from '../src/sink.ts'

const images = createImageLibrary([pngCodec, jpegCodec, qoiCodec])
const rgba = images.fromRaw(Uint8Array.of(255, 13, 99, 0, 0, 170, 255, 128, 10, 20, 30, 255), {
  width: 3,
  height: 1,
  format: 'rgba8',
})
const rgb = images.fromRaw(Uint8Array.of(5, 10, 20, 255, 0, 7), {
  width: 2,
  height: 1,
  format: 'rgb8',
})
it('adds missing coverage without replacing existing alpha, then discards or flattens it explicitly', async () => {
  expect(await rgba.ensureAlpha(0.25).toRaw()).toEqual(await rgba.toRaw())
  expect([...(await rgb.ensureAlpha(0.25).toRaw()).data]).toEqual([5, 10, 20, 64, 255, 0, 7, 64])
  expect([...(await rgba.removeAlpha().toRaw()).data]).toEqual([
    255, 13, 99, 0, 170, 255, 10, 20, 30,
  ])
  expect(await rgb.flatten().toRaw()).toEqual(await rgb.toRaw())
  const data = await rgba.flatten({ background: '#ffffff' }).toRaw()
  expect([...data.data]).toEqual([255, 255, 255, 127, 212, 255, 10, 20, 30])
  expect([...(await rgba.flatten().toRaw()).data]).toEqual([0, 0, 0, 0, 85, 128, 10, 20, 30])
  const gray = images.fromRaw(Uint8Array.of(71), { width: 1, height: 1, format: 'gray8' })
  expect([...(await gray.ensureAlpha().toRaw()).data]).toEqual([71, 71, 71, 255])
  expect([...(await gray.extractChannel(0).toRaw()).data]).toEqual([71])
})

it('plans channels introduced by arbitrary rotation before channel extraction', async () => {
  const rotated = rgb.rotate(45)
  const raw = await rotated.toRaw()
  expect(raw.format).toBe('rgba8')
  expect((await explainImage(rotated.png())).precision.outputFormat).toBe('rgba8')
  expect(await rotated.metadata()).toMatchObject({ channels: 4, hasAlpha: true })
  expect((await rotated.extractChannel('alpha').toRaw()).data).toEqual(
    raw.data.filter((_, i) => i % 4 === 3),
  )
  const gray = images.fromRaw(Uint8Array.of(71), { width: 1, height: 1, format: 'gray8' })
  const opaque = gray.rotate(45, { background: '#ffffff' })
  expect(await opaque.metadata()).toMatchObject({ channels: 3, hasAlpha: false, colorSpace: 'rgb' })
  expect((await opaque.extractChannel('blue').toRaw()).format).toBe('gray8')
  await expect(opaque.extractChannel('alpha').toRaw()).rejects.toThrow()
  expect(await gray.rotate(90).metadata()).toMatchObject({ channels: 1, hasAlpha: false })
})

it.each(['gif', 'webp', 'avif'] as const)(
  'accounts for the opaque RGBA canvas of a decoded %s during rotation and padding',
  async (format) => {
    const lib = createImageLibrary([gifCodec, webpCodec, avifCodec, pngCodec])
    const input = lib.fromRaw(new Uint8Array(48), { width: 4, height: 4, format: 'rgb8' })
    const image = await lib.open(await input[format]().toBuffer())
    expect((await image.metadata()).hasAlpha).toBe(false)
    const options = { background: '#ffffff' } as const
    const job = image.rotate(45, options).png({ palette: false })
    expect(await job.metadata()).toMatchObject({ channels: 4, hasAlpha: true })
    expect((await (await lib.open(await job.toBuffer())).metadata()).hasAlpha).toBe(true)
    const stripped = image.removeAlpha().rotate(45, options)
    expect(await stripped.metadata()).toMatchObject({ channels: 3, hasAlpha: false })
    expect((await stripped.toRaw()).format).toBe('rgb8')
    const padding = { ...options, width: 4, height: 6, fit: 'contain' } as const
    const padded = image.resize(padding)
    expect(await padded.metadata()).toMatchObject({ channels: 4, hasAlpha: true })
    expect((await padded.toRaw()).format).toBe('rgba8')
    expect(await image.removeAlpha().resize(padding).metadata()).toMatchObject({
      channels: 3,
      hasAlpha: false,
    })
  },
)

it.each(['red', 'green', 'blue', 'alpha'] as const)(
  'extracts %s by index or name from padded RGBA rows like Sharp',
  async (channel) => {
    const width = 3,
      height = 27,
      stride = width * 4 + 3
    const padded = Uint8Array.from({ length: stride * height }, (_, i) => (i * 39) % 256)
    const source = padded.slice()
    const photo = images.fromRaw(padded, {
      width,
      height,
      stride,
      format: 'rgba8',
      ownership: 'borrow',
    })
    const selected = photo.extractChannel(channel)
    const expected = await sharp(
      padded.filter((_, i) => i % stride < width * 4),
      { raw: { width, height, channels: 4 } },
    )
      .extractChannel(channel)
      .raw()
      .toBuffer()
    const output = await selected.toRaw()
    expect(output.format).toBe('gray8')
    expect(Buffer.from(output.data)).toEqual(expected)
    const index = { red: 0, green: 1, blue: 2, alpha: 3 } as const
    expect(await photo.extractChannel(index[channel]).toRaw()).toEqual(output)
    expect(await selected.metadata()).toMatchObject({ channels: 1, hasAlpha: false })
    expect((await explainImage(selected.png())).precision.stages).toContainEqual(
      expect.objectContaining({ operation: 'extractChannel', memoryClass: 'streaming-rows' }),
    )
    expect(padded).toEqual(source)
  },
)

it('returns actual encoded information only on request, including JPEG alpha removal', async () => {
  for (const image of [
    rgba.png(),
    rgba.jpeg(),
    rgba.extractChannel('alpha').png(),
    rgb.ensureAlpha().png(),
    rgba.resize({ width: 6, height: 2 }).jpeg(),
  ]) {
    const bare: Uint8Array = await image.toBuffer()
    const disabled: Uint8Array = await image.toBuffer({ resolveWithObject: false })
    const { data, info } = await image.toBuffer({ resolveWithObject: true })
    const typed: ImageOutputInfo = info
    expect(Buffer.isBuffer(data)).toBe(true)
    expect(data).toEqual(bare)
    expect(data).toEqual(disabled)
    const reference = await sharp(data).metadata()
    expect(typed).toEqual({
      format: reference.format,
      width: reference.width,
      height: reference.height,
      channels: reference.channels,
      mimeType: `image/${reference.format}`,
      size: data.length,
    })
  }
  const photo = await images.open(await rgba.png().toUint8Array())
  expect((await photo.toBuffer({ resolveWithObject: true })).info.format).toBe('png')
  const qoi = rgba.qoi()
  expect(qoi.outputMimeType).toBe('image/qoi')
  expect((await qoi.toBlob()).type).toBe('image/qoi')
  expect((await qoi.toBuffer({ resolveWithObject: true })).info.format).toBe('qoi')
})

it('writes Base64 and data URLs across unaligned encoder chunks with no extra encoding pass', async () => {
  const data = Uint8Array.from({ length: 30007 }, (_, i) => (i * 57) % 256)
  let encodes = 0
  const codec: ImageCodec = {
    format: 'chunks',
    mimeTypes: ['image/x-chunks'],
    minimumBytes: 1,
    detect: () => true,
    metadata: async () => ({
      width: 1,
      height: 1,
      format: 'chunks',
      hasAlpha: false,
      mimeType: 'image/x-chunks',
    }),
    createDecoder: async () => ({
      width: 1,
      height: 1,
      pixelFormat: 'gray8',
      capabilities: {
        sequential: true,
        scaledDecode: false,
        regionDecode: false,
        progressive: false,
      },
      async *decode() {
        yield {
          width: 1,
          height: 1,
          x: 0,
          y: 0,
          format: 'gray8',
          stride: 1,
          data: Uint8Array.of(1),
        }
      },
    }),
    encoderPixelFormats: ['gray8'],
    createEncoder: async (sink) => ({
      async write() {
        encodes++
        for (const [a, b] of [
          [0, 1],
          [1, 3],
          [3, 10000],
          [10000, 10002],
          [10002, data.length],
        ])
          await sink.write(data.subarray(a, b))
      },
      async finish() {},
    }),
  }
  const photo = await createImageLibrary([codec]).open(Uint8Array.of(1))
  const expected = Buffer.from(data).toString('base64')
  expect(await toBase64(photo)).toBe(expected)
  expect(encodes).toBe(1)
  expect(await toDataURL(photo)).toBe(`data:image/x-chunks;base64,${expected}`)
  expect(encodes).toBe(2)
  for (const image of [rgb.png(), rgba.jpeg(), rgb.qoi()]) {
    const content = Buffer.from(await image.toUint8Array()).toString('base64')
    expect(await toBase64(image)).toBe(content)
    expect(await toDataURL(image)).toBe(`data:${image.outputMimeType};base64,${content}`)
  }
})

it('validates alpha and channel options, precision and cancellation', async () => {
  const error = { code: 'UNSUPPORTED_OPERATION' }
  const signal = AbortSignal.abort()
  for (const op of [
    () => rgb.ensureAlpha(-1),
    () => rgb.ensureAlpha(NaN),
    () => rgb.ensureAlpha(2),
    () => rgb.flatten({ background: '#fff' }),
  ])
    expect(op).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
  await expect(rgb.extractChannel('alpha').toRaw()).rejects.toMatchObject(error)
  await expect(explainImage(rgb.extractChannel(3).png())).rejects.toMatchObject(error)
  const native = images.fromRaw(Uint16Array.of(12), { width: 1, height: 1, format: 'gray16' })
  for (const image of [
    native.removeAlpha(),
    native.flatten(),
    native.ensureAlpha(),
    native.extractChannel(0),
  ])
    await expect(image.toRaw()).rejects.toMatchObject(error)
  await expect(toDataURL(rgb.png(), { signal })).rejects.toMatchObject({ name: 'AbortError' })
  await expect(rgb.jpeg().toBuffer({ signal, resolveWithObject: true })).rejects.toMatchObject({
    name: 'AbortError',
  })
})

it('caps alpha conversion blocks even when the decoder yields one full padded frame', async () => {
  const width = 257,
    height = 320,
    stride = width * 4 + 13
  const input = Uint8Array.from({ length: height * stride }, (_, i) => i % 256)
  let written = 0,
    released = 0,
    largest = 0
  const codec: ImageCodec = {
    format: 'test',
    mimeTypes: ['image/x-test'],
    minimumBytes: 1,
    detect: () => true,
    metadata: async () => ({
      width,
      height,
      format: 'test',
      mimeType: 'image/x-test',
      hasAlpha: true,
    }),
    createDecoder: async () => ({
      width,
      height,
      pixelFormat: 'rgba8',
      capabilities: {
        sequential: true,
        regionDecode: false,
        scaledDecode: false,
        progressive: false,
      },
      async *decode() {
        yield {
          x: 0,
          y: 0,
          width,
          height,
          stride,
          format: 'rgba8',
          data: input,
          release() {
            released++
          },
        }
      },
    }),
    encoderPixelFormats: ['rgb8'],
    createEncoder: async () => ({
      async write(block) {
        expect(block.y).toBe(written)
        largest = Math.max(largest, block.data.buffer.byteLength)
        for (let row = 0; row < block.height; row++) {
          const start = written * stride
          const expected = Math.round(
            (Number(input[start]) * Number(input[start + 3]) +
              255 * (255 - Number(input[start + 3]))) /
              255,
          )
          if (block.data[row * block.stride] !== expected)
            throw new Error('Incorrect row after conversion')
          written++
        }
      },
      async finish() {},
    }),
  }
  const photo = await createImageLibrary([codec]).open(Uint8Array.of(1))
  const flattened = photo.flatten({ background: '#ffffff' })
  await flattened.toBuffer()
  expect(released).toBe(1)
  expect(written).toBe(height)
  expect(largest).toBeLessThanOrEqual(65536)
  const original = photo.convertPixelFormat({
    format: 'rgb8',
    alphaRemoval: { mode: 'background', background: '#ffffff' },
  })
  expect(
    Buffer.from((await flattened.toRaw()).data).equals(Buffer.from((await original.toRaw()).data)),
  ).toBe(true)
  expect(released).toBe(3)
})

it('respects JPEG XL encoder limits and mode through the generic API', async () => {
  const image = createImageLibrary([jpegxlCodec]).create({
    width: 8,
    height: 8,
    background: '#445566',
  })
  expect(() => image.encode('jpegxl', { maxWorkingBytes: 0 })).toThrow(/maxWorkingBytes/)
  expect(() => image.encode('jpegxl', { mode: 'lossy', distance: 30 })).toThrow(/distance/)
  await expect(image.encode('jpegxl', { maxOutputBytes: 1 }).toBuffer()).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
  const settings = { mode: 'lossy', distance: 1.1, effort: 3 } as const
  const job = image.encode('jpegxl', settings)
  expect((await job.metadata()).lossless).toBe(false)
  expect(await job.toBuffer()).toEqual(await image.jpegxl(settings).toBuffer())
})

it('reports the selected Netpbm subtype consistently in every output adapter', async () => {
  const image = createImageLibrary([netpbmCodec]).create({ width: 2, height: 2 })
  for (const [job, subtype, bitDepth] of [
    [image.grayscale().pbm(), 'bitmap', 1],
    [image.grayscale().pgm({ bitDepth: 16 }), 'graymap', 16],
    [image.removeAlpha().ppm(), 'pixmap', 8],
    [image.pam(), 'arbitrarymap', 8],
    [
      createImageLibrary([netpbmCodec])
        .fromRaw(new Float32Array(12), { width: 2, height: 2, format: 'rgbf32' })
        .pfm(),
      'floatmap',
      32,
    ],
  ] as const) {
    const mimeType = `image/x-portable-${subtype}`
    expect(await job.metadata()).toMatchObject({ mimeType, bitDepth })
    expect((await job.toBuffer({ resolveWithObject: true })).info.mimeType).toBe(mimeType)
    expect((await job.toSink(new Uint8ArraySink(), { resolveWithObject: true })).mimeType).toBe(
      mimeType,
    )
    expect((await job.toBlob()).type).toBe(mimeType)
    expect((await toDataURL(job)).startsWith(`data:${mimeType};base64,`)).toBe(true)
  }
})

it('snapshots Buffer-backed lookup tables and reports RGB after dropping alpha for JPEG', async () => {
  const lut = Buffer.alloc(256, 77)
  const job = rgba.grayscale().lut({ format: 'gray8', table: lut })
  lut.fill(0)
  expect([...(await job.toRaw()).data]).toEqual([77, 77, 77])
  expect(await rgba.jpeg().metadata()).toMatchObject({ hasAlpha: false, channels: 3 })
})
