import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { Uint8ArraySink } from '../src/index.ts'
import { writePhotoMetadata } from '../src/photo-metadata.ts'
import { pngWithChunk, pngWithIcc } from '../tests/helpers/jpegxl-untagged-input.ts'
import { displayP3RgbProfile } from '../tests/icc-fixtures.ts'
import { Image } from '../tests/image-library.ts'
import { loadBundles } from './load-bundles.ts'

declare const library: typeof import('../src/browser.ts')
declare const png: typeof import('../src/codec-entries/png.ts')
declare const webp: typeof import('../src/codec-entries/webp.ts')
declare const avif: typeof import('../src/codec-entries/avif.ts')
declare const jpeg: typeof import('../src/codec-entries/jpeg.ts')
declare const transcode: typeof import('../src/jpegxl.ts')

test('applies XMP-only orientation once across four photo formats', async ({ page }) => {
  await loadBundles(page, {
    library: 'src/browser.ts',
    jpeg: 'src/codec-entries/jpeg.ts',
    png: 'src/codec-entries/png.ts',
    webp: 'src/codec-entries/webp.ts',
    avif: 'src/codec-entries/avif.ts',
    transcode: 'src/jpegxl.ts',
  })
  const xmp =
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:tiff="http://ns.adobe.com/tiff/1.0/" tiff:Orientation="6"/></rdf:RDF>'
  const photo = sharp(
    Uint8Array.from({ length: 18 }, (_, i) => i * 12),
    { raw: { width: 3, height: 2, channels: 3 } },
  )
  const sink = new Uint8ArraySink()
  await writePhotoMetadata(await photo.clone().png().toBuffer(), sink, { xmp })
  const photoJpeg = await photo.clone().withXmp(xmp).jpeg().toBuffer()
  const eligibility = await page.evaluate(
    (bytes) => transcode.inspectJpegReconstructionEligibility(Uint8Array.from(bytes)),
    [...photoJpeg],
  )
  expect(eligibility.reasonCodes).toContain('unsupported-display-orientation')
  for (const input of [
    sink.toUint8Array(),
    photoJpeg,
    await photo.clone().withXmp(xmp).webp({ lossless: true }).toBuffer(),
    await photo.clone().withXmp(xmp).avif({ lossless: true }).toBuffer(),
  ]) {
    const result = await page.evaluate(
      async (bytes) => {
        const images = library.createImageLibrary([
          jpeg.jpegCodec,
          png.pngCodec,
          webp.webpCodec,
          avif.avifCodec,
        ])
        const source = await images.open(Uint8Array.from(bytes))
        const expected = await source.rotate(90).toRaw()
        const saved = await images.open(await source.autoOrient().png().toUint8Array())
        const actual = await saved.autoOrient().toRaw()
        return {
          width: actual.width,
          height: actual.height,
          pixels: [...actual.data],
          reference: [...expected.data],
        }
      },
      [...input],
    )
    expect([result.width, result.height]).toEqual([2, 3])
    expect(result.pixels).toEqual(result.reference)
  }
})

test('uses upright dimensions to limit thumbnail width for PNG, WebP and AVIF', async ({
  page,
}) => {
  await loadBundles(page, {
    library: 'src/browser.ts',
    png: 'src/codec-entries/png.ts',
    webp: 'src/codec-entries/webp.ts',
    avif: 'src/codec-entries/avif.ts',
  })
  const source = sharp({ create: { width: 60, height: 80, channels: 3, background: 'red' } })
    .extend({ right: 60, background: 'blue' })
    .withMetadata({ orientation: 6 })
  const tagged = await source.clone().png().toBuffer()
  // Standalone cHRM chunk from the ImageMagick PNG that failed during thumbnail creation.
  const chromaticities = Buffer.from(
    '000000206348524d00007a26000080840000fa00000080e8000075300000ea6000003a98000017709cba513c',
    'hex',
  )
  const exifOnly = await sharp(tagged).keepExif().png().toBuffer()
  const withChromaticities = Buffer.concat([
    exifOnly.subarray(0, 33),
    chromaticities,
    exifOnly.subarray(33),
  ])
  const inputs = [
    tagged,
    withChromaticities,
    await source.clone().webp({ lossless: true }).toBuffer(),
    await (await Image.open(tagged)).keepExif().avif({ lossless: 'rgb' }).toBuffer(),
  ]
  const expected = await sharp(tagged).autoOrient().ensureAlpha().raw().toBuffer()
  for (const input of inputs) {
    const result = await page.evaluate(async (bytes) => {
      const images = library.createImageLibrary([png.pngCodec, webp.webpCodec, avif.avifCodec])
      const source = await images.open(Uint8Array.from(bytes), { tolerantDecoding: false })
      const unchanged = await source.rotate(360).keepExif().png().toUint8Array()
      const { orientation } = await (await images.open(unchanged)).metadata()
      const photo = source.autoOrient()
      const { width, height } = await photo.metadata()
      const output = await photo
        .resize({ width: 100, withoutEnlargement: true })
        .png()
        .toUint8Array()
      return { width, height, orientation, output: Array.from(output) }
    }, Array.from(input))
    expect([result.width, result.height]).toEqual([80, 120])
    expect(result.orientation).toBe(6)
    const output = Buffer.from(result.output)
    expect(output.includes(chromaticities)).toBe(input === withChromaticities)
    expect(output.includes('eXIf')).toBe(false)
    const decoded = PNG.sync.read(output)
    expect([decoded.width, decoded.height]).toEqual([80, 120])
    expect(decoded.data).toEqual(expected)
  }
})

test('renders linear thumbnails and keeps native PNG and APNG color signals', async ({ page }) => {
  await loadBundles(page, {
    library: 'src/browser.ts',
    png: 'src/codec-entries/png.ts',
    webp: 'src/codec-entries/webp.ts',
  })
  const linear = (bytes: Uint8Array) =>
    Array.from(pngWithChunk(bytes, 'cICP', Uint8Array.of(1, 8, 0, 1)))
  const plain = await sharp(Buffer.alloc(6, 128), { raw: { width: 2, height: 1, channels: 3 } })
    .png()
    .toBuffer()
  const animation = await readFile('tests/fixtures/apng/valid/2frame_simple.png')
  const result = await page.evaluate(
    async ({ input, timeline }) => {
      const images = library.createImageLibrary([png.pngCodec, webp.webpCodec])
      const image = await images.open(Uint8Array.from(input))
      const thumb = await image.resize({ width: 1 }).webp({ lossless: true }).toUint8Array()
      const kept = await image.keepIcc().png().toUint8Array()
      const frames = await images.open(Uint8Array.from(timeline), { animated: true })
      const animated = await frames.png().toUint8Array()
      const selected = await (await images.open(animated, { frame: 1 })).png().toUint8Array()
      return { thumb: Array.from(thumb), kept: Array.from(kept), selected: Array.from(selected) }
    },
    { input: linear(pngWithIcc(plain, displayP3RgbProfile())), timeline: linear(animation) },
  )
  const pixels = await sharp(Buffer.from(result.thumb)).raw().toBuffer()
  expect(Array.from(pixels)).toEqual([188, 188, 188])
  expect(Buffer.from(result.kept).includes('iCCP')).toBe(true)
  for (const bytes of [result.kept, result.selected])
    expect(Buffer.from(bytes).includes(Buffer.from([99, 73, 67, 80, 1, 8, 0, 1]))).toBe(true)
})

test('uses native gray windows and renders PNG overlays and composited APNG frames in sRGB', async ({
  page,
}) => {
  await loadBundles(page, {
    library: 'src/browser.ts',
    png: 'src/codec-entries/png.ts',
    webp: 'src/codec-entries/webp.ts',
  })
  const linear = (bytes: Uint8Array) =>
    Array.from(pngWithChunk(bytes, 'cICP', Uint8Array.of(1, 8, 0, 1)))
  const gray = await sharp(Buffer.of(128), { raw: { width: 1, height: 1, channels: 1 } })
    .toColourspace('b-w')
    .png()
    .toBuffer()
  const black = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'black' } })
    .png()
    .toBuffer()
  const animation = await readFile('tests/fixtures/apng/valid/blend_over.png')
  const result = await page.evaluate(
    async ({ gray, black, animation }) => {
      const images = library.createImageLibrary([png.pngCodec, webp.webpCodec])
      const overlay = Uint8Array.from(gray)
      const windowed = (await images.open(overlay)).window({ center: 128, width: 32 })
      const composite = (await images.open(Uint8Array.from(black))).composite(overlay)
      const frame = await images.open(Uint8Array.from(animation), { frame: 1 })
      return Promise.all(
        [windowed, composite, frame].map(async (image) =>
          Array.from(await image.webp({ lossless: true }).toUint8Array()),
        ),
      )
    },
    { gray: linear(gray), black: Array.from(black), animation: linear(animation) },
  )
  const pixels = await Promise.all(
    result.map(async (bytes) =>
      Array.from((await sharp(Buffer.from(bytes)).removeAlpha().raw().toBuffer()).subarray(0, 3)),
    ),
  )
  expect(pixels).toEqual([
    [127, 127, 127],
    [188, 188, 188],
    [187, 188, 0],
  ])
})
