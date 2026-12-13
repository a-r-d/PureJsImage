import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { pngCodec } from '../src/codec-entries/png.ts'
import { explainImage } from '../src/explain.ts'
import { createImageLibrary, type RawPixels } from '../src/index.ts'
import { circleMask, mask, pixelMask, rawOverlay } from '../src/rgba.ts'

const images = createImageLibrary([])
const rgba = (width: number, height: number, alpha = 255) => {
  const data = Uint8Array.from({ length: width * height * 4 }, (_, i) =>
    i % 4 === 3 ? alpha : (i * 17) % 256,
  )
  return { data, width, height, format: 'rgba8', alpha: 'straight', stride: width * 4 } as const
}

const alphas = (pixels: RawPixels) => Array.from(pixels.data).filter((_, i) => i % 4 === 3)

describe('raw composite layers', () => {
  it('blends clipped padded rows like encoded PNG and snapshots only the supplied samples', async () => {
    const base = rgba(5, 49, 127)
    const stamp = rgba(4, 6, 200)
    const png = new PNG(stamp)
    png.data.set(stamp.data)
    const encoded = PNG.sync.write(png)
    const stride = stamp.stride + 7
    const data = new Uint8Array(stride * stamp.height + 8).fill(251).subarray(8, -7)
    for (let row = 0; row < stamp.height; row++) {
      const start = row * stamp.stride
      data.set(stamp.data.subarray(start, start + stamp.stride), row * stride)
    }
    const overlay = rawOverlay({ ...stamp, data, stride })
    const options = { left: -2, top: 14, opacity: 0.6 }
    const pipeline = images.fromRaw(base.data, base).composite(overlay, options)
    data.fill(0)
    const expected = await createImageLibrary([pngCodec])
      .fromRaw(base.data, base)
      .composite(encoded, options)
      .toRaw()
    expect(await pipeline.toRaw()).toEqual(expected)
    expect(await pipeline.toRaw()).toEqual(expected)
    expect(base.data).toEqual(rgba(5, 49, 127).data)
  })

  it('uses southeast gravity and handles gray and RGB stamps without a decoder', async () => {
    const base = images.fromRaw(new Uint8Array(6), { width: 2, height: 1, format: 'rgb8' })
    const gray = {
      width: 1,
      height: 1,
      format: 'gray8',
      alpha: 'none',
      data: Uint8Array.of(42),
      stride: 1,
    } as const
    const rgb = { ...gray, format: 'rgb8', data: Uint8Array.of(9, 2, 6), stride: 3 } as const
    const output = await base
      .composite(rawOverlay(gray))
      .composite(rawOverlay(rgb), { gravity: 'west' })
      .composite(rawOverlay(rgb), { left: 2 })
      .composite(rawOverlay(rgb), { opacity: 0 })
      .toRaw()
    expect([...output.data]).toEqual([9, 2, 6, 42, 42, 42])
  })

  it('clips alpha and grayscale masks, keeps hidden RGB and never raises existing alpha', async () => {
    const base = rgba(3, 2, 180)
    base.data[3] = 0
    const stamp = rgba(3, 2, 128)
    stamp.data[11] = 255
    const paper = {
      width: 2,
      height: 1,
      stride: 2,
      data: Uint8Array.of(0, 255),
      format: 'gray8',
      alpha: 'none',
    } as const
    const pipeline = images
      .fromRaw(base.data, base)
      .composite(pixelMask(stamp), { left: -1 })
      .composite(pixelMask(paper), { gravity: 'southwest' })
      .composite(pixelMask(stamp), { top: 10 })
    const output = await pipeline.toRaw()
    expect(alphas(output)).toEqual([0, 180, 180, 0, 90, 180])
    for (let i = 0; i < base.data.length; i++) {
      if (i % 4 !== 3) expect(output.data[i]).toBe(base.data[i])
    }
  })

  it('matches the in-place RGB mean and offers a luminance mode that uses mask alpha', async () => {
    const base = rgba(5, 1)
    const stamp = rgba(5, 1)
    stamp.data.set([
      255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 0, 128, 128, 128, 128,
    ])
    const image = images.fromRaw(base.data, base)
    const mean = await image.composite(pixelMask(stamp, { channel: 'mean' })).toRaw()
    const luminance = await image.composite(pixelMask(stamp, { channel: 'luminance' })).toRaw()
    expect(mean).toEqual(mask(base, stamp))
    expect(alphas(mean)).toEqual([85, 85, 85, 255, 128])
    expect(alphas(luminance)).toEqual([130, 220, 70, 0, 64])
  })

  it('matches Jimp 2.3 luminance and alpha on clipped, offset masks in both APIs', async () => {
    const base = rgba(4, 3)
    const input = [255, 255, 255, 192, 32, 64, 128, 0, 0, 120, 160, 255]
    for (const [i, a] of input.entries()) base.data[i * 4 + 3] = a
    const bytes = new Uint8Array(33).fill(77)
    // Two colors on opposite sides of a gray rounding boundary, then transparency and primaries.
    bytes.set([159, 55, 70, 255, 33, 111, 164, 255, 255, 255, 255, 0, 255, 0, 0, 128])
    bytes.set([0, 255, 0, 64, 0, 0, 255, 85, 129, 129, 129, 129, 240, 240, 240, 255], 17)
    const stamp = { ...rgba(4, 2), stride: 17, data: bytes }
    const image = images.fromRaw(base.data, base)
    const layer = pixelMask(stamp, { channel: 'luminance' })
    // Captured from Jimp 2.3.0 mask({ src, x, y }). The installed 1.7 oracle uses RGB means.
    for (const [x, y, expected] of [
      [0, 0, [92, 105, 0, 49, 7, 6, 33, 0, 0, 120, 160, 255]],
      [-1.2, 0.5, [255, 255, 255, 192, 13, 0, 33, 0, 0, 31, 151, 255]],
      [1.7, -1, [255, 255, 55, 18, 32, 64, 128, 0, 0, 120, 160, 255]],
      [-5, -3, input],
    ] as const) {
      const edited = { ...base, data: base.data.slice() }
      expect(mask(edited, stamp, { x, y, channel: 'luminance' })).toBe(edited)
      expect(alphas(edited)).toEqual(expected)
      const result = await image
        .composite(layer, { left: Math.round(x), top: Math.round(y) })
        .toRaw()
      expect(result.data).toEqual(edited.data)
    }
    expect(bytes[16]).toBe(77)
  })

  it('uses only mask alpha on request and rounds gray samples consistently across APIs', async () => {
    const base = rgba(2, 1, 128)
    const stamp = rgba(2, 1, 255)
    stamp.data.set([0, 0, 0, 255, 255, 255, 255, 1])
    const target = { ...base, data: base.data.slice() }
    expect(alphas(mask(target, stamp, { channel: 'alpha' }))).toEqual([128, 1])
    const gray = await images
      .fromRaw(Uint8Array.of(1, 255), { width: 2, height: 1, format: 'gray8' })
      .toRaw()
    for (const channel of ['mean', 'luminance', 'alpha'] as const) {
      const edited = mask({ ...base, data: base.data.slice() }, gray, { channel })
      expect(alphas(edited)).toEqual([channel === 'mean' ? 0 : 1, 128])
      const result = await images
        .fromRaw(base.data, base)
        .composite(pixelMask(gray, { channel }))
        .toRaw()
      expect(result.data).toEqual(edited.data)
    }
    const partial = await images
      .fromRaw(base.data, base)
      .composite(pixelMask(gray, { channel: 'mean' }), { opacity: 0.5 })
      .toRaw()
    expect(alphas(partial)).toEqual([64, 128])
  })

  it('rounds the scaled alpha once at both full and partial opacity', async () => {
    const base = rgba(2, 1, 51)
    base.data[7] = 17
    const image = images.fromRaw(base.data, base)
    const gray = await images
      .fromRaw(Uint8Array.of(105), { width: 1, height: 1, format: 'gray8' })
      .toRaw()
    const result = await image
      .composite(pixelMask(rgba(1, 1, 155)))
      .composite(pixelMask(gray), { left: 1, opacity: 0.5 })
      .toRaw()
    expect(alphas(result)).toEqual([31, 12])
  })

  it('keeps masks on bounded rows and uses the resized dimensions for circle coverage', async () => {
    const base = rgba(96, 64, 120)
    const image = createImageLibrary([pngCodec])
      .fromRaw(base.data, base)
      .resize({ width: 33, height: 33, fit: 'cover', kernel: 'nearest' })
      .composite(circleMask())
      .png()
    const plan = await explainImage(image)
    expect(plan.precision.stages.find((stage) => stage.operation === 'composite')).toMatchObject({
      memoryClass: 'streaming-rows',
      inputWidth: 33,
      inputHeight: 33,
    })
    const { data } = PNG.sync.read(Buffer.from(await image.toUint8Array()))
    const alpha = (x: number, y: number) => data[4 * (33 * y + x) + 3]
    expect(alpha(0, 0)).toBe(0)
    expect(alpha(16, 16)).toBe(120)
    expect(alpha(32, 16)).toBe(120)
    expect(alpha(0, 12)).toBeGreaterThan(0)
    expect(alpha(0, 12)).toBeLessThan(120)
    expect(alpha(32, 20)).toBe(alpha(0, 12))
  })

  it('places a partly visible circle, scales opacity and preserves transparent edges', async () => {
    const base = rgba(3, 1, 200)
    base.data[7] = 0
    const image = images.fromRaw(base.data, base)
    const clipped = await image
      .composite(circleMask({ radius: 1.5 }), { left: -1, top: -1 })
      .toRaw()
    expect(alphas(clipped)).toEqual([200, 0, 0])
    expect(
      alphas(await image.composite(circleMask({ radius: 0 }), { opacity: 0.5 }).toRaw()),
    ).toEqual([100, 0, 100])
    expect(alphas(await image.composite(circleMask(), { opacity: 0 }).toRaw())).toEqual([
      200, 0, 200,
    ])
  })

  it('centers a circle on half pixels and leaves a transparent rim transparent', async () => {
    const base = rgba(4, 3)
    const full = await images.fromRaw(base.data, base).composite(circleMask()).toRaw()
    expect(alphas(full)[0]).toBeGreaterThan(0)
    expect(alphas(full)[0]).toBe(alphas(full)[3])
    base.data[3] = 0
    const transparent = await images.fromRaw(base.data, base).composite(circleMask()).toRaw()
    expect(transparent.data[3]).toBe(0)
  })

  it('requires explicit RGBA on an RGB base and accepts converted pixels', async () => {
    const base = createImageLibrary([pngCodec]).fromRaw(new Uint8Array(3), {
      width: 1,
      height: 1,
      format: 'rgb8',
    })
    for (const layer of [circleMask(), pixelMask(rgba(1, 1, 128))]) {
      await expect(explainImage(base.composite(layer).png())).rejects.toThrow(/convertPixelFormat/)
      await expect(base.composite(layer).toRaw()).rejects.toThrow(/convertPixelFormat/)
    }
    const output = await base
      .convertPixelFormat({ format: 'rgba8', alpha: 1 })
      .composite(pixelMask(rgba(1, 1, 128)))
      .toRaw()
    expect([...output.data]).toEqual([0, 0, 0, 128])
  })

  it('validates row layout, sample depths, placement and input limits before copying', () => {
    const base = images.fromRaw(new Uint8Array(4), {
      width: 1,
      height: 1,
      format: 'rgba8',
      limits: { maxInputBytes: 16, maxDecodedBytes: 16 },
    })
    const pixels = rgba(2, 2)
    const padded = { ...pixels, stride: 9, data: new Uint8Array(17) }
    const invalid = expect.objectContaining({ code: 'INVALID_INPUT' })
    const limited = expect.objectContaining({ code: 'LIMIT_EXCEEDED' })
    for (const layer of [rawOverlay, pixelMask]) {
      expect(() => base.composite(layer(padded))).toThrow(limited)
      expect(() => base.composite(layer(rgba(3, 2)))).toThrow(limited)
      expect(() => base.composite(layer({ ...pixels, stride: 7 }))).toThrow(invalid)
      expect(() => base.composite(layer({ ...pixels, stride: 9 }))).toThrow(invalid)
      expect(() => base.composite(layer({ ...pixels, alpha: 'premultiplied' }))).toThrow(invalid)
      expect(() => base.composite(layer({ ...pixels, sampleBitDepths: [7, 8, 8, 8] }))).toThrow(
        invalid,
      )
      expect(() =>
        base.composite(layer({ ...pixels, sampleBitDepths: new Array<number>(4) })),
      ).toThrow(invalid)
      expect(() => base.composite(layer(pixels), { left: 0.1 })).toThrow(invalid)
    }
    expect(() => base.composite(circleMask(), { opacity: 2 })).toThrow(invalid)
    expect(() => circleMask({ radius: -1 })).toThrow(invalid)
    expect(() => Reflect.apply(pixelMask, undefined, [pixels, { channel: 'red' }])).toThrow(invalid)
    expect(() => Reflect.apply(base.composite, base, [pixels])).toThrow(invalid)
  })
})
