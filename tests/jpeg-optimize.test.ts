import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { createImageLibrary as createBrowserImageLibrary } from '../src/browser.ts'
import { parseJpegCoefficientImage } from '../src/codecs/jpeg-coefficients.ts'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { netpbmCodec } from '../src/codecs/netpbm.ts'
import { createImageLibrary, defaultImageLimits } from '../src/index.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'

const library = createImageLibrary([netpbmCodec, jpegCodec])
const width = 67
const height = 53
const pixels = Buffer.alloc(width * height * 3)
for (let y = 0; y < height; y += 1) {
  for (let x = 0; x < width; x += 1) {
    const offset = (y * width + x) * 3
    // Start with a flat strip so later MCUs need symbols absent from a short sample.
    const detail = x > 21 || y > 15
    pixels[offset] = detail ? (x * 7 + y * 3) & 255 : 255
    pixels[offset + 1] = detail ? (x * 13) & 255 : 255
    pixels[offset + 2] = detail ? (y * 11) & 255 : 255
  }
}
const source = Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), pixels])
const rgb = (file: Uint8Array) => sharp(file, { failOn: 'warning' }).removeAlpha().raw().toBuffer()
const native = async (file: Uint8Array) =>
  (await library.open(file, { tolerantDecoding: false })).ppm().toBuffer()

describe('optimized JPEG encoding', () => {
  it.each(['420', '422', '444'] as const)(
    'preserves the optimized coefficients through both scan modes with %s sampling',
    async (chromaSubsampling) => {
      const opened = await library.open(source)
      const options = { quality: 85, chromaSubsampling, restartInterval: 2, optimize: true }
      const baseline = await opened.jpeg(options).toBuffer()
      const progressive = await opened.jpeg({ ...options, progressive: true }).toBuffer()
      expect(await opened.encode('jpeg', options).toBuffer()).toEqual(baseline)
      const reference = await native(baseline)
      expect(await native(baseline)).toEqual(reference)
      expect(await native(progressive)).toEqual(reference)
      const independent = await rgb(baseline)
      expect(await rgb(progressive)).toEqual(independent)
      const decoded = reference.subarray(reference.length - pixels.length)
      let error = 0
      for (let i = 0; i < pixels.length; i += 1)
        error += ((decoded[i] ?? 0) - (independent[i] ?? 0)) ** 2
      expect(10 * Math.log10((255 ** 2 * pixels.length) / error)).toBeGreaterThan(50)
    },
  )

  it('keeps partial, full and empty Huffman samples equivalent across restart boundaries', async () => {
    const opened = await library.open(source)
    const options = {
      quality: 100,
      chromaSubsampling: '420' as const,
      restartInterval: 2,
      optimize: true,
    }
    const expected = await opened.jpeg(options).toBuffer()
    for (const maxDecodedBytes of [1, 768, 1536, 2304]) {
      const sink = new Uint8ArraySink()
      const encoder = await jpegCodec.createEncoder?.(sink, {
        width,
        height,
        pixelFormat: 'rgb8',
        options,
        limits: { ...defaultImageLimits, maxDecodedBytes },
      })
      if (!encoder) throw Error('JPEG encoder unavailable')
      await encoder.write({
        x: 0,
        y: 0,
        width,
        height,
        format: 'rgb8',
        data: pixels,
        stride: width * 3,
      })
      await encoder.finish()
      const result = sink.toUint8Array()
      expect(await rgb(result)).toEqual(await rgb(expected))
      expect(await native(result)).toEqual(await native(expected))
    }
  })

  it('writes the same optimized JPEG through the browser Blob API', async () => {
    const browser = createBrowserImageLibrary([netpbmCodec, jpegCodec])
    const opened = await browser.open(new Blob([Uint8Array.from(source)]))
    const options = { quality: 80, optimize: true }
    const expected = await (await library.open(source)).jpeg(options).toBuffer()
    expect(await opened.encode('jpeg', options).toUint8Array()).toEqual(Uint8Array.from(expected))
  })

  it('retains the expected pixels when a noisy prefix is followed by flat regions', async () => {
    const w = 257
    const h = 129
    let state = 37
    const rgbBytes = Buffer.alloc(w * h * 3)
    for (let i = 0; i < w * 80 * 3; i += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      rgbBytes[i] = state >>> 24
    }
    const options = { optimize: true, quality: 80, restartInterval: 3 }
    const data = Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), rgbBytes])
    const opened = await library.open(data)
    const complete = await opened.jpeg(options).toBuffer()
    const sink = new Uint8ArraySink()
    const enc = await jpegCodec.createEncoder?.(sink, {
      width: w,
      height: h,
      pixelFormat: 'rgb8',
      options,
      limits: { ...defaultImageLimits, maxDecodedBytes: 64 * 1024 },
    })
    if (!enc) throw Error('JPEG encoder unavailable')
    await enc.write({
      x: 0,
      y: 0,
      width: w,
      height: h,
      format: 'rgb8',
      data: rgbBytes,
      stride: w * 3,
    })
    await enc.finish()
    expect(await native(sink.toUint8Array())).toEqual(await native(complete))
    expect(await rgb(sink.toUint8Array())).toEqual(await rgb(complete))
  })

  it('keeps ordinary bytes and honors explicit subsampling at the fine end of the quality scale', async () => {
    const image = await library.open(source)
    const ordinary = await image.jpeg({ quality: 95 }).toBuffer()
    expect(await image.jpeg({ quality: 95, optimize: false }).toBuffer()).toEqual(ordinary)
    expect((await (await library.open(ordinary)).metadata()).chromaSubsampling).toBe('420')
    const optimized = await image.jpeg({ quality: 95, optimize: true }).toBuffer()
    expect((await (await library.open(optimized)).metadata()).chromaSubsampling).toBe('444')
    const explicit = await image
      .jpeg({ quality: 95, optimize: true, chromaSubsampling: '422' })
      .toBuffer()
    expect((await (await library.open(explicit)).metadata()).chromaSubsampling).toBe('422')
    expect(() => image.jpeg({ preserveCoefficients: true, optimize: true })).toThrow(
      'excludes re-encode settings',
    )
    expect(() => Reflect.apply(image.jpeg, image, [{ optimize: 1 }])).toThrow(
      'JPEG optimize must be a boolean',
    )
  })

  it('preserves the ordinary progressive stream across partial MCUs and predictor resets', async () => {
    const w = 19
    const h = 37
    let state = 91
    const raster = Buffer.from(
      Uint8Array.from({ length: w * h * 3 }, (_, i) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        return i % 127 < 23 ? 128 : state >>> 24
      }),
    )
    const image = await library.open(Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), raster]))
    // These ordinary-encoder hashes come from the fixed base revision.
    for (const [chromaSubsampling, expected] of [
      ['444', '796dfb464f39e018a553781f1fc6e1e7951fc08b760dbd6ce3c1256bf81728ec'],
      ['422', '3094c56d79aed1df3c22361133c80f6fce934d19bb34d5dd8e28469a7a8e3606'],
      ['420', '1789adcef364fc2bb9008d16b2ac59165da7165d2941403b23fc6e77e61ef4a6'],
    ] as const) {
      const file = await image
        .jpeg({ progressive: true, quality: 99, restartInterval: 3, chromaSubsampling })
        .toBuffer()
      expect(createHash('sha256').update(file).digest('hex')).toBe(expected)
    }
  })

  it('keeps ordinary constant blocks exact at DC rounding ties and restart markers', async () => {
    const width = 128
    const height = 256
    const raster = Buffer.alloc(width * height * 3)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const tile = ((y >>> 3) * 16 + (x >>> 3)) & 255
        const offset = (y * width + x) * 3
        raster[offset] = y < 128 ? tile : (tile * 13) & 255
        raster[offset + 1] = y < 128 ? tile : (tile * 37 + 73) & 255
        raster[offset + 2] = y < 128 ? tile : (tile * 83 + 146) & 255
      }
    }
    // At quality 50 the gray tiles cover every integer sample and every odd DC half-step.
    const image = await library.open(
      Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), raster]),
    )
    const file = await image
      .jpeg({ quality: 50, chromaSubsampling: '444', restartInterval: 17 })
      .toBuffer()
    expect(createHash('sha256').update(file).digest('hex')).toBe(
      '2e091f8c987b66beca08d18f4d8fe2099b1a9c9738b717bcf4eed9e6509c738d',
    )
  })

  it('retains high-contrast edge detail across scan modes and restart markers', async () => {
    const w = 81
    const h = 39
    const raster = Buffer.from(
      Uint8Array.from({ length: w * h }, (_, i) => {
        const x = i % w
        const y = Math.floor(i / w)
        if (x < 24) return (x + y) % 2 ? 250 : 5
        return (x % 13 < 3 && y % 17 < 12) || y % 17 === 12 ? 12 : 247
      }),
    )
    const image = await library.open(Buffer.concat([Buffer.from(`P5\n${w} ${h}\n255\n`), raster]))
    for (const quality of [70, 99]) {
      const options = { optimize: true, quality, restartInterval: 5 }
      const sequential = await image.jpeg(options).toBuffer()
      const progressive = await image.jpeg({ ...options, progressive: true }).toBuffer()
      const decoded = await sharp(sequential).greyscale().raw().toBuffer()
      expect(decoded).toEqual(await sharp(progressive).greyscale().raw().toBuffer())
      expect(await native(sequential)).toEqual(await native(progressive))
      let squaredError = 0
      for (let i = 0; i < raster.length; i += 1) {
        squaredError += ((decoded[i] ?? 0) - (raster[i] ?? 0)) ** 2
      }
      // Uniform attenuation of these dark strokes gives MSE above 76 at quality 70.
      expect(squaredError / raster.length).toBeLessThan(quality === 70 ? 74 : 1)
    }
  })

  it('selects finer strokes from a nonuniform flat strip regardless of write boundaries', async () => {
    const w = 97
    const h = 23
    const raster = Uint8Array.from({ length: w * h }, (_, i) =>
      i >= 8 * w ? (i * 17 + (i % 9) * 31) & 255 : Math.floor((i % w) / 11) % 2 ? 25 : 218,
    )
    async function encode(
      data: Uint8Array,
      rowsPerWrite: number,
      progressive = false,
      maxDecodedBytes = defaultImageLimits.maxDecodedBytes,
    ) {
      const sink = new Uint8ArraySink()
      const encoder = await jpegCodec.createEncoder?.(sink, {
        width: w,
        height: h,
        pixelFormat: 'gray8',
        options: { quality: 75, optimize: true, progressive, restartInterval: 2 },
        limits: { ...defaultImageLimits, maxDecodedBytes },
      })
      if (!encoder) throw Error('JPEG encoder unavailable')
      for (let y = 0; y < h; y += rowsPerWrite) {
        const rows = Math.min(rowsPerWrite, h - y)
        await encoder.write({
          x: 0,
          y,
          width: w,
          height: rows,
          stride: w,
          format: 'gray8',
          data: data.subarray(y * w, (y + rows) * w),
        })
      }
      await encoder.finish()
      return sink.toUint8Array()
    }
    async function highestFrequencyStep(file: Uint8Array) {
      const image = await parseJpegCoefficientImage(
        new MemorySource(file),
        defaultImageLimits,
        65536,
      )
      const step = image?.components[0]?.quantization[63]
      if (step === undefined) throw Error('Missing luminance quantization table')
      return step
    }
    const stripes = await encode(raster, h)
    expect(await encode(raster, 1)).toEqual(stripes)
    const decoded = await native(stripes)
    expect(await native(await encode(raster, 7, true))).toEqual(decoded)
    for (const limit of [0, 256]) {
      expect(await native(await encode(raster, 5, false, limit))).toEqual(decoded)
    }
    const blankMargin = raster.slice()
    blankMargin.fill(218, 0, 8 * w)
    expect(await highestFrequencyStep(stripes)).toBeLessThan(
      await highestFrequencyStep(await encode(blankMargin, 3)),
    )
  })

  it.each([1, 253])(
    'limits ringing on the flat side of strokes at gray level %i',
    async (background) => {
      const w = 193
      const h = 67
      const raster = Buffer.from(
        Uint8Array.from({ length: w * h }, (_, i) => {
          const y = Math.floor(i / w)
          const position = (4 * (i % w) + y) % 80
          const coverage = y % 17 < 13 ? Math.max(0, Math.min(4, position, 17 - position)) / 4 : 0
          return Math.round(background + (background < 128 ? 228 : -228) * coverage)
        }),
      )
      const image = await library.open(
        Buffer.concat([
          Buffer.from(`P5
${w} ${h}
255
`),
          raster,
        ]),
      )
      const options = { quality: 55, optimize: true, restartInterval: 3 }
      const file = await image.jpeg(options).toBuffer()
      const decoded = await sharp(file, { failOn: 'warning' }).greyscale().raw().toBuffer()
      expect(await native(file)).toEqual(
        await native(await image.jpeg({ ...options, progressive: true }).toBuffer()),
      )
      let squaredError = 0
      let flatPixels = 0
      for (let i = 0; i < raster.length; i++) {
        if (raster[i] !== background) continue
        squaredError += ((decoded[i] ?? 0) - background) ** 2
        flatPixels++
      }
      // The same quantization without edge extension gives mean squared error above 29.
      expect(squaredError / flatPixels).toBeLessThan(23)
      expect(file.length).toBeLessThan(2800)
    },
  )

  it('encodes a flat one-component image with one-symbol tables', async () => {
    const image = await library.open(
      Buffer.concat([Buffer.from('P5\n64 64\n255\n'), Buffer.alloc(4096, 128)]),
    )
    const file = await image.jpeg({ optimize: true }).toBuffer()
    expect(file.length).toBeLessThan((await image.jpeg().toBuffer()).length)
    expect(await sharp(file).greyscale().raw().toBuffer()).toEqual(Buffer.alloc(4096, 128))
    expect((await native(file)).subarray(-4096 * 3)).toEqual(Buffer.alloc(4096 * 3, 128))
  })
})
