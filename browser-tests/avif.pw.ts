import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { expect, test } from '@playwright/test'
import sharp from 'sharp'
import { loadBundles } from './load-bundles.ts'

declare const library: typeof import('../src/browser.ts')
declare const avif: typeof import('../src/codec-entries/avif.ts')
declare const png: typeof import('../src/codec-entries/png.ts')
declare const photo: typeof import('../src/photo-metadata.ts')

test.beforeEach(async ({ page }) => {
  await loadBundles(page, {
    library: 'src/browser.ts',
    avif: 'src/codec-entries/avif.ts',
    png: 'src/codec-entries/png.ts',
  })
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
        metadata: await output.metadata(),
        bytes: [...encoded],
        pixels: [...(await output.toRaw()).data],
      }
    },
    [...bytes],
  )
  expect(result.xmp).toBe(text)
  expect(result.stripped).toBeUndefined()
  expect(result.metadata).toMatchObject({ width, height, hasAlpha: true, chromaSubsampling: '444' })
  const oracle = await sharp(Uint8Array.from(result.bytes)).raw().toBuffer()
  expect(Buffer.from(result.pixels).equals(oracle)).toBe(true)
  expect(oracle.filter((_, i) => i % 4 === 3)).toEqual(
    Buffer.from(data.filter((_, i) => i % 4 === 3)),
  )
})
