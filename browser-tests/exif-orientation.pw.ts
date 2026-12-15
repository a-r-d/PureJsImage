import { expect, test } from '@playwright/test'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { Image } from '../tests/image-library.ts'
import { loadBundles } from './load-bundles.ts'

declare const library: typeof import('../src/browser.ts')
declare const png: typeof import('../src/codec-entries/png.ts')
declare const webp: typeof import('../src/codec-entries/webp.ts')
declare const avif: typeof import('../src/codec-entries/avif.ts')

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
      const photo = (
        await images.open(Uint8Array.from(bytes), { tolerantDecoding: false })
      ).autoOrient()
      const { width, height } = await photo.metadata()
      const output = await photo
        .resize({ width: 100, withoutEnlargement: true })
        .png()
        .toUint8Array()
      return { width, height, output: Array.from(output) }
    }, Array.from(input))
    expect([result.width, result.height]).toEqual([80, 120])
    const output = Buffer.from(result.output)
    expect(output.includes(chromaticities)).toBe(input === withChromaticities)
    expect(output.includes('eXIf')).toBe(false)
    const decoded = PNG.sync.read(output)
    expect([decoded.width, decoded.height]).toEqual([80, 120])
    expect(decoded.data).toEqual(expected)
  }
})
