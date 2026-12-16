import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import decodeAvif, { init as initAvif } from '@jsquash/avif/decode.js'
import { expect, test } from '@playwright/test'
import sharp from 'sharp'
import { loadBundles } from './load-bundles.ts'

declare const library: typeof import('../src/browser.ts')
declare const avif: typeof import('../src/codec-entries/avif.ts')
declare const png: typeof import('../src/codec-entries/png.ts')
declare const photo: typeof import('../src/photo-metadata.ts')

test.beforeEach(async ({ page }) => {
  // WebCodecs needs a secure context. Serve the page locally without a network request.
  const url = 'http://localhost/avif-test'
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  )
  await page.goto(url)
  await loadBundles(page, {
    library: 'src/browser.ts',
    avif: 'src/codec-entries/avif.ts',
    png: 'src/codec-entries/png.ts',
  })
})

test('writes 10-bit and 12-bit RGB and alpha that jSquash decodes exactly', async ({ page }) => {
  const wasm = await readFile(
    new URL('codec/dec/avif_dec.wasm', import.meta.resolve('@jsquash/avif')),
  )
  await initAvif({ wasmBinary: Uint8Array.from(wasm).buffer })
  const width = 7,
    height = 71
  const pixels = Uint16Array.from({ length: width * height * 4 }, (_, i) => 1229 * i + 1764)
  for (const bitDepth of [10, 12] as const) {
    const bytes = await page.evaluate(
      async ({ data, width, height, bitDepth }) => {
        const images = library.createImageLibrary([avif.avifCodec])
        const image = images.fromRaw(Uint16Array.from(data), { width, height, format: 'rgba16' })
        return [...(await image.avif({ bitDepth, lossless: 'rgb' }).toUint8Array())]
      },
      { data: [...pixels], width, height, bitDepth },
    )
    const result = await decodeAvif(Uint8Array.from(bytes).buffer, { bitDepth })
    const max = (1 << bitDepth) - 1
    expect(result?.data).toEqual(pixels.map((sample) => Math.round((sample * max) / 65535)))
  }
})

test('selects repeated AV1 frames through a range and an independent seek', async ({ page }) => {
  const input = await readFile('test-fixtures/avif/show-existing.avif')
  const result = await page.evaluate(
    async (bytes) => {
      const images = library.createImageLibrary([avif.avifCodec, png.pngCodec])
      const file = Uint8Array.from(bytes)
      const range = await images.open(file, { animated: true, frameRange: { start: 2, count: 2 } })
      const apng = await range.png().toUint8Array()
      const seek = await (await images.open(file, { frame: 3 })).toRaw()
      const second = await (await images.open(apng, { frame: 1 })).toRaw()
      return [[...seek.data], [...second.data]]
    },
    [...input],
  )
  const gray = Array.from({ length: 32 * 32 * 4 }, (_, i) => (i % 4 === 3 ? 255 : 96))
  expect(result).toEqual([gray, gray])
})

test('transcodes independent AVIF samples to animated PNG', async ({ page }) => {
  const bytes = await readFile('test-fixtures/avif/independent.avif')
  const result = await page.evaluate(
    async (input) => {
      const images = library.createImageLibrary([avif.avifCodec, png.pngCodec])
      const animation = await images.open(Uint8Array.from(input), { animated: true })
      const saved = await animation.png().toUint8Array()
      const metadata = await (await images.open(saved)).metadata()
      const last = await (await images.open(saved, { frame: 5 })).toRaw()
      return { frames: metadata.frames, pixels: [...last.data] }
    },
    [...bytes],
  )
  expect(result.frames).toBe(6)
  expect(createHash('sha256').update(Uint8Array.from(result.pixels)).digest('hex')).toBe(
    '2ba4440cf29369ddf55ab6d039403ae05fbf2df76d4bbd3945b6960e4cd95624',
  )
})

test('decodes AV1 timing and frame IDs and crops a transformed alpha grid', async ({ page }) => {
  const timed = await readFile('test-fixtures/avif/timing-frame-id.avif')
  const grid = await readFile(
    'benchmark/corpus/files/avif/libavif-imir-clap-irot-grid-alpha-160x160.avif',
  )
  const result = await page.evaluate(
    async ({ timed, grid }) => {
      const images = library.createImageLibrary([avif.avifCodec])
      const first = await (await images.open(Uint8Array.from(timed))).toRaw()
      const second = await (await images.open(Uint8Array.from(grid)))
        .crop({ x: 7, y: 5, width: 101, height: 85 })
        .toRaw()
      return [[...first.data], [...second.data]]
    },
    { timed: [...timed], grid: [...grid] },
  )
  expect(
    result.map((bytes) => createHash('sha256').update(Uint8Array.from(bytes)).digest('hex')),
  ).toEqual([
    'bad26ef17443cbf500099e890ef0bba05041420f63d88746826d2356181e3489',
    '3941caacb2c41a5a891488a0279f236c391f04b769bd51693fcd1f352c4275df',
  ])
})

test('reads still AVIF XMP and encodes lossy 4:4:4 with exact alpha', async ({ page }) => {
  await loadBundles(page, { photo: 'src/photo-metadata.ts' })
  const text =
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="AVIF"/></rdf:RDF>'
  const width = 35,
    height = 131
  const data = Uint8Array.from({ length: width * height * 4 }, (_, i) =>
    i % 4 === 3 && i < width * 4 * 100 ? 255 : i % 251,
  )
  const bytes = await sharp(data, { raw: { width, height, channels: 4 } })
    .withXmp(text)
    .avif({ lossless: true })
    .toBuffer()
  const result = await page.evaluate(
    async (input) => {
      const bytes = Uint8Array.from(input)
      const images = library.createImageLibrary([avif.avifCodec])
      const image = await images.open(bytes)
      const encoded = await image.avif({ chromaSubsampling: '444' }).toUint8Array()
      const output = await images.open(encoded)
      return {
        xmp: await photo.readXmp(bytes),
        stripped: await photo.readXmp(encoded),
        preserved: await photo.readXmp(await image.keepXmp().avif({ tileSize: 64 }).toUint8Array()),
        metadata: await output.metadata(),
        bytes: [...encoded],
        pixels: [...(await output.toRaw()).data],
      }
    },
    [...bytes],
  )
  expect(result.xmp).toBe(text)
  expect(result.stripped).toBeUndefined()
  expect(result.preserved).toBe(text)
  expect(result.metadata).toMatchObject({ width, height, hasAlpha: true, chromaSubsampling: '444' })
  const oracle = await sharp(Uint8Array.from(result.bytes)).raw().toBuffer()
  expect(Buffer.from(result.pixels).equals(oracle)).toBe(true)
  expect(oracle.filter((_, i) => i % 4 === 3)).toEqual(
    Buffer.from(data.filter((_, i) => i % 4 === 3)),
  )
})

test('retains the chosen sample depth through browser AVIF and PNG', async ({ page }) => {
  const samples = Uint16Array.from({ length: 13 * 9 * 4 }, (_, i) => i * 997 + 613)
  const result = await page.evaluate(
    async (pixels) => {
      const images = library.createImageLibrary([avif.avifCodec, png.pngCodec])
      const source = images.fromRaw(Uint16Array.from(pixels), {
        width: 13,
        height: 9,
        format: 'rgba16',
      })
      const encoded = await source.avif({ bitDepth: 12, lossless: 'rgb' }).toUint8Array()
      const preserved = await images.open(encoded, { colorOutput: 'preserve' })
      const output = await (await images.open(await preserved.png().toUint8Array())).toRaw()
      const lossy = await source
        .avif({ bitDepth: 10, quality: 89, chromaSubsampling: '444' })
        .toUint8Array()
      const decoded = await (await images.open(lossy, { colorOutput: 'preserve' })).toRaw()
      return {
        format: output.format,
        samples: [...output.data],
        lossy: [...lossy],
        alpha: [...decoded.data.filter((_, i) => i % 4 === 3)],
      }
    },
    [...samples],
  )
  expect(await sharp(Uint8Array.from(result.lossy)).metadata()).toMatchObject({
    bitsPerSample: 10,
    hasAlpha: true,
  })
  expect(result.alpha).toEqual([
    ...samples
      .filter((_, i) => i % 4 === 3)
      .map((value) => Math.round((Math.round((value * 1023) / 65535) * 65535) / 1023)),
  ])
  expect(result.format).toBe('rgba16')
  expect(result.samples).toEqual([
    ...samples.map((value) => Math.round((Math.round((value * 4095) / 65535) * 65535) / 4095)),
  ])
})

test('re-encodes an AVIF range that the browser plays with the requested delays', async ({
  page,
  browserName,
}) => {
  const bytes = await readFile('test-fixtures/avif/independent.avif')
  const result = await page.evaluate(
    async (input) => {
      const images = library.createImageLibrary([avif.avifCodec])
      const file = Uint8Array.from(input)
      const source = await images.open(file, {
        animated: true,
        frameRange: { start: 1, count: 3 },
        delayMs: [60, 80, 90],
      })
      const encoded = await source.encode('avif', { lossless: 'rgb', loop: 3 }).toUint8Array()
      const timeline = await avif.avifCodec.createAnimationDecoder?.(
        new library.MemorySource(encoded),
        library.defaultImageLimits,
      )
      const plays = timeline?.loop
      const expected = []
      const actual = []
      for (let frame = 0; frame < 3; frame++) {
        expected.push([...(await (await images.open(file, { frame: frame + 1 })).toRaw()).data])
        actual.push([...(await (await images.open(encoded, { frame })).toRaw()).data])
      }
      if (!globalThis.ImageDecoder || !(await ImageDecoder.isTypeSupported('image/avif')))
        return { expected, actual, plays }
      const decoder = new ImageDecoder({
        type: 'image/avif',
        data: Uint8Array.from(encoded),
        preferAnimation: true,
      })
      try {
        await decoder.tracks.ready
        const track = decoder.tracks.selectedTrack
        const canvas = new OffscreenCanvas(48, 32).getContext('2d')
        if (!track || !canvas) throw new Error('Missing AVIF track or canvas')
        const pixels = []
        const durations = []
        for (let frameIndex = 0; frameIndex < track.frameCount; frameIndex++) {
          const { image } = await decoder.decode({ frameIndex })
          try {
            canvas.drawImage(image, 0, 0)
            pixels.push([...canvas.getImageData(0, 0, 48, 32).data])
            durations.push(image.duration)
          } finally {
            image.close()
          }
        }
        return {
          expected,
          actual,
          plays,
          native: { pixels, durations, repeats: track.repetitionCount },
        }
      } finally {
        decoder.close()
      }
    },
    [...bytes],
  )
  expect(result.plays).toBe(3)
  expect(result.actual).toEqual(result.expected)
  if (browserName === 'chromium' || result.native) {
    expect(result.native?.durations).toEqual([60000, 80000, 90000])
    // WebKit can report -1 when it cannot expose AVIF repetition metadata.
    if (browserName !== 'webkit' || result.native?.repeats !== -1)
      expect(result.native?.repeats).toBe(2)
    expect(result.native?.pixels).toEqual(result.expected)
  }
})

test('seeks a warped AVIF frame and writes a grid across the image edges', async ({ page }) => {
  const bytes = await readFile('test-fixtures/avif/rotation-motion.avif')
  const { pixels, encoded } = await page.evaluate(
    async (input) => {
      const images = library.createImageLibrary([avif.avifCodec])
      const frame = await images.open(Uint8Array.from(input), { frame: 1 })
      const pixels = (await frame.toRaw()).data
      const encoded = await frame
        .resize({ width: 73 })
        .avif({ tileSize: 64, lossless: 'rgb' })
        .toUint8Array()
      const crop = { x: 62, y: 62, width: 8, height: 8 }
      const actual = await (await images.open(encoded)).crop(crop).toRaw()
      const expected = await frame.resize({ width: 73 }).crop(crop).toRaw()
      if (!actual.data.every((sample, i) => sample === expected.data[i]))
        throw new Error('Grid seam differs')
      return { pixels: [...pixels], encoded: [...encoded] }
    },
    [...bytes],
  )
  expect(createHash('sha256').update(Uint8Array.from(pixels)).digest('hex')).toBe(
    'e7b3c7060d930d8907e382c04831b64a589dbe3cdbddadadf41f270ede2ce766',
  )
  expect(await sharp(Uint8Array.from(encoded)).metadata()).toMatchObject({ width: 73, height: 73 })
})

test('displays only the eight timed AVIF frames when color and alpha have hidden references', async ({
  page,
}) => {
  const input = await readFile('test-fixtures/avif/hidden-alpha.avif')
  const pixels = await page.evaluate(
    async (bytes) => {
      const timeline = await avif.avifCodec.createAnimationDecoder?.(
        new library.MemorySource(Uint8Array.from(bytes)),
        library.defaultImageLimits,
      )
      if (timeline?.frameCount !== 8) throw new Error('Incorrect AVIF frame count')
      const pixels: number[] = []
      for await (const frame of timeline.frames()) {
        for await (const block of frame.decode()) pixels.push(...block.data)
      }
      return pixels
    },
    [...input],
  )
  expect(createHash('sha256').update(Uint8Array.from(pixels)).digest('hex')).toBe(
    'b78ea73cb8cade5054878468a9ea86574ab39559ec8298542bfc64f5fb4857d9',
  )
})

declare const hdr: typeof import('../src/hdr/index.ts')
test('writes Rec. 2020 PQ and HLG AVIF from linear floats', async ({ page }) => {
  await loadBundles(page, { hdr: 'src/hdr/index.ts' })
  for (const transfer of ['pq', 'hlg'] as const) {
    const result = await page.evaluate(async (transfer) => {
      const images = library.createImageLibrary([avif.avifCodec])
      const data = Float32Array.from({ length: 32 * 8 * 3 }, (_, i) =>
        Math.floor(i / 3) % 32 < 16 ? 0 : 2,
      )
      const bytes = await hdr.encodeHdrAvif(
        { width: 32, height: 8, data, pixelFormat: 'rgbf32', primaries: 'srgb' },
        { transfer, bitDepth: 12 },
      )
      const image = await images.open(bytes)
      const raw = await image.toRaw()
      return { metadata: await image.metadata(), black: raw.data[0], white: raw.data[31 * 4] }
    }, transfer)
    expect(result.metadata).toMatchObject({
      width: 32,
      height: 8,
      bitDepth: 12,
      colorProfile: {
        primaries: 9,
        transferCharacteristics: transfer === 'pq' ? 16 : 18,
        matrixCoefficients: 9,
      },
    })
    expect(result.black).toBeLessThan(5)
    expect(result.white).toBeGreaterThan(170)
  }
})

test('seeks compound AVIF frames and encodes a lossless inter-frame animation', async ({
  page,
}) => {
  const bytes = await readFile('test-fixtures/avif/compound-pan.avif')
  const result = await page.evaluate(
    async (input) => {
      const images = library.createImageLibrary([avif.avifCodec])
      const file = Uint8Array.from(input)
      const animation = await images.open(file, { animated: true })
      const encoded = await animation.avif({ lossless: 'rgb', keyFrameInterval: 5 }).toUint8Array()
      const selected = await images.open(encoded, { frame: 6 })
      return {
        pixels: [...(await selected.toRaw()).data],
        frames: (await (await images.open(encoded)).metadata()).frames,
      }
    },
    [...bytes],
  )
  expect(result.frames).toBe(8)
  expect(result.pixels).toEqual(
    Array.from({ length: 32 * 32 * 4 }, (_, i) =>
      i % 4 === 3 ? 255 : 38 + ((i >> 2) % 32) + (i >> 7),
    ),
  )
})

test('decodes a dependent spatial enhancement and keeps AVIF grids deterministic with threads enabled', async ({
  page,
}) => {
  const bytes = await readFile('benchmark/corpus/files/avif/tiger-3layer-3res.avif')
  const result = await page.evaluate(
    async (input) => {
      const images = library.createImageLibrary([avif.avifCodec])
      const file = Uint8Array.from(input)
      const source = await images.open(file)
      const raw = await source.toRaw()
      const digest = await crypto.subtle.digest('SHA-256', Uint8Array.from(raw.data))
      const encode = async (threads: number) => {
        const image = await images.open(file, { threads })
        return image
          .crop({ x: 7, y: 5, width: 130, height: 101 })
          .avif({ tileSize: 64 })
          .toUint8Array()
      }
      const one = await encode(1)
      const four = await encode(4)
      return {
        hash: [...new Uint8Array(digest)],
        equal: one.length === four.length && one.every((value, i) => value === four[i]),
      }
    },
    [...bytes],
  )
  expect(Buffer.from(result.hash).toString('hex')).toBe(
    '71ca4c9f887e0a514d5e73e05061732256457f04b290e6b8bb17a894b4460bd8',
  )
  expect(result.equal).toBe(true)
})

test('re-encodes AVIF film grain as lossy motion frames with repeatable seeks', async ({
  page,
  browserName,
}) => {
  const bytes = await readFile('test-fixtures/avif/grain-motion.avif')
  const result = await page.evaluate(
    async (input) => {
      const images = library.createImageLibrary([avif.avifCodec])
      const animation = await images.open(Uint8Array.from(input), { animated: true })
      const encoded = await animation
        .avif({ quality: 78, keyFrameInterval: 3, chromaSubsampling: '444' })
        .toUint8Array()
      const timeline = await avif.avifCodec.createAnimationDecoder?.(
        new library.MemorySource(encoded),
        library.defaultImageLimits,
      )
      if (!timeline) throw new Error('Missing AVIF timeline')
      const hashes = []
      for await (const frame of timeline.frames()) {
        const picture = new Uint8Array(64 * 64 * 4)
        for await (const block of frame.decode()) picture.set(block.data, block.y * 64 * 4)
        const seek = await (await images.open(encoded, { frame: frame.index })).toRaw()
        if (!picture.every((value, index) => value === seek.data[index]))
          throw new Error('AVIF seek differs from playback')
        hashes.push([...new Uint8Array(await crypto.subtle.digest('SHA-256', picture))])
      }
      if (!globalThis.ImageDecoder || !(await ImageDecoder.isTypeSupported('image/avif')))
        return { hashes }
      const decoder = new ImageDecoder({
        type: 'image/avif',
        data: Uint8Array.from(encoded),
        preferAnimation: true,
      })
      try {
        const { image } = await decoder.decode({ frameIndex: 2 })
        const size = [image.displayWidth, image.displayHeight]
        image.close()
        return { hashes, size }
      } finally {
        decoder.close()
      }
    },
    [...bytes],
  )
  expect(new Set(result.hashes.map((hash) => hash.join(','))).size).toBe(3)
  if (browserName === 'chromium') expect(result.size).toEqual([64, 64])
})

test('round trips AVIF Display P3 base, alpha and RGB gain samples in a browser', async ({
  page,
}) => {
  await loadBundles(page, { hdr: 'src/hdr/index.ts' })
  const jpeg = await readFile('benchmark/corpus/files/hdr-surgery-synthetic-rgb-progressive.jpg')
  const bytes = await page.evaluate(
    async (input) => {
      const image = await hdr.openGainMapImage(Uint8Array.from(input))
      const original = image.inspection().metadata
      image.close()
      const size = { width: 16, height: 12 }
      const metadata = hdr.normalizeGainMapMetadata({
        ...original,
        baseDimensions: size,
        gainMapDimensions: size,
        baseColor: { ...original.baseColor, primaries: 'display-p3', alpha: 'straight' },
        alternateColor: { ...original.alternateColor, primaries: 'display-p3' },
      })
      const base = {
        ...size,
        channels: 4 as const,
        data: Uint8Array.from({ length: 16 * 12 * 4 }, (_, i) => i * 61),
      }
      const gainMap = {
        ...size,
        channels: 3 as const,
        data: Uint8Array.from({ length: 16 * 12 * 3 }, (_, i) => i * 73),
      }
      const encoded = await hdr.assembleGainMapAvif({ base, gainMap, metadata })
      const opened = await hdr.openGainMapImage(encoded)
      try {
        const decoded = await opened.previewTransformedComponents()
        if (!gainMap.data.every((v, i) => decoded.gainMap.data[i] === v))
          throw new Error('Changed RGB gain samples')
        if (!base.data.every((v, i) => decoded.base.data[i] === v))
          throw new Error('Changed RGBA samples')
        return [...encoded]
      } finally {
        opened.close()
      }
    },
    [...jpeg],
  )
  expect(await sharp(Uint8Array.from(bytes)).raw().toBuffer()).toEqual(
    Buffer.from(Uint8Array.from({ length: 16 * 12 * 4 }, (_, i) => i * 61)),
  )
})
