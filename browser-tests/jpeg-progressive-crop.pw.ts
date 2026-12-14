import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

type Consumer = Pick<typeof import('purejsimage/browser'), 'createImageLibrary'> &
  Pick<typeof import('purejsimage/codecs/jpeg'), 'jpegCodec'> &
  Pick<typeof import('purejsimage/evidence'), 'createEvidenceSession'>

test('renders the requested progressive JPEG crop from a Blob before resizing', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        export { createImageLibrary } from 'purejsimage/browser'
        export { jpegCodec } from 'purejsimage/codecs/jpeg'
        export { createEvidenceSession } from 'purejsimage/evidence'
      `,
    },
    tsconfigRaw: {},
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const body = bundle.outputFiles[0]?.text
  if (!body) throw new Error('Missing JPEG browser bundle')
  await page.route('/crop.js', (route) => route.fulfill({ contentType: 'text/javascript', body }))
  await page.route('/crop.html', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto('/crop.html')
  const result = await page.evaluate(async (url) => {
    const { createImageLibrary, jpegCodec, createEvidenceSession }: Consumer = await import(url)
    const images = createImageLibrary([jpegCodec])
    const options = { width: 99, height: 91, format: 'rgb8' } as const
    const pixels = Uint8Array.from({ length: 99 * 91 * 3 }, (_, i) => (i * 23) ^ (i >>> 4))
    const blob = await images.fromRaw(pixels, options).jpeg({ progressive: true }).toBlob()
    const image = await images.open(blob)
    const full = await image.toRaw()
    const crop = { x: 33, y: 35, width: 48, height: 32 }
    const reference = await images
      .fromRaw(full.data, options)
      .crop(crop)
      .resize({ width: 12 })
      .jpeg()
      .toUint8Array()
    const session = createEvidenceSession({ mode: 'trace' })
    const actual = await image
      .crop(crop)
      .resize({ width: 12 })
      .jpeg()
      .toUint8Array({ evidence: session.context })
    return {
      equal: actual.length === reference.length && actual.every((byte, i) => byte === reference[i]),
      decodedPixels: session.finalize().execution.decodedPixels,
    }
  }, '/crop.js')
  expect(result).toEqual({ equal: true, decodedPixels: 48 * 32 })
})
