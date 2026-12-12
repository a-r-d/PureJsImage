import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import ExifParser from 'exif-parser'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import type * as ImageTools from '../tests/helpers/image-tools.ts'

declare global {
  interface Window {
    imageTools: typeof ImageTools
  }
}

let code: string
test.beforeAll(async () => {
  const bundle = await build({
    entryPoints: ['tests/helpers/image-tools.ts'],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'imageTools',
    write: false,
  })
  if (!bundle.outputFiles[0]) throw new Error('Missing browser bundle')
  code = bundle.outputFiles[0].text
})

test.beforeEach(async ({ page }) => {
  await page.goto('about:blank')
  await page.addScriptTag({ content: code })
})

test('APNG from Canvas preserves the default image and clears changed pixels', async ({ page }) => {
  const result = await page.evaluate(() => window.imageTools.canvasAnimation())
  const bytes = Buffer.from(result.bytes)
  const control = bytes.indexOf('acTL')
  expect(control).toBeGreaterThan(0)
  expect(bytes.readUInt32BE(control + 4)).toBe(2)
  expect(bytes.readUInt32BE(control + 8)).toBe(3)
  expect([...PNG.sync.read(bytes).data]).toEqual([255, 0, 0, 255, 255, 0, 0, 255])
  expect(result.second).toEqual([0, 0, 0, 0, 255, 0, 0, 255])
})

test('a JPEG upload keeps the selected credit and strips GPS and artist', async ({ page }) => {
  const input = await sharp({ create: { width: 32, height: 16, channels: 3, background: 'red' } })
    .withMetadata({
      orientation: 6,
      exif: {
        IFD0: { Artist: 'Alice', Copyright: 'Studio' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '17/1 5/1 18/1' },
      },
    })
    .jpeg()
    .toBuffer()
  expect(ExifParser.create(input).parse().tags).toMatchObject({
    Artist: 'Alice',
    GPSLatitudeRef: 'N',
  })
  const output = Buffer.from(
    await page.evaluate((bytes) => window.imageTools.creditThumbnail(bytes), Array.from(input)),
  )
  expect(ExifParser.create(output).parse().tags).toEqual({ Copyright: 'Studio' })
  expect(await sharp(output).metadata()).toMatchObject({ width: 8, height: 16 })
})

test('an SVG label uses the supplied font and contributes to the PNG placeholder', async ({
  page,
}) => {
  const { bytes, placeholder } = await page.evaluate(() => window.imageTools.chart())
  const png = PNG.sync.read(Buffer.from(bytes))
  expect(png).toMatchObject({ width: 32, height: 32 })
  const row = 'ff0000ff'.repeat(24) + '0000ffff'.repeat(8)
  expect(png.data).toEqual(Buffer.from(row.repeat(32), 'hex'))
  // Same independent BlurHash vector as tests/placeholder.test.ts.
  expect(placeholder).toEqual({
    dominantColor: '#ff0000',
    blurHash: 'L~P*de|UA{$1sWo0a}jsfQfQfQfQ',
  })
})

test('SVG rejects implicit fonts and external resources without requesting them', async ({
  page,
}) => {
  const requests: string[] = []
  await page.route('**/*', (route) => {
    requests.push(route.request().url())
    return route.abort()
  })
  for (const element of [
    '<text y="12">A</text>',
    '<image href="https://example.invalid/pic.png"/>',
    '<use href="https://example.invalid/icon.svg#icon"/>',
  ]) {
    const error = await page.evaluate((source) => window.imageTools.svgError(source), element)
    expect(error, element).toBe('UNSUPPORTED_OPERATION')
  }
  expect(requests).toEqual([])
})
