import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { createImageLibrary } from '../src/index.ts'

declare const codecs: typeof import('../src/browser.ts') &
  typeof import('../src/codec-entries/jpeg.ts') &
  typeof import('../src/codec-entries/png.ts')

test('odd crops of tagged JPEG and filtered PNG match Node bytes', async ({ page }) => {
  const bundle = await build({
    stdin: {
      contents: `export * from './src/browser.ts'
   export * from './src/codec-entries/jpeg.ts'
   export * from './src/codec-entries/png.ts'`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'codecs',
    write: false,
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing codec bundle')
  await page.addScriptTag({ content })
  const raw = { width: 163, height: 51, channels: 3 } as const
  const image = sharp(
    Buffer.from(
      Uint8Array.from({ length: raw.width * raw.height * 3 }, (_, i) => (i * 17 + (i >> 7)) & 255),
    ),
    { raw },
  ).withIccProfile('srgb')
  const library = createImageLibrary([pngCodec, jpegCodec])
  const region = { x: 3, y: 1, width: 159, height: 49 }
  for (const input of [
    await image.clone().jpeg({ chromaSubsampling: '4:2:0' }).toBuffer(),
    await image.png({ adaptiveFiltering: true }).toBuffer(),
  ]) {
    const source = await library.open(input)
    const metadata = await source.metadata()
    const expected = await source.crop(region).toRaw()
    const actual = await page.evaluate(
      async ({ bytes, crop }) => {
        const images = codecs.createImageLibrary([codecs.pngCodec, codecs.jpegCodec])
        const source = await images.open(new Blob([Uint8Array.from(bytes)]))
        const { format, width, height, colorSpace, chromaSubsampling } = await source.metadata()
        const result = await source.crop(crop).toRaw()
        return { format, width, height, colorSpace, chromaSubsampling, data: [...result.data] }
      },
      { bytes: [...input], crop: region },
    )
    expect(actual.format).toBe(metadata.format)
    expect([actual.width, actual.height]).toEqual([raw.width, raw.height])
    expect(actual.colorSpace).toBe(metadata.colorSpace)
    if (metadata.format === 'jpeg') expect(actual.chromaSubsampling).toBe('420')
    expect(Buffer.compare(Buffer.from(actual.data), Buffer.from([...expected.data]))).toBe(0)
  }
})
