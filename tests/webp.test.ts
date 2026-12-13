import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { webpCodec } from '../src/codecs/webp.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'
import { channelSwappingRgbProfile } from './icc-fixtures.ts'
import { Image } from './image-library.ts'

const lossless = Buffer.from(
  'UklGRlIAAABXRUJQVlA4TEUAAAAvAAEwEM1lRP9jASSE//eVGOj+p7SBmbZtWv7ge20WEBT6P5pAIMUrLFBOQCqev1xBHf/xH//xH//xH//xH//xH/+9cAAA',
  'base64',
)

const lossy = Buffer.from(
  'UklGRqQAAABXRUJQVlA4IJgAAABwBACdASogABgAPmUmj0WkIiEb/VQAQAZEs4BmwkBKSJFI4AHVyHQgWMclgAD+/qV1+gM5jXoqf8T/xA/L7f0lia3y/8Hn4WHFIQuFlP1xw1tSDx+ucwX+ndmTYQ35mZkrIBYOX9PWp0ByLB1fAb9EWwcebp60J6lOM+Wjvcp762MmOBNj6axIrCC/NsuuSyHsh32LLNAAAA==',
  'base64',
)

const lossyRawAlpha = Buffer.from(
  'UklGRmYAAABXRUJQVlA4WAoAAAAQAAAAAgAAAQAAQUxQSAcAAAAA/4AATv8BAFZQOCA4AAAAEAIAnQEqAwACAAFAJiWUAnR/BMAAKUaZkAD+yr/6pU1fOecZv5EGOg0FHVOrS4M187wOHiAAAAA=',
  'base64',
)

const lossyCompressedAlpha = Buffer.from(
  'UklGRsgAAABXRUJQVlA4WAoAAAAQAAAAPwAAPwAAQUxQSBAAAAABB1DAiAgACeH/ey2i/6kfVlA4IJIAAAAwBgCdASpAAEAAPm00l0ikIqIhIgmYgA2JZAE6ArzN5/IPxu4acwC//QDp+1KOZWVPach092wtfongAP7xWZpw6//0J3nye3//EY/EY+4pvnvKojdAwTZYvEo/+gJaGj8ZSA79NGRrSRc/PGbnlE04a9o8+uYPyDCV3HzloG7n+Ow52b6e/ubSnudgAKe9fAAAAA==',
  'base64',
)

const uint32LittleEndian = (data: Uint8Array, offset: number): number =>
  new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(offset, true)

const writeUint32LittleEndian = (data: Uint8Array, offset: number, value: number): void => {
  new DataView(data.buffer, data.byteOffset, data.byteLength).setUint32(offset, value, true)
}

const webpChunkOffset = (data: Uint8Array, type: string): number => {
  for (let offset = 12; offset + 8 <= data.byteLength; ) {
    if (Buffer.from(data.subarray(offset, offset + 4)).toString('ascii') === type) return offset
    const length = uint32LittleEndian(data, offset + 4)
    offset += 8 + length + (length & 1)
  }
  throw new Error(`Generated WebP did not contain a ${type} chunk`)
}

const riffChunk = (type: string, payload: Uint8Array, padding = 0): Uint8Array => {
  if (type.length !== 4) throw new Error('RIFF chunk type must contain four characters')
  const output = new Uint8Array(8 + payload.byteLength + (payload.byteLength & 1))
  output.set(Buffer.from(type, 'ascii'))
  writeUint32LittleEndian(output, 4, payload.byteLength)
  output.set(payload, 8)
  if ((payload.byteLength & 1) !== 0) output[output.byteLength - 1] = padding
  return output
}

const insertRiffBytes = (input: Uint8Array, offset: number, inserted: Uint8Array): Uint8Array => {
  const output = new Uint8Array(input.byteLength + inserted.byteLength)
  output.set(input.subarray(0, offset))
  output.set(inserted, offset)
  output.set(input.subarray(offset), offset + inserted.byteLength)
  writeUint32LittleEndian(output, 4, uint32LittleEndian(input, 4) + inserted.byteLength)
  return output
}

const withIccProfile = (input: Uint8Array, profile: Uint8Array): Uint8Array => {
  const image = webpChunkOffset(input, 'VP8L')
  const payload = image + 8
  const bits = uint32LittleEndian(input, payload + 1)
  const width = (bits & 0x3fff) + 1
  const height = ((bits >>> 14) & 0x3fff) + 1
  const extended = new Uint8Array(10)
  extended[0] = 0x20
  const writeUint24 = (offset: number, value: number): void => {
    extended[offset] = value & 255
    extended[offset + 1] = (value >>> 8) & 255
    extended[offset + 2] = (value >>> 16) & 255
  }
  writeUint24(4, width - 1)
  writeUint24(7, height - 1)
  const chunks = new Uint8Array(
    riffChunk('VP8X', extended).byteLength + riffChunk('ICCP', profile).byteLength,
  )
  const extendedChunk = riffChunk('VP8X', extended)
  chunks.set(extendedChunk)
  chunks.set(riffChunk('ICCP', profile), extendedChunk.byteLength)
  return insertRiffBytes(input, 12, chunks)
}

const removeRiffBytes = (input: Uint8Array, offset: number, length: number): Uint8Array => {
  const output = new Uint8Array(input.byteLength - length)
  output.set(input.subarray(0, offset))
  output.set(input.subarray(offset + length), offset)
  writeUint32LittleEndian(output, 4, uint32LittleEndian(input, 4) - length)
  return output
}

const withRawAlphaFilter = (filter: 1 | 2 | 3, residuals: readonly number[]): Buffer => {
  const output = Buffer.from(lossyRawAlpha)
  const alphaOffset = output.indexOf('ALPH') + 8
  output[alphaOffset] = filter << 2
  output.set(residuals, alphaOffset + 1)
  return output
}

const expectPixelClose = (
  image: InstanceType<typeof PNG>,
  x: number,
  y: number,
  expected: readonly [number, number, number],
): void => {
  const offset = (y * image.width + x) * 4
  for (let channel = 0; channel < 3; channel += 1) {
    expect(
      Math.abs((image.data[offset + channel] ?? 0) - (expected[channel] ?? 0)),
    ).toBeLessThanOrEqual(18)
  }
}

describe('WebP codec', () => {
  // Both 3x2 fixtures use a constant spatial map selecting group 1. Each of
  // groups 0 and 1 has a two-symbol green tree, with four singleton trees.
  it.each([
    ['VP8L', 'UklGRioAAABXRUJQVlA4TB4AAAAvAkAAAIQGFKAA/S/AVWQ6UIT+F+AqMh0oQv8LUAE='],
    [
      'compressed ALPH',
      'UklGRngAAABXRUJQVlA4WAoAAAAQAAAAAgAAAQAAQUxQSBoAAAABhAYUoAD9L8BVZDpQhP4X4CoyHShC/wtQAVZQOCA4AAAAEAIAnQEqAwACAAFAJiWUAnR/BMAAKUaZkAD+yr/6pU1fOecZv5EGOg0FHVOrS4M187wOHiAAAAA=',
    ],
  ])(
    'budgets the spatial map and all %s Huffman groups before decoding pixels',
    async (_, data) => {
      const input = Buffer.from(data, 'base64')
      // One group for the map, two for the pixels, and two 2-entry Uint16 lookups.
      const required = 3 * 2048 + 2 * 4
      const allowed = await Image.open(input, { limits: { maxWebpHuffmanBytes: required } })
      const expected = await sharp(input).ensureAlpha().raw().toBuffer()
      expect(Buffer.from((await allowed.toRaw()).data)).toEqual(expected)

      const blocked = await Image.open(input, { limits: { maxWebpHuffmanBytes: required - 1 } })
      await expect(blocked.metadata()).resolves.toMatchObject({ width: 3, height: 2 })
      await expect(blocked.toRaw()).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
        message: expect.stringContaining('maxWebpHuffmanBytes'),
      })
    },
  )

  it('rejects an oversized group count before trying to read missing group data', async () => {
    // Spatial map with group 4095, followed by no group data.
    const input = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAkAAAIT+96EA/S8AAA==', 'base64')
    // Direct codec users may supply their own limits without the new field.
    const { maxWebpHuffmanBytes, ...limits } = defaultImageLimits
    expect(maxWebpHuffmanBytes).toBe(8 * 1024 * 1024)
    const decoder = await webpCodec.createDecoder?.(new MemorySource(input), limits)
    if (!decoder) throw new Error('WebP decoder is unavailable')
    await expect(decoder.decode()[Symbol.asyncIterator]().next()).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    const larger = await Image.open(input, { limits: { maxWebpHuffmanBytes: 16 * 1024 * 1024 } })
    await expect(larger.toRaw()).rejects.toMatchObject({ code: 'TRUNCATED_INPUT' })
  })

  it('validates the table budget separately from raw VP8 alpha and decoded pixels', async () => {
    for (const maxWebpHuffmanBytes of [0, -1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(Image.open(lossless, { limits: { maxWebpHuffmanBytes } })).rejects.toMatchObject(
        {
          code: 'INVALID_INPUT',
        },
      )
    }
    const limits = { maxWebpHuffmanBytes: 1, maxDecodedBytes: 3 * 2 * 4 }
    const raw = await Image.open(lossyRawAlpha, { limits })
    await expect(raw.toRaw()).resolves.toMatchObject({ width: 3, height: 2 })
  })

  it('releases lossy macroblock rows and lossless scanlines as decoding advances', async () => {
    const lossyDecoder = await webpCodec.createDecoder?.(
      new MemorySource(lossy),
      defaultImageLimits,
    )
    const losslessDecoder = await webpCodec.createDecoder?.(
      new MemorySource(lossless),
      defaultImageLimits,
    )
    if (!lossyDecoder || !losslessDecoder) throw new Error('WebP decoder is unavailable')

    const lossyHeights: number[] = []
    for await (const block of lossyDecoder.decode()) lossyHeights.push(block.height)
    expect(lossyHeights).toEqual([16, 8])

    let losslessRows = 0
    for await (const block of losslessDecoder.decode()) {
      expect(block.height).toBe(1)
      losslessRows += block.height
    }
    expect(losslessRows).toBe(193)
  })

  it('converts an ICCP RGB profile to sRGB and preserves alpha', async () => {
    const reference = PNG.sync.read(await (await Image.open(lossless)).png().toBuffer())
    const profiled = withIccProfile(lossless, channelSwappingRgbProfile())
    const decoded = PNG.sync.read(await (await Image.open(profiled)).png().toBuffer())

    for (let pixel = 0; pixel < reference.width * reference.height; pixel += 1) {
      const offset = pixel * 4
      expect(
        Math.abs((decoded.data[offset] ?? 0) - (reference.data[offset + 2] ?? 0)),
      ).toBeLessThanOrEqual(1)
      expect(
        Math.abs((decoded.data[offset + 1] ?? 0) - (reference.data[offset + 1] ?? 0)),
      ).toBeLessThanOrEqual(1)
      expect(
        Math.abs((decoded.data[offset + 2] ?? 0) - (reference.data[offset] ?? 0)),
      ).toBeLessThanOrEqual(1)
      expect(decoded.data[offset + 3]).toBe(reference.data[offset + 3])
    }
  }, 15_000)

  it('rejects corrupt or inconsistently signaled ICCP chunks', async () => {
    const corrupt = withIccProfile(lossless, Uint8Array.of(1, 2, 3))
    const missingFlag = withIccProfile(lossless, channelSwappingRgbProfile())
    const extended = webpChunkOffset(missingFlag, 'VP8X')
    missingFlag[extended + 8] = (missingFlag[extended + 8] ?? 0) & ~0x20
    const correctlyOrdered = withIccProfile(lossless, channelSwappingRgbProfile())
    const iccOffset = webpChunkOffset(correctlyOrdered, 'ICCP')
    const iccLength = uint32LittleEndian(correctlyOrdered, iccOffset + 4)
    const iccBytes = correctlyOrdered.slice(iccOffset, iccOffset + 8 + iccLength + (iccLength & 1))
    const withoutIcc = removeRiffBytes(correctlyOrdered, iccOffset, iccBytes.byteLength)
    const late = insertRiffBytes(withoutIcc, withoutIcc.byteLength, iccBytes)

    await expect((await Image.open(corrupt)).metadata()).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
    })
    await expect((await Image.open(missingFlag)).metadata()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'WebP ICCP chunk is inconsistent with the extended header',
    })
    await expect((await Image.open(late)).metadata()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'WebP ICCP chunk is missing VP8X or appears late',
    })
  })

  it('losslessly encodes RGBA pixels and decodes them exactly', async () => {
    const source = new PNG({ width: 3, height: 2 })
    source.data.set([
      255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 12, 34, 56, 78, 90, 123, 210, 255, 255, 255,
      255, 1,
    ])
    const encoded = await (await Image.open(PNG.sync.write(source)))
      .webp({ lossless: true })
      .toBuffer()
    expect(encoded.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(encoded.subarray(8, 12).toString('ascii')).toBe('WEBP')

    const image = await Image.open(encoded)
    await expect(image.metadata()).resolves.toMatchObject({
      format: 'webp',
      width: 3,
      height: 2,
      hasAlpha: true,
    })
    const decoded = PNG.sync.read(await image.png().toBuffer())
    expect(decoded.data).toEqual(source.data)

    const lossyEncoded = await (await Image.open(PNG.sync.write(source)))
      .webp({ quality: 80 })
      .toBuffer()
    const lossyDecoded = PNG.sync.read(await (await Image.open(lossyEncoded)).png().toBuffer())
    expect(Array.from({ length: 6 }, (_, index) => lossyDecoded.data[index * 4 + 3])).toEqual([
      255, 128, 0, 78, 255, 1,
    ])
  })

  it('losslessly encodes blocks larger than the byte-writer growth boundary', async () => {
    const source = new PNG({ width: 64, height: 64 })
    let random = 0x12345678
    for (let y = 0; y < source.height; y += 1) {
      for (let x = 0; x < source.width; x += 1) {
        const offset = (y * source.width + x) * 4
        for (let channel = 0; channel < 4; channel += 1) {
          random ^= random << 13
          random ^= random >>> 17
          random ^= random << 5
          source.data[offset + channel] = random & 255
        }
      }
    }

    const encoded = await (await Image.open(PNG.sync.write(source)))
      .webp({ lossless: true })
      .toBuffer()
    expect(encoded.length).toBeGreaterThan(4096)
    const decoded = PNG.sync.read(await (await Image.open(encoded)).png().toBuffer())
    expect(decoded.data).toEqual(source.data)
  })

  it('compresses deterministic graphics below PNG and matches an independent decoder', async () => {
    const source = new PNG({ width: 256, height: 192 })
    for (let y = 0; y < source.height; y += 1) {
      for (let x = 0; x < source.width; x += 1) {
        const offset = (y * source.width + x) * 4
        const panel = x >= 24 && x < 232 && y >= 20 && y < 172
        const stripe = panel && ((x + y) & 31) < 4
        source.data[offset] = stripe ? 240 : panel ? 36 : 248
        source.data[offset + 1] = stripe ? 96 : panel ? 48 : 248
        source.data[offset + 2] = stripe ? 48 : panel ? 72 : 248
        source.data[offset + 3] = 255
      }
    }

    const input = PNG.sync.write(source)
    const image = await Image.open(input)
    const encoded = await image.webp({ lossless: true }).toBuffer()
    const png = await image.png().toBuffer()
    expect(encoded.length).toBeLessThan(png.length)

    const oracle = await sharp(encoded).ensureAlpha().raw().toBuffer()
    expect(oracle).toEqual(source.data)

    const jpeg = await image.jpeg({ quality: 88 }).toBuffer()
    const jpegImage = await Image.open(jpeg)
    const jpegWebp = await jpegImage.webp({ lossless: true }).toBuffer()
    const jpegPng = await jpegImage.png().toBuffer()
    expect(jpegWebp.length * 100).toBeLessThan(jpegPng.length * 11)

    const jpegPixels = PNG.sync.read(jpegPng).data
    const jpegOracle = await sharp(jpegWebp).ensureAlpha().raw().toBuffer()
    expect(jpegOracle).toEqual(jpegPixels)
  })

  it('stays below PureJsImage PNG for a deterministic production-style logo', async () => {
    const source = new PNG({ width: 1200, height: 480 })
    for (let y = 0; y < source.height; y += 1) {
      for (let x = 0; x < source.width; x += 1) {
        const offset = (y * source.width + x) * 4
        const dx = x - source.width / 2
        const dy = y - source.height / 2
        const inside =
          (dx * dx) / (source.width * source.width * 0.2) +
            (dy * dy) / (source.height * source.height * 0.12) <
          1
        source.data[offset] = inside ? 20 : 0
        source.data[offset + 1] = inside ? 110 + ((x >>> 3) & 63) : 0
        source.data[offset + 2] = inside ? 210 : 0
        source.data[offset + 3] = inside ? 220 : 0
      }
    }
    const image = await Image.open(PNG.sync.write(source))
    const encoded = await image.webp({ lossless: true, effort: 4 }).toBuffer()
    const png = await image.png().toBuffer()
    expect(encoded.length).toBeLessThanOrEqual(png.length)
    await expect(sharp(encoded).ensureAlpha().raw().toBuffer()).resolves.toEqual(source.data)
  }, 45_000)

  it('uses palette, cross-color, and spatial entropy decisions at higher effort', async () => {
    const paletteSource = new PNG({ width: 128, height: 96 })
    for (let y = 0; y < paletteSource.height; y += 1) {
      for (let x = 0; x < paletteSource.width; x += 1) {
        const offset = (y * paletteSource.width + x) * 4
        const index = (Math.imul(x + 1, 13) ^ Math.imul(y + 7, 29) ^ Math.imul(x * y, 7)) & 15
        paletteSource.data[offset] = (index * 47) & 255
        paletteSource.data[offset + 1] = (index * 83) & 255
        paletteSource.data[offset + 2] = (index * 131) & 255
        paletteSource.data[offset + 3] = index === 0 ? 0 : 255
      }
    }
    const paletteInput = PNG.sync.write(paletteSource)
    const paletteImage = await Image.open(paletteInput)
    const paletteFast = await paletteImage.webp({ lossless: true, effort: 0 }).toBuffer()
    const paletteSmall = await paletteImage.webp({ lossless: true, effort: 6 }).toBuffer()
    expect(paletteSmall.length).toBeLessThan(paletteFast.length)
    await expect(sharp(paletteSmall).ensureAlpha().raw().toBuffer()).resolves.toEqual(
      paletteSource.data,
    )

    const correlated = new PNG({ width: 192, height: 128 })
    let correlatedRandom = 0x31415926
    for (let y = 0; y < correlated.height; y += 1) {
      for (let x = 0; x < correlated.width; x += 1) {
        const offset = (y * correlated.width + x) * 4
        correlatedRandom ^= correlatedRandom << 13
        correlatedRandom ^= correlatedRandom >>> 17
        correlatedRandom ^= correlatedRandom << 5
        const green = correlatedRandom & 255
        const red = (green * 2) & 255
        correlated.data[offset] = red
        correlated.data[offset + 1] = green
        correlated.data[offset + 2] = red
        correlated.data[offset + 3] = (x + y) & 255
      }
    }
    const correlatedImage = await Image.open(PNG.sync.write(correlated))
    const withoutColor = await correlatedImage.webp({ lossless: true, effort: 2 }).toBuffer()
    const withColor = await correlatedImage.webp({ lossless: true, effort: 3 }).toBuffer()
    expect(withColor.length).toBeLessThan(withoutColor.length)
    await expect(sharp(withColor).ensureAlpha().raw().toBuffer()).resolves.toEqual(correlated.data)

    const heterogeneous = new PNG({ width: 256, height: 192 })
    let random = 0x6d2b79f5
    for (let y = 0; y < heterogeneous.height; y += 1) {
      for (let x = 0; x < heterogeneous.width; x += 1) {
        const offset = (y * heterogeneous.width + x) * 4
        if (x < 128 && y < 96) {
          heterogeneous.data.set([24, 48, 72, 255], offset)
        } else if (x >= 128 && y < 96) {
          heterogeneous.data.set([x & 255, y & 255, (x + y) & 255, 255], offset)
        } else if (x < 128) {
          const value = ((x >>> 2) & 1) === 0 ? 32 : 224
          heterogeneous.data.set([value, 255 - value, value, 255], offset)
        } else {
          random ^= random << 13
          random ^= random >>> 17
          random ^= random << 5
          heterogeneous.data.set(
            [random & 255, (random >>> 8) & 255, (random >>> 16) & 255, 255],
            offset,
          )
        }
      }
    }
    const heterogeneousImage = await Image.open(PNG.sync.write(heterogeneous))
    const globalEntropy = await heterogeneousImage.webp({ lossless: true, effort: 3 }).toBuffer()
    const spatialEntropy = await heterogeneousImage.webp({ lossless: true, effort: 4 }).toBuffer()
    expect(spatialEntropy.length).toBeLessThan(globalEntropy.length)
    await expect(sharp(spatialEntropy).ensureAlpha().raw().toBuffer()).resolves.toEqual(
      heterogeneous.data,
    )
  })

  it('supports bounded near-lossless preprocessing and validates encoder controls', async () => {
    const source = new PNG({ width: 128, height: 96 })
    let random = 0x1234abcd
    for (let y = 0; y < source.height; y += 1) {
      for (let x = 0; x < source.width; x += 1) {
        const offset = (y * source.width + x) * 4
        random = Math.imul(random ^ (random >>> 15), 0x2c1b3c6d)
        source.data[offset] = (x * 2 + (random & 7)) & 255
        source.data[offset + 1] = (y * 2 + ((random >>> 3) & 7)) & 255
        source.data[offset + 2] = (x + y + ((random >>> 6) & 7)) & 255
        source.data[offset + 3] = (x * 5 + y * 3) & 255
      }
    }
    const image = await Image.open(PNG.sync.write(source))
    const exact = await image.webp({ lossless: true, effort: 4 }).toBuffer()
    const near = await image.webp({ lossless: true, effort: 4, nearLossless: 40 }).toBuffer()
    expect(near.length).toBeLessThan(exact.length)
    const decoded = await sharp(near).ensureAlpha().raw().toBuffer()
    for (let offset = 0; offset < decoded.length; offset += 4) {
      for (let channel = 0; channel < 3; channel += 1) {
        expect(
          Math.abs((decoded[offset + channel] ?? 0) - (source.data[offset + channel] ?? 0)),
        ).toBeLessThanOrEqual(4)
      }
      expect(decoded[offset + 3]).toBe(source.data[offset + 3])
    }

    expect(() => image.webp({ lossless: true, effort: -1 })).toThrow('WebP effort')
    expect(() => image.webp({ lossless: true, effort: 7 })).toThrow('WebP effort')
    expect(() => image.webp({ lossless: true, nearLossless: 101 })).toThrow('nearLossless')
    expect(() => image.webp({ nearLossless: 80 })).toThrow('requires lossless')
  })

  it('lossily encodes WebP with effective quality control', async () => {
    const image = await Image.open(lossy)
    expect(() => image.webp({ quality: 0 })).toThrow('WebP quality')
    const low = await image.webp({ quality: 20 }).toBuffer()
    const high = await image.webp({ quality: 95 }).toBuffer()
    expect(low.length).toBeLessThan(high.length)
    await expect((await Image.open(high)).metadata()).resolves.toMatchObject({
      format: 'webp',
      width: 32,
      height: 24,
      hasAlpha: false,
    })
    const decoded = PNG.sync.read(await (await Image.open(high)).png().toBuffer())
    expectPixelClose(decoded, 0, 0, [0, 0, 0])
    expectPixelClose(decoded, 16, 12, [149, 171, 189])
    expectPixelClose(decoded, 31, 23, [75, 77, 62])
  })

  it('detects and exactly decodes lossless RGBA WebP', async () => {
    const image = await Image.open(lossless)
    await expect(image.metadata()).resolves.toEqual({
      width: 257,
      height: 193,
      format: 'webp',
      mimeType: 'image/webp',
      hasAlpha: true,
      colorSpace: 'srgb',
      bitDepth: 8,
      frames: 1,
    })

    const output = PNG.sync.read(await image.png().toBuffer())
    for (let y = 0; y < output.height; y += 1) {
      for (let x = 0; x < output.width; x += 1) {
        const offset = (y * output.width + x) * 4
        expect(Array.from(output.data.subarray(offset, offset + 4))).toEqual([
          x & 255,
          y & 255,
          (x * 17 + y * 31) & 255,
          (x + y) & 255,
        ])
      }
    }
  })

  it('runs lossless WebP through crop, resize, alpha flattening, and JPEG encoding', async () => {
    const output = await (await Image.open(lossless))
      .crop({ x: 1, y: 1, width: 255, height: 191 })
      .resize({ width: 64 })
      .jpeg({ quality: 80, background: '#ffffff' })
      .toBuffer()
    const metadata = await (await Image.open(output)).metadata()
    expect(metadata).toMatchObject({ format: 'jpeg', width: 64, height: 48 })
  })

  it('decodes lossy VP8 pixels through prediction, transforms, and loop filtering', async () => {
    const image = await Image.open(lossy)
    await expect(image.metadata()).resolves.toMatchObject({
      format: 'webp',
      width: 32,
      height: 24,
      hasAlpha: false,
    })
    const output = PNG.sync.read(await image.png().toBuffer())
    expectPixelClose(output, 0, 0, [0, 0, 0])
    expectPixelClose(output, 16, 12, [149, 171, 189])
    expectPixelClose(output, 18, 12, [141, 163, 183])
    expectPixelClose(output, 5, 20, [120, 121, 114])
    expectPixelClose(output, 31, 23, [75, 77, 62])
  })

  it.each([
    [1, 19],
    [2, 1],
    [17, 33],
    [129, 47],
  ])(
    'matches libwebp at image and macroblock edges for %i by %i saturated pixels',
    async (width, height) => {
      const data = Buffer.alloc(width * height * 3)
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          data[3 * (y * width + x) + ((Math.floor(x / 3) + Math.floor(y / 5)) % 3)] = 255
        }
      }
      const input = await sharp(data, { raw: { width, height, channels: 3 } })
        .webp({ quality: 85 })
        .toBuffer()
      const expected = await sharp(input).ensureAlpha().raw().toBuffer()
      const actual = PNG.sync.read(await (await Image.open(input)).png().toBuffer())
      expect(actual.data).toEqual(expected)
    },
  )

  it('preserves decoded pixels for a noncanonical VP8 token partition', async () => {
    const input = Buffer.from(lossy)
    const payload = webpChunkOffset(input, 'VP8 ') + 8
    const headerLength = input.readUIntLE(payload, 3) >>> 5
    input[payload + 10 + headerLength] = 255
    const decoder = await webpCodec.createDecoder?.(new MemorySource(input), defaultImageLimits)
    if (!decoder) throw new Error('WebP decoder is unavailable')
    const hash = createHash('sha256')
    for await (const block of decoder.decode()) hash.update(block.data)
    expect(hash.digest('hex')).toBe(
      '5c60a5e474ff9c075f999e7d7e3bb38f5087666625bba2dccbe36eae6a9c8a93',
    )
  })

  it.each([
    { input: lossy, region: { x: 0, y: 14, width: 32, height: 7 } },
    { input: lossy, region: { x: 5, y: 14, width: 19, height: 7 } },
    { input: lossyRawAlpha, region: { x: 1, y: 1, width: 2, height: 1 } },
    { input: lossyCompressedAlpha, region: { x: 3, y: 15, width: 11, height: 3 } },
  ])('emits exact RGBA rows for a lossy region %#', async ({ input, region }) => {
    const full = PNG.sync.read(await (await Image.open(input)).png().toBuffer())
    const decoder = await webpCodec.createDecoder?.(new MemorySource(input), defaultImageLimits)
    if (!decoder) throw new Error('WebP decoder is unavailable')
    let rows = 0
    for await (const block of decoder.decode(region)) {
      expect(block.y).toBe(rows)
      expect(block.stride).toBe(region.width * 4)
      for (let row = 0; row < block.height; row += 1) {
        const start = ((region.y + rows + row) * full.width + region.x) * 4
        expect(
          Array.from(block.data.subarray(row * block.stride, (row + 1) * block.stride)),
        ).toEqual(Array.from(full.data.subarray(start, start + block.stride)))
      }
      rows += block.height
    }
    expect(rows).toBe(region.height)
  })

  it('reads borrowed compressed alpha rows in order across a cropped VP8 band', async () => {
    // Lossy 32 x 64, unfiltered VP8L alpha. Each alpha byte is x + 3*y.
    const input = Buffer.from(
      'UklGRmoAAABXRUJQVlA4WAoAAAAQAAAAHwAAPwAAQUxQSBcAAAABuYzofxjIBCw2+gcXwBMxARNAreveAQBWUDggLAAAAHADAJ0BKiAAQAA+nU6iTKWkIyIkCACwE4lpAAAX+s25UKJlgAD++2UAAAAA',
      'base64',
    )
    const decoder = await webpCodec.createDecoder?.(new MemorySource(input), defaultImageLimits)
    if (!decoder) throw new Error('WebP decoder is unavailable')
    const region = { x: 3, y: 29, width: 11, height: 21 }
    let rows = 0
    for await (const block of decoder.decode(region)) {
      for (let y = 0; y < block.height; y += 1) {
        for (let x = 0; x < region.width; x += 1) {
          expect(block.data[y * block.stride + x * 4 + 3]).toBe(
            region.x + x + 3 * (region.y + rows + y),
          )
        }
      }
      rows += block.height
    }
    expect(rows).toBe(region.height)
  })

  it('decodes raw and VP8L-compressed extended WebP alpha exactly', async () => {
    const raw = PNG.sync.read(await (await Image.open(lossyRawAlpha)).png().toBuffer())
    expect(raw.width).toBe(3)
    expect(raw.height).toBe(2)
    expect(Array.from({ length: 6 }, (_, index) => raw.data[index * 4 + 3])).toEqual([
      255, 128, 0, 78, 255, 1,
    ])

    const compressed = PNG.sync.read(
      await (await Image.open(lossyCompressedAlpha)).png().toBuffer(),
    )
    expect(compressed.width).toBe(64)
    expect(compressed.height).toBe(64)
    expect(Array.from({ length: 64 * 64 }, (_, index) => compressed.data[index * 4 + 3])).toEqual(
      Array.from({ length: 64 * 64 }, () => 128),
    )
  })

  it.each([
    [1, [255, 129, 128, 79, 177, 2]],
    [2, [255, 129, 128, 79, 127, 1]],
    [3, [255, 129, 128, 79, 255, 130]],
  ] as const)('reconstructs alpha filter %i at top and left boundaries', async (filter, data) => {
    const decoded = PNG.sync.read(
      await (await Image.open(withRawAlphaFilter(filter, data))).png().toBuffer(),
    )
    expect(Array.from({ length: 6 }, (_, index) => decoded.data[index * 4 + 3])).toEqual([
      255, 128, 0, 78, 255, 1,
    ])
  })

  it('accepts unknown chunks with conforming odd-byte padding', async () => {
    const extended = insertRiffBytes(
      lossless,
      lossless.byteLength,
      riffChunk('JUNK', Uint8Array.of(42)),
    )
    const reference = PNG.sync.read(await (await Image.open(lossless)).png().toBuffer())
    const output = PNG.sync.read(await (await Image.open(extended)).png().toBuffer())

    expect(output.data).toEqual(reference.data)
  })

  it.each([
    {
      name: 'an impossible RIFF size',
      mutate: (data: Uint8Array): Uint8Array => {
        writeUint32LittleEndian(data, 4, 3)
        return data
      },
      code: 'INVALID_INPUT',
    },
    {
      name: 'a RIFF payload larger than the input',
      mutate: (data: Uint8Array): Uint8Array => {
        writeUint32LittleEndian(data, 4, uint32LittleEndian(data, 4) + 2)
        return data
      },
      code: 'TRUNCATED_INPUT',
    },
    {
      name: 'a chunk extent outside the RIFF payload',
      mutate: (data: Uint8Array): Uint8Array => {
        writeUint32LittleEndian(data, webpChunkOffset(data, 'VP8L') + 4, 0xffff_ffff)
        return data
      },
      code: 'TRUNCATED_INPUT',
    },
    {
      name: 'a missing odd-byte padding byte',
      mutate: (data: Uint8Array): Uint8Array => data.subarray(0, data.byteLength - 1),
      code: 'TRUNCATED_INPUT',
    },
    {
      name: 'a nonzero odd-byte padding byte',
      mutate: (data: Uint8Array): Uint8Array =>
        insertRiffBytes(data, data.byteLength, riffChunk('JUNK', Uint8Array.of(42), 1)),
      code: 'INVALID_INPUT',
    },
  ])('rejects $name with a typed error', async ({ mutate, code }) => {
    const malformed = mutate(Uint8Array.from(lossless))

    await expect((await Image.open(malformed)).metadata()).rejects.toMatchObject({ code })
  })

  it.each([
    {
      name: 'reserved feature flags',
      mutate: (data: Uint8Array, extended: number): void => {
        data[extended + 8] = (data[extended + 8] ?? 0) | 0x80
      },
    },
    {
      name: 'reserved header bytes',
      mutate: (data: Uint8Array, extended: number): void => {
        data[extended + 9] = 1
      },
    },
    {
      name: 'a noncanonical header size',
      mutate: (data: Uint8Array, extended: number): void => {
        writeUint32LittleEndian(data, extended + 4, 11)
      },
    },
    {
      name: 'a canvas area beyond the format limit',
      mutate: (data: Uint8Array, extended: number): void => {
        data.fill(0xff, extended + 12, extended + 18)
      },
    },
  ])('rejects a VP8X header with $name', async ({ mutate }) => {
    const malformed = Uint8Array.from(lossyRawAlpha)
    mutate(malformed, webpChunkOffset(malformed, 'VP8X'))

    await expect((await Image.open(malformed)).metadata()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('rejects duplicate and inconsistent reconstruction chunks', async () => {
    const extendedOffset = webpChunkOffset(lossyRawAlpha, 'VP8X')
    const duplicateExtended = insertRiffBytes(
      lossyRawAlpha,
      extendedOffset + 18,
      lossyRawAlpha.subarray(extendedOffset, extendedOffset + 18),
    )

    const imageOffset = webpChunkOffset(lossless, 'VP8L')
    const imageLength = uint32LittleEndian(lossless, imageOffset + 4)
    const imageBytes = 8 + imageLength + (imageLength & 1)
    const duplicateImage = insertRiffBytes(
      lossless,
      lossless.byteLength,
      lossless.subarray(imageOffset, imageOffset + imageBytes),
    )

    const alphaOffset = webpChunkOffset(lossyRawAlpha, 'ALPH')
    const alphaLength = uint32LittleEndian(lossyRawAlpha, alphaOffset + 4)
    const missingAlpha = removeRiffBytes(
      lossyRawAlpha,
      alphaOffset,
      8 + alphaLength + (alphaLength & 1),
    )

    const unflaggedAlpha = Uint8Array.from(lossyRawAlpha)
    unflaggedAlpha[extendedOffset + 8] = (unflaggedAlpha[extendedOffset + 8] ?? 0) & ~0x10

    const mismatchedCanvas = Uint8Array.from(lossyRawAlpha)
    mismatchedCanvas[extendedOffset + 12] = (mismatchedCanvas[extendedOffset + 12] ?? 0) + 1

    for (const malformed of [
      duplicateExtended,
      duplicateImage,
      missingAlpha,
      unflaggedAlpha,
      mismatchedCanvas,
    ]) {
      await expect((await Image.open(malformed)).metadata()).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
  })

  it.each([
    { flags: 0x80, code: 'INVALID_INPUT' },
    { flags: 0x02, code: 'UNSUPPORTED_OPERATION' },
  ] as const)('rejects corrupt alpha flags %#', async ({ flags, code }) => {
    const malformed = Buffer.from(lossyRawAlpha)
    const alpha = webpChunkOffset(malformed, 'ALPH')
    malformed[alpha + 8] = flags

    await expect((await Image.open(malformed)).png().toBuffer()).rejects.toMatchObject({ code })
  })

  it('preserves every RGBA sample in the lossless Tux fixture', async () => {
    const input = await readFile(
      new URL('../benchmark/corpus/files/webp-lossless-tux-386x395.webp', import.meta.url),
    )
    const decoder = await webpCodec.createDecoder?.(new MemorySource(input), defaultImageLimits)
    if (!decoder) throw new Error('WebP decoder is unavailable')
    const hash = createHash('sha256')
    for await (const block of decoder.decode()) hash.update(block.data)
    expect(hash.digest('hex')).toBe(
      '1d85e1ae043937b7d4a6b0eb9e3042400fbe13d4239e89e0f52a6f533b779e9a',
    )
  })

  it('stops lossless Huffman reads at the VP8L chunk boundary', async () => {
    const chunk = webpChunkOffset(lossless, 'VP8L')
    const length = uint32LittleEndian(lossless, chunk + 4)
    const end = chunk + 8 + length
    // Drop the final compressed byte and its pad, then append another valid chunk.
    const shortened = removeRiffBytes(lossless, end - 1, 2)
    writeUint32LittleEndian(shortened, chunk + 4, length - 1)
    const input = insertRiffBytes(shortened, shortened.length, riffChunk('JUNK', Uint8Array.of(0)))
    await expect((await Image.open(input)).png().toBuffer()).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
    })
  })

  it('rejects truncated WebP input', async () => {
    await expect((await Image.open(lossless.subarray(0, 40))).metadata()).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
    })
  })
})
