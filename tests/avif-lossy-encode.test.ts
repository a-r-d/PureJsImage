import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import {
  Av1CdefScores,
  candidatePrimary,
  candidateSecondary,
} from '../src/codecs/av1-encode-cdef.ts'
import { Av1LossyTile } from '../src/codecs/av1-encode-intra.ts'
import { Av1TileSymbols } from '../src/codecs/av1-encode-symbols.ts'
import { parseAv1FrameObus } from '../src/codecs/av1-frame.ts'
import { decodeRestrictedAv1Intra } from '../src/codecs/av1-intra.ts'
import {
  type Av1FilterPlane,
  applyAv1Cdef,
  applyAv1DeblockAndCdef,
} from '../src/codecs/av1-post-filter.ts'
import { Av1SymbolEncoder } from '../src/codecs/av1-symbol-encode.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { createAvifEncoder } from '../src/codecs/avif-encode.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'
import { nativeHash } from './avif-native-hash.ts'
import { Image } from './image-library.ts'

const encode = async (
  width: number,
  height: number,
  gray: boolean,
  quality: number,
  effort = 1,
  screen = false,
  mixedTexture = false,
  bitDepth: 8 | 10 | 12 = 8,
) => {
  const sink = new Uint8ArraySink()
  const format = gray ? 'gray8' : 'rgba8'
  const channels = gray ? 1 : 4
  const encoder = await createAvifEncoder(sink, {
    width,
    height,
    pixelFormat: format,
    options: { quality, effort, bitDepth },
  })
  const source = new Uint8Array(width * height * channels)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = (y * width + x) * channels
      if (mixedTexture) {
        // Two bands exchange a textured column and a smooth ramp with isolated marks.
        const local = x & 63
        const rough = ((x >> 6) + (y >> 6)) % 3 === 0
        const mark = local === (y & 31) && (y & 7) === 0 ? 65 : 0
        source[pixel] = rough ? (17 * x + 97 * y + 7 * (x ^ y)) & 255 : 72 + local + mark
        source[pixel + 1] = rough ? (29 * x + 53 * y) & 255 : 56 + (y & 63) + mark
        source[pixel + 2] = rough ? (43 * x + 31 * y) & 255 : 90 + (local >> 1) + mark
        source[pixel + 3] = 255
        continue
      }
      if (screen) {
        // Each 32-pixel strip uses a different palette. Align color cells
        // to the chroma grid and cross both 64-row and odd frame edges.
        const colors = 2 + ((x >> 5) % 7)
        const mix = Math.imul((x >> 1) + 257 * (y >> 1), 0x9e3779b1) >>> 0
        const index = ((mix ^ (mix >>> 16)) >>> 0) % colors
        source[pixel] = (15 + index * 67) & 255
        if (!gray) {
          source[pixel + 1] = (100 + index * 37) & 255
          source[pixel + 2] = (31 + index * 113) & 255
          source[pixel + 3] = 255
        }
        continue
      }
      source[pixel] = (y * 7 + x * 13 + (x ^ y)) & 255
      if (!gray) {
        source[pixel + 1] = (x * 7 + y * 13) & 255
        source[pixel + 2] = (x * 3 + y * 19) & 255
        source[pixel + 3] = (x * 69 + y * 103 + 127) & 255
      }
    }
  }
  for (let y = 0; y < height; y += 5) {
    const count = Math.min(5, height - y)
    await encoder.write({
      x: 0,
      y,
      width,
      height: count,
      stride: width * channels,
      data: source.subarray(y * width * channels, (y + count) * width * channels),
      format,
    })
  }
  await encoder.finish()
  return { file: sink.toUint8Array(), source }
}

describe('lossy AVIF encoding', () => {
  it('preserves range-coded bytes across carries, adaptive CDFs and partial endings', () => {
    let seed = 172373
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed
    }
    for (const count of [0, 1, 2, 7, 8, 9, 40, 113, 1024, 32000]) {
      const reference = new Av1SymbolEncoder(),
        encoded = new Av1TileSymbols()
      const a = Uint16Array.of(1, 320, 16384, 32600, 32768, 0),
        b = a.slice()
      for (let i = 0; i < count; i++) {
        const word = next()
        if (word & 128) {
          const symbol = word % 5
          reference.writeSymbol(a, symbol)
          encoded.writeSymbol(b, symbol)
        } else {
          reference.writeBoolean(word >>> 31)
          encoded.writeBoolean(word >>> 31)
        }
      }
      expect(encoded.finish()).toEqual(reference.finish())
      expect(b).toEqual(a)
    }
  })

  it.each([
    {
      effort: 1,
      width: 319,
      height: 193,
      gray: false,
      quality: 75,
      nativeYuv: '2729c9d8eced08c2bbbe76cda22e24db9e55b8bfa58a697c984e46d67fae05a8',
    },
    {
      mixedTexture: true,
      effort: 1,
      width: 193,
      height: 79,
      gray: false,
      quality: 1,
      nativeYuv: '8a76b6e0e1d907c19308e4ba3c478bcf3c395dfabe63b619be9424c199b7d73c',
    },
    {
      mixedTexture: true,
      effort: 1,
      width: 193,
      height: 79,
      gray: false,
      quality: 57,
      nativeYuv: '9ac5750440eb47d25556898564740ba57da1f53f7933fec055fe282ad7064b93',
    },
    {
      mixedTexture: true,
      effort: 2,
      width: 193,
      height: 79,
      gray: false,
      quality: 100,
      nativeYuv: 'de65b8074f3c0b9cdf6b909a4c2fe8fc2276fedae74687cf90b2c91e5c707ccd',
    },
    {
      screen: true,
      effort: 1,
      nativeYuv: 'ca2c32ca5a1cb0eefeffdd575b55e125bdd6a640db0ee8cdbd3de08f9113d972',
      width: 225,
      height: 139,
      gray: false,
      quality: 95,
    },
    {
      screen: true,
      effort: 1,
      nativeYuv: '0e8f04804828eb8a17605d544905b419a1d70eaec915505247f64ab52b4a7618',
      width: 225,
      height: 139,
      gray: true,
      quality: 95,
    },
    {
      effort: 1,
      nativeYuv: '4dd67726b7655c922a7c07fa21f4328bc787a458f41078c354d7117394be1ed0',
      width: 1,
      height: 1,
      gray: false,
      quality: 1,
    },
    {
      effort: 1,
      nativeYuv: '9ee156ee6ec3a89b7d0238df5d95fdaeef4bbdf5be8a00783916d61c62eb13f9',
      width: 13,
      height: 17,
      gray: true,
      quality: 100,
    },
    {
      effort: 1,
      nativeYuv: '04a85c009e57ca0074a430377785e1f84f7012665801caf76c20e76f192727a5',
      width: 67,
      height: 73,
      gray: false,
      quality: 65,
    },
    {
      effort: 1,
      nativeYuv: '7a1a179514290f70b58613903e1d9a8fe7e8c6e971fca1688db964b7887c54c7',
      width: 128,
      height: 129,
      gray: false,
      quality: 85,
    },
    {
      effort: 1,
      nativeYuv: '27375f2862a93650cc79a52443635bcb4372e53e6ab08092faebc4ec4483ec9d',
      width: 89,
      height: 64,
      gray: true,
      quality: 95,
    },
    {
      effort: 2,
      nativeYuv: 'ca169a0540211872ffedce23fe1ab14fbb7809845282ee7ceec382058c7a34df',
      width: 67,
      height: 73,
      gray: false,
      quality: 65,
    },
  ])(
    'reconstructs every coded sample at $width x $height, quality $quality, effort $effort',
    async ({ width, height, gray, quality, effort, nativeYuv, screen, mixedTexture }) => {
      const stride = Math.ceil(width / 8) * 8,
        rows = Math.ceil(height / 8) * 8
      const plane = (stride: number, rows: number): Av1FilterPlane => ({
        width: stride,
        height: rows,
        stride,
        data: new Uint8Array(stride * rows),
      })
      const uvStride = gray ? 0 : stride / 2,
        uvRows = gray ? 0 : rows / 2
      const reconstructed: [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane] = [
        plane(stride, rows),
        plane(uvStride, uvRows),
        plane(uvStride, uvRows),
      ]
      const encodeBand = Av1LossyTile.prototype.encodeBand
      const spy = vi.spyOn(Av1LossyTile.prototype, 'encodeBand').mockImplementation(function (
        this: Av1LossyTile,
        band,
        top,
        rows,
      ) {
        expect(band.y.length).toBe(band.yStride * (Math.min(64, Math.ceil(height / 8) * 8) + 1))
        encodeBand.call(this, band, top, rows)
        for (const [i, data] of [band.y, band.u, band.v].entries()) {
          const stride = i ? band.chromaStride : band.yStride
          if (!stride) continue
          const start = i ? top / 2 : top
          const count = i ? rows / 2 : rows
          const plane = reconstructed[i]
          if (!plane) throw new Error('Missing encoder reconstruction plane')
          plane.data.set(data.subarray(stride, (1 + count) * stride), start * stride)
        }
      })
      const { file, source } = await encode(
        width,
        height,
        gray,
        quality,
        effort,
        screen,
        mixedTexture,
      ).finally(() => spy.mockRestore())
      const inspection = await inspectAvifBitstreams(new MemorySource(file))
      const coded = inspection.codedImages.find((c) => c.role === 'color')
      if (!coded) throw new Error('Missing color item')
      expect(coded.sequence.monochrome).toBe(gray)
      if (!gray) {
        expect(coded.sequence.matrixCoefficients).toBe(6)
        expect(inspection.nclx).toMatchObject({ matrixCoefficients: 6, fullRange: true })
      }
      for (const item of inspection.codedImages)
        expect(item.configurationMatchesSequence).toBe(true)
      if (width < 16 || height < 16) expect(coded.sequence.operatingPoints[0]?.level).toBe(31)
      const frame = parseAv1FrameObus(coded.sequence, coded.obus)
      if (screen) expect(frame.header.allowScreenContentTools).toBe(true)
      if (mixedTexture) {
        expect(frame.header.deltaQPresent).toBe(true)
        expect(frame.header.deltaQResolution).toBe(2)
      }
      expect(frame.header.codedLossless).toBe(false)
      // Check the predictor's complete padded reference frame before the loop
      // filters, then run the signalled filters on that encoder reconstruction.
      const decoded = decodeRestrictedAv1Intra(
        coded.sequence,
        frame,
        () => {
          throw new Error('Unexpected loop restoration')
        },
        (decoderPlanes, header, state) => {
          for (const [i, p] of decoderPlanes.entries())
            expect(p.data).toEqual(reconstructed[i]?.data)
          return applyAv1DeblockAndCdef(reconstructed, header, state)
        },
      )
      const digest = createHash('sha256')
      for (const [p, w, h, stride] of [
        [decoded.y, width, height, decoded.yStride],
        [decoded.u, decoded.chromaWidth, decoded.chromaHeight, decoded.chromaStride],
        [decoded.v, decoded.chromaWidth, decoded.chromaHeight, decoded.chromaStride],
      ] as const) {
        if (!(p instanceof Uint8Array)) throw new Error('Expected eight-bit samples')
        for (let y = 0; y < h; y++) digest.update(p.subarray(y * stride, y * stride + w))
      }
      // Each digest comes from independent FFmpeg/libdav1d rawvideo output (Y, U, V).
      expect(digest.digest('hex')).toBe(nativeYuv)
      const native = await sharp(file).ensureAlpha().raw().toBuffer()
      const portable = PNG.sync.read(await (await Image.open(file)).png().toBuffer()).data
      if (gray) expect(portable.equals(native)).toBe(true)
      else
        for (let i = 3; i < native.length; i += 4) {
          expect(native[i]).toBe(source[i])
          expect(portable[i]).toBe(source[i])
        }
    },
  )

  it.each([8, 10, 12] as const)(
    'scores every CDEF strength exactly like the %i-bit decoder on partial edge blocks',
    async (bitDepth) => {
      const width = 37,
        height = 19
      const { file } = await encode(width, height, false, 56, 1, false, false, bitDepth)
      const item = (await inspectAvifBitstreams(new MemorySource(file))).codedImages[0]
      if (!item) throw new Error('Missing primary AV1 item')
      const frame = parseAv1FrameObus(item.sequence, item.obus)
      let checked = 0
      decodeRestrictedAv1Intra(
        item.sequence,
        frame,
        () => {},
        (planes, header, state) => {
          expect(state.bitDepth).toBe(bitDepth)
          const maximum = (1 << bitDepth) - 1
          const source = planes.map((p) =>
            p.data.map((sample, i) => Math.min(maximum, Math.max(0, sample + (i % 11) - 5))),
          )
          for (const damping of [3, 4, 5, 6]) {
            const luma = new Float64Array(5),
              chroma = new Float64Array(5)
            new Av1CdefScores(damping, bitDepth).accumulate(
              planes,
              source,
              width,
              height,
              luma,
              chroma,
              0,
            )
            for (const [index, primary] of candidatePrimary.entries()) {
              const secondary = candidateSecondary[index] ?? 0
              const copy = (plane: Av1FilterPlane): Av1FilterPlane => ({
                ...plane,
                data: plane.data.slice(),
              })
              const result = applyAv1Cdef(
                [copy(planes[0]), copy(planes[1]), copy(planes[2])],
                {
                  ...header,
                  cdefDamping: damping,
                  cdefYPrimaryStrengths: [primary],
                  cdefUvPrimaryStrengths: [primary],
                  cdefYSecondaryStrengths: [secondary],
                  cdefUvSecondaryStrengths: [secondary],
                },
                { ...state, cdefIndices: Uint16Array.of(1) },
              )
              const errors = [0, 0]
              for (const [i, plane] of result.entries()) {
                const dst = i === 0 ? 0 : 1
                for (let y = 0; y < (i ? Math.ceil(height / 2) : height); y++)
                  for (let x = 0; x < (i ? Math.ceil(width / 2) : width); x++) {
                    const k = y * plane.stride + x
                    errors[dst] =
                      (errors[dst] ?? 0) + ((source[i]?.[k] ?? 0) - (plane.data[k] ?? 0)) ** 2
                  }
              }
              expect([luma[index], chroma[index]]).toEqual(errors)
              checked++
            }
          }
          return applyAv1DeblockAndCdef(planes, header, state)
        },
      )
      expect(checked).toBe(20)
    },
  )

  it('preserves large 12-bit coefficients and sparse identity-transform residuals', async () => {
    // The first band uses a ramp with wraparound. Isolated impulses in
    // the following bands favor identity transforms at maximum quality.
    const width = 133,
      height = 137
    const samples = Uint16Array.from({ length: width * height }, (_, i) => {
      const x = i % width,
        y = Math.floor(i / width)
      if (y < 64) return (x * 1711 + y * 719) & 65535
      return x % 4 === 2 && y % 4 === 2 ? 65535 - ((x * 31 + y * 19) % 257) : 0
    })
    const image = Image.fromRaw(samples, { width, height, format: 'gray16' })
    const file = await image.avif({ bitDepth: 12, quality: 100, effort: 2 }).toUint8Array()
    const [item] = (await inspectAvifBitstreams(new MemorySource(file))).codedImages
    if (!item) throw new Error('Missing primary AV1 item')
    const frame = parseAv1FrameObus(item.sequence, item.obus)
    const decoded = decodeRestrictedAv1Intra(item.sequence, frame)
    expect(decoded.y).toBeInstanceOf(Uint16Array)
    // FFmpeg 7.1.5 -c:v libaom-av1 or libdav1d -pix_fmt gray12le -f rawvideo -
    expect(nativeHash(decoded, true)).toBe(
      'fef9cd30ecdf58297175294edb1e1d3478092e6926a594fa04e288a1d2e28dfd',
    )
  })

  it('rejects non-integral geometry before accepting input rows', async () => {
    for (const width of [NaN, Infinity, -1, 0, 3.5])
      await expect(
        createAvifEncoder(new Uint8ArraySink(), {
          width,
          height: 3,
          pixelFormat: 'rgb8',
          options: {},
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const encoder = await createAvifEncoder(new Uint8ArraySink(), {
      width: 1,
      height: 1,
      pixelFormat: 'rgb8',
      options: {},
    })
    const row = {
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      data: new Uint8Array(3),
      format: 'rgb8' as const,
      stride: 3,
    }
    await expect(encoder.write({ ...row, height: 0.5 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(encoder.write({ ...row, stride: NaN })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await encoder.write(row)
    await encoder.finish()
  })

  it('keeps the shaded luma detail when testing a chroma palette', async () => {
    const width = 64,
      height = 32
    const data = new Uint8Array(width * height * 3)
    // The two-color checks continue into a shaded strip on the right.
    // Chroma stays simple there, but luma needs transform coefficients.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const shade = x < 48 ? 32 : 32 + ((2 * x + y) & 63)
        const red = ((x >> 2) + (y >> 2)) % 2 === 0
        const i = (y * width + x) * 3
        data[i] = shade + (red ? 120 : 0)
        data[i + 1] = shade
        data[i + 2] = shade + (red ? 0 : 120)
      }
    }
    const image = Image.fromRaw(data, { width, height, format: 'rgb8' })
    const file = await image.avif({ quality: 72 }).toBuffer()
    expect(createHash('sha256').update(file).digest('hex')).toBe(
      'afc458d71f751e87d06bb92209aa7ac2a4d47bea95414b86e9785c6fae437740',
    )
  })

  it('retains fine 4:2:0 texture at bounded size in both effort modes', async () => {
    const width = 191,
      height = 139
    const data = new Uint8Array(width * height * 3)
    // Three adjacent strips share one ramp with different noise levels.
    // The repeating chroma edges line up with each 2x2 sample group.
    let seed = 3791
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = 3 * (y * width + x)
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
        const texture = ((seed >>> 24) - 128) >> (x < 64 ? 5 : x < 128 ? 3 : 2)
        const luma = 100 + ((x + y) >> 3) + ((x + 3 * y) & 63) + texture
        data[i] = luma + ((x >> 1) & 31) - 16
        data[i + 1] = luma
        data[i + 2] = luma + ((y >> 1) & 31) - 16
      }
    const image = Image.fromRaw(data, { width, height, format: 'rgb8' })
    for (const effort of [1, 2] as const) {
      let previousError = Infinity,
        previousBytes = 0
      for (const [quality, maxBytes, maxError] of [
        [1, 700, 300],
        [72, 6000, 25],
        [83, 8000, 12],
      ] as const) {
        const file = await image.avif({ quality, effort }).toUint8Array()
        const decoded = await sharp(file).removeAlpha().raw().toBuffer()
        expect(decoded.length).toBe(data.length)
        let error = 0
        for (let i = 0; i < data.length; i++) error += ((decoded[i] ?? 0) - (data[i] ?? 0)) ** 2
        error /= data.length
        expect(error).toBeLessThan(maxError)
        expect(error).toBeLessThan(previousError)
        expect(file.length).toBeLessThan(maxBytes)
        expect(file.length).toBeGreaterThan(previousBytes)
        previousError = error
        previousBytes = file.length
      }
    }
  })

  it('preserves sharp screen edges at neighboring quality settings', async () => {
    const width = 193,
      height = 133
    const png = new PNG({ width, height })
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const p = (y * width + x) * 4
        const shade = (x < 64 || x >= 128 ? 155 : 117) + (y >> 5)
        png.data.fill(shade, p, p + 3)
        png.data[p + 3] = 255
      }
    const input = await Image.open(PNG.sync.write(png))
    for (const quality of [46, 47, 48]) {
      const file = await input.avif({ quality }).toBuffer()
      const decoded = await sharp(file).removeAlpha().raw().toBuffer()
      for (const x of [64, 128]) {
        let worstContrast = 255
        for (let y = 8; y < height - 8; y++) {
          const p = 3 * (y * width + x)
          worstContrast = Math.min(
            worstContrast,
            Math.abs((decoded[p] ?? 0) - (decoded[p - 3] ?? 0)),
          )
        }
        expect(worstContrast).toBeGreaterThan(28)
      }
    }
  })

  it('recognizes horizontal fills around finely shaded screen content', async () => {
    const width = 221,
      height = 97
    const png = new PNG({ width, height })
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const p = 4 * (y * width + x)
        const shade = y < 9 ? 54 : y >= 56 && y < 64 ? 92 : 35 + ((7 * x + 11 * y) & 127)
        png.data.fill(shade, p, p + 3)
        png.data[p + 3] = 255
      }
    const input = await Image.open(PNG.sync.write(png))
    const file = await input.avif({ quality: 95 }).toBuffer()
    const item = (await inspectAvifBitstreams(new MemorySource(file))).codedImages[0]
    if (!item) throw new Error('Missing color image')
    expect(parseAv1FrameObus(item.sequence, item.obus).header.allowScreenContentTools).toBe(true)
    const rgb = await sharp(file).removeAlpha().raw().toBuffer()
    expect(rgb[3 * (4 * width + 100)]).toBeCloseTo(54, -1)
    expect(rgb[3 * (60 * width + 100)]).toBeCloseTo(92, -1)
  })

  it.each(['photo', 'palette'] as const)(
    'streams %s content after a uniform margin',
    async (kind) => {
      const width = 193,
        height = 199
      const png = new PNG({ width, height })
      png.data.fill(255)
      for (let y = 128; y < height; y++)
        for (let x = 0; x < width; x++) {
          const p = 4 * (y * width + x)
          const shade =
            kind === 'palette'
              ? 32 + 144 * (((x >> 2) ^ (y >> 2)) & 1)
              : (13 * x + y * (x >> 5)) & 255
          png.data.fill(shade, p, p + 3)
        }
      const image = await Image.open(PNG.sync.write(png))
      const file = await image.avif().toBuffer()
      const item = (await inspectAvifBitstreams(new MemorySource(file))).codedImages[0]
      if (!item) throw new Error('Missing color image')
      const frame = parseAv1FrameObus(item.sequence, item.obus)
      expect(frame.header.allowScreenContentTools).toBe(true)
      expect(frame.header.deltaQPresent).toBe(true)
      const native = await sharp(file).removeAlpha().raw().toBuffer()
      const portable = await sharp(await (await Image.open(file)).png().toBuffer())
        .removeAlpha()
        .raw()
        .toBuffer()
      expect(portable).toEqual(native)
      expect(native[3 * width]).toBe(255)
      expect(new Set(native.subarray(3 * width * 160)).size).toBeGreaterThan(1)
    },
  )

  it('streams optional lossy alpha after complete opaque bands', async () => {
    const width = 131,
      height = 205
    const png = new PNG({ width, height })
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const p = (y * width + x) * 4
        png.data[p] = (3 * x + 7 * y) & 255
        png.data[p + 1] = (17 + y) & 255
        png.data[p + 2] = (x + y) & 255
        png.data[p + 3] = y < 131 ? 255 : (3 * x + 5 * y + (x ^ y)) & 255
      }
    const image = await Image.open(PNG.sync.write(png))
    const exact = await image.avif().toBuffer()
    const bands: number[] = []
    const reference = createHash('sha256')
    const encodeBand = Av1LossyTile.prototype.encodeBand
    const spy = vi.spyOn(Av1LossyTile.prototype, 'encodeBand').mockImplementation(function (
      this: Av1LossyTile,
      band,
      top,
      rows,
    ) {
      encodeBand.call(this, band, top, rows)
      if (band.chromaStride) return
      bands.push(top)
      expect(band.y.length).toBe(65 * band.yStride)
      reference.update(band.y.subarray(band.yStride, (rows + 1) * band.yStride))
    })
    const file = await image
      .encode('avif', { alpha: 30 })
      .toBuffer()
      .finally(() => spy.mockRestore())
    expect(bands).toEqual([0, 64, 128, 192])
    expect(file.length).toBeLessThan(exact.length)
    const inspect = async (data: Uint8Array) =>
      (await inspectAvifBitstreams(new MemorySource(data))).codedImages
    const items = await inspect(file)
    expect(items.find((i) => i.role === 'color')?.obus).toEqual(
      (await inspect(exact)).find((i) => i.role === 'color')?.obus,
    )
    const item = items.find((i) => i.role === 'alpha')
    if (!item) throw new Error('Missing alpha auxiliary')
    const frame = parseAv1FrameObus(item.sequence, item.obus)
    expect(frame.header.codedLossless).toBe(false)
    const decoded = decodeRestrictedAv1Intra(
      item.sequence,
      frame,
      () => {
        throw new Error('Unexpected alpha restoration')
      },
      (planes, header, state) => {
        const plane = planes[0].data
        if (!(plane instanceof Uint8Array)) throw new Error('Expected 8-bit alpha')
        expect(createHash('sha256').update(plane).digest('hex')).toBe(reference.digest('hex'))
        return applyAv1DeblockAndCdef(planes, header, state)
      },
    )
    const alpha = await sharp(file).extractChannel('alpha').raw().toBuffer()
    // FFmpeg/libdav1d decoding of the monochrome auxiliary (stream 1).
    expect(createHash('sha256').update(alpha).digest('hex')).toBe(
      '9e4e889099b34a204d9ea3db6585830418111d4959a6baa1fb507e5ca8d789ef',
    )
    if (!(decoded.y instanceof Uint8Array)) throw new Error('Expected 8-bit alpha')
    for (let y = 0; y < height; y++)
      expect(
        alpha
          .subarray(y * width, (y + 1) * width)
          .equals(decoded.y.subarray(y * decoded.yStride, y * decoded.yStride + width)),
      ).toBe(true)
    const fine = await image.avif({ alpha: 85 }).toBuffer()
    expect(fine.length).toBeGreaterThan(file.length)
    expect(
      createHash('sha256')
        .update(await sharp(fine).extractChannel('alpha').raw().toBuffer())
        .digest('hex'),
    ).toBe('c84ca0428e9a4e9fbe7a63d53bec84721779b24f8ec97b8391b5bb764d60377c')
    expect(await image.avif({ lossless: true, alpha: 30 }).toBuffer()).toEqual(
      await image.avif({ lossless: true }).toBuffer(),
    )
    expect(
      (await inspect(await image.avif({ alpha: 30, background: '#ffffff' }).toBuffer())).some(
        (i) => i.role === 'alpha',
      ),
    ).toBe(false)
  })

  it('omits the lossy alpha item for fully opaque input', async () => {
    const png = new PNG({ width: 3, height: 133 })
    png.data.fill(255)
    const image = await Image.open(PNG.sync.write(png))
    const opaque = await image.avif({ alpha: 30 }).toBuffer()
    expect(opaque).toEqual(await image.avif().toBuffer())
    const { codedImages } = await inspectAvifBitstreams(new MemorySource(opaque))
    expect(codedImages.map((item) => item.role)).toEqual(['color'])
  })

  it('passes both AVIF options through the generic and named public APIs', async () => {
    const png = new PNG({ width: 32, height: 24 })
    for (let i = 0; i < png.data.length; i++) png.data[i] = (i * 37 + (i >> 5)) & 255
    const img = await Image.open(PNG.sync.write(png))
    const coarse = await img.avif({ quality: 15 }).toBuffer()
    const fine = await img.avif({ quality: 92 }).toBuffer()
    expect(fine.length).toBeGreaterThan(coarse.length)
    expect(await img.encode('avif', { quality: 15 }).toBuffer()).toEqual(coarse)
    expect(await img.avif().toBuffer()).toEqual(
      await img.encode('avif', { quality: 72 }).toBuffer(),
    )
    expect(await img.avif({ lossless: true, quality: 1 }).toBuffer()).toEqual(
      await img.encode('avif', { lossless: true }).toBuffer(),
    )
    const refined = await img.avif({ quality: 72, effort: 2 }).toBuffer()
    expect(refined).toEqual(await img.encode('avif', { effort: 2 }).toBuffer())
    expect(refined).not.toEqual(await img.avif({ effort: 1 }).toBuffer())
    for (const effort of [0, 1.5, 3]) expect(() => img.avif({ effort })).toThrow(/effort/)
    for (const quality of [0, 101, NaN, 0.5]) expect(() => img.avif({ quality })).toThrow(/quality/)
    for (const alpha of [0, 101, NaN, 1.5])
      expect(() => img.avif({ alpha })).toThrow(/alpha quality/)
    for (const format of ['bmp', 'tga'])
      expect(() => Reflect.apply(img.encode, img, [format, { alpha: 50 }])).toThrow(/alpha/)
    expect(() => Reflect.apply(img.encode, img, ['avif', { alpha: true }])).toThrow(/alpha quality/)
    for (const options of [{ alpha: '85' }, { quality: '70' }, { lossless: 1 }, { effort: '2' }])
      await expect(
        createAvifEncoder(new Uint8ArraySink(), {
          width: 1,
          height: 1,
          pixelFormat: 'gray8',
          options,
        }),
      ).rejects.toThrow()
  })
})
