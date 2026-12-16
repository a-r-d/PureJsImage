import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

type Consumer = Pick<typeof import('purejsimage/browser'), 'createImageLibrary'> &
  Pick<typeof import('purejsimage/codecs/jpeg'), 'jpegCodec'> &
  Pick<typeof import('purejsimage/evidence'), 'createEvidenceSession' | 'explainImage'>

test('renders the requested progressive JPEG crop from a Blob before resizing', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        export { createImageLibrary } from 'purejsimage/browser'
        export { jpegCodec } from 'purejsimage/codecs/jpeg'
        export { createEvidenceSession, explainImage } from 'purejsimage/evidence'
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
    const { createImageLibrary, jpegCodec, createEvidenceSession, explainImage }: Consumer =
      await import(url)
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
    const job = image.crop(crop).resize({ width: 12 }).jpeg()
    const plan = await explainImage(job)
    const actual = await job.toUint8Array({ evidence: session.context })
    const baseline = await images.open(await images.fromRaw(pixels, options).jpeg().toBlob())
    const sequential = await baseline.toRaw()
    const pixel = baseline.crop({ x: 1, y: 1, width: 1, height: 1 })
    const original = await pixel.toRaw()
    const region = { x: 1, y: 1, width: 3, height: 3 }
    const tiny = { width: 1, height: 1, fit: 'fill' } as const
    const thumbnail = await baseline.crop(region).resize(tiny).toRaw()
    const expected = await images
      .fromRaw(sequential.data, options)
      .crop(region)
      .resize(tiny)
      .toRaw()
    const size = { width: 16, height: 16, format: 'rgb8' } as const
    const stripes = Uint8Array.from({ length: 16 * 16 * 3 }, (_, i) =>
      i % 3 === (Math.floor(i / 3) % 16 < 8 ? 0 : 2) ? 255 : 0,
    )
    const colors = await images.open(
      await images.fromRaw(stripes, size).jpeg({ quality: 100, chromaSubsampling: '420' }).toBlob(),
    )
    const red = await colors.crop({ x: 0, y: 0, width: 8, height: 16 }).resize(tiny).toRaw()
    const pair = await colors.resize({ width: 2 }).toRaw()
    const clamped = await pixel
      .resize({ width: 32, height: 32, withoutEnlargement: 'clamp' })
      .toRaw()
    return {
      sameReconstruction:
        sequential.data.length === full.data.length &&
        sequential.data.every((byte, i) => byte === full.data[i]),
      equal: actual.length === reference.length && actual.every((byte, i) => byte === reference[i]),
      decodedPixels: session.finalize().execution.decodedPixels,
      plannedRegion: plan.decoderRegion,
      samePixel: original.data.every((byte, i) => byte === clamped.data[i]),
      sameThumbnail: thumbnail.data.every((byte, i) => byte === expected.data[i]),
      red: Number(red.data[0]) > 240 && Number(red.data[2]) < 16,
      separateColors: Number(pair.data[0]) > 180 && Number(pair.data[5]) > 180,
    }
  }, '/crop.js')
  expect(result).toEqual({
    sameReconstruction: true,
    equal: true,
    decodedPixels: 48 * 32,
    plannedRegion: { x: 33, y: 35, width: 48, height: 32 },
    samePixel: true,
    sameThumbnail: true,
    red: true,
    separateColors: true,
  })
})
