import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { explainImage } from '../src/explain.ts'
import type { NodeImage } from '../src/node-image.ts'
import { variants } from '../src/variants.ts'
import { Image } from './image-library.ts'

const fixture = (path: string) => readFileSync(new URL(`./fixtures/${path}`, import.meta.url))
const jp2 = () => readFileSync('benchmark/corpus/files/jp2/openjpeg-lossless-gray16.jp2')

async function checkThumbnails(image: NodeImage, name: string) {
  const size = { width: 3, height: 2, fit: 'fill', kernel: 'bilinear' } as const
  const webp = { lossless: true } as const
  const batch = await variants(image, {
    png: { ...size, format: 'png' },
    web: { ...size, format: 'webp', options: webp },
  })
  const single = image.resize(size)
  expect(batch.png, name).toEqual(await single.png().toBuffer())
  expect(batch.web, name).toEqual(await single.webp(webp).toBuffer())
}

it('preserves cropped RGBA pixels and thumbnails across lossless formats', async () => {
  // The 8x8 fixture varies color and opacity along both axes. Cross two strip boundaries.
  const source = await Image.open(fixture('cog/bigtiff-lzw-rgba.tif'))
  const full = await source.toRaw()
  expect(full.format).toBe('rgba8')
  const region = { x: 1, y: 2, width: 6, height: 5 }
  const expected = new Uint8Array(region.width * region.height * 4)
  for (let row = 0; row < region.height; row++) {
    const start = (row + region.y) * full.stride + region.x * 4
    expected.set(full.data.subarray(start, start + region.width * 4), row * region.width * 4)
  }
  for (const [name, encoded] of Object.entries({
    avif: source.avif({ lossless: 'rgb' }),
    bmp: source.bmp({ alpha: true }),
    ico: source.ico({ sizes: [8] }),
    jpegxl: source.jpegxl(),
    netpbm: source.pam(),
    png: source.png(),
    qoi: source.qoi({ channels: 4 }),
    tga: source.tga({ alpha: true, rle: true }),
    tiff: source.tiff({ rowsPerStrip: 2 }),
    webp: source.webp({ lossless: true }),
  })) {
    const reopened = await Image.open(await encoded.toBuffer())
    const crop = await reopened.crop(region).toRaw({ format: 'rgba8' })
    expect([crop.width, crop.height], name).toEqual([region.width, region.height])
    expect(crop.data, name).toEqual(expected)
    await checkThumbnails(reopened, name)
  }
})

it('matches batched and standalone thumbnails for JPEG, GIF, JPEG 2000 and HDR', async () => {
  const source = await Image.open(fixture('cog/bigtiff-lzw-rgba.tif'))
  await checkThumbnails(await Image.open(fixture('jpegxl/gray-exact/gray-progressive.jpg')), 'jpeg')
  await checkThumbnails(await Image.open(await source.gif().toBuffer()), 'gif')
  await checkThumbnails(await Image.open(jp2()), 'jp2')
  await checkThumbnails(await Image.open(fixture('small-codecs/radiance-2x2.hdr')), 'hdr')
})

it('keeps window thresholds in source units when expanding two-bit grayscale', async () => {
  const range = { center: 2, width: 4 }
  const raw = Image.fromRaw(Uint8Array.of(0, 1, 2, 3), { width: 4, height: 1, format: 'gray8' })
  const expected = (await raw.window(range).toRaw()).data
  for (const ext of ['png', 'pgm', 'tif', 'jxl']) {
    const image = await Image.open(fixture(`color/gray2.${ext}`))
    expect([...(await image.toRaw()).data], ext).toEqual([0, 85, 170, 255])
    expect((await image.window(range).toRaw()).data, ext).toEqual(expected)
  }
})

it('recovers rounded Netpbm samples before applying a narrow window', async () => {
  // MAXVAL 100 expands 51 to 130. Simply rescaling the window would miss the midpoint.
  const pgm = await Image.open(
    Buffer.concat([Buffer.from('P5\n3 1\n100\n'), Buffer.of(50, 51, 52)]),
  )
  const pam = await Image.open(
    Buffer.concat([
      Buffer.from('P7\nWIDTH 3\nHEIGHT 1\nDEPTH 1\nMAXVAL 4095\nTUPLTYPE GRAYSCALE\nENDHDR\n'),
      Buffer.of(7, 255, 8, 0, 8, 1),
    ]),
  )
  const low = await pgm.window({ center: 51, width: 2 }).toRaw()
  const high = await pam.window({ center: 2048, width: 2 }).toRaw()
  expect([...low.data]).toEqual([0, 127, 255])
  expect([...high.data]).toEqual([0, 128, 255])
})

it('windows JPEG 2000 before rounding to bytes or resizing', async () => {
  const image = await Image.open(jp2())
  const display = await image.window({ center: 32767.5, width: 65535 }).toRaw()
  expect(display.data).toEqual((await image.toRaw()).data)
  // Two adjacent samples in the OpenJPEG fixture are 32767 and 32768.
  const narrow = image.window({ center: 32768, width: 4 })
  const crop = await narrow.crop({ x: 3, y: 3, width: 2, height: 1 }).toRaw()
  expect([...crop.data]).toEqual([64, 128])
  const size = { width: 2, height: 2, fit: 'fill', kernel: 'bilinear' } as const
  const small = narrow.resize(size)
  const plan = await explainImage(small.png())
  expect(plan.source.pixelFormat).toBe('gray16')
  expect(plan.scaleDenominator).toBe(1)
  const full = await narrow.toRaw()
  const rendered = Image.fromRaw(Uint8Array.from(full.data), {
    width: 9,
    height: 7,
    format: 'gray8',
  })
  expect((await small.toRaw()).data).toEqual((await rendered.resize(size).toRaw()).data)
})
