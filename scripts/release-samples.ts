// compare-release.ts runs this same file against two isolated source trees.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { allCodecs } from '../src/codec-entries/all.ts'
import { createImageLibrary, type Image } from '../src/index.ts'

const fixtures = process.argv[2]
if (!fixtures) throw new Error('Run npm run compare:release')
const images = createImageLibrary(allCodecs)
const read = (file: string) => readFileSync(join(fixtures, file))
const results: Record<string, unknown> = {}

// Keep dimensions with the pixels. Encoder byte streams may legitimately differ.
const pixels = async (image: Image) => {
  const { width, height, data } = await image.toRaw({ format: 'rgba8' })
  return [width, height, ...data]
}

for (const file of [
  'jpegxl/gray-exact/gray-baseline.jpg',
  'jpegxl/gray-exact/gray-progressive.jpg',
  'color/overlay.webp',
  'color/gray.png',
  'color/gray.jxl',
  'color/over.png',
  'small-codecs/city-16x16-reference.qoi',
  'small-codecs/city-16x16-ffmpeg-rle.tga',
  'small-codecs/colorbars-4x4-16bit.ppm',
  'cog/classic-packbits-gray.tif',
]) {
  const source = await images.open(read(file))
  const small = source.to8Bit().resize({ width: 3, height: 2, fit: 'fill' })
  for (const [name, image] of Object.entries({
    resize: small,
    turn: small.rotate(90).flip(),
    crop: small.crop({ x: 1, y: 0, width: 2, height: 2 }),
  })) {
    results[`${file}/${name}/raw`] = await pixels(image)
    for (const format of ['png', 'webp', 'jpeg'] as const) {
      const bytes = await image[format]().toBuffer()
      results[`${file}/${name}/${format}`] = await pixels(await images.open(bytes))
    }
  }
}

const overlay = read('color/overlay.webp')
const linear = await images.open(read('color/linear8.png'))
for (const format of ['png', 'webp', 'avif'] as const) {
  const file = await linear.keepExif()[format]().toBuffer()
  const source = await images.open(file)
  const { width, height } = await source.autoOrient().metadata()
  results[`orientation/${format}`] = [(await source.metadata()).orientation, width, height]
}
const rgba = await images.open(overlay)
const jxl = await images.open(
  await rgba.jpegxl({ orientation: 6, intrinsicSize: { width: 20, height: 10 } }).toBuffer(),
)
const mask = await images.open(await jxl.extractChannel(3).jpegxl().toBuffer())
const { orientation, intrinsicWidth, intrinsicHeight } = await mask.metadata()
results.mask = [orientation, intrinsicWidth, intrinsicHeight, ...(await pixels(mask.autoOrient()))]

for (const name of ['gray.png', 'gray.jxl']) {
  const source = await images.open(read(`color/${name}`))
  const preview = await source
    .window({ center: 32768, width: 8192 })
    .webp({ lossless: true })
    .toBuffer()
  results[name] = await pixels(await images.open(preview))
}
for (const depth of [1, 2, 4]) {
  const gray = await images.open(read(`color/gray${depth}.png`))
  const display = gray.window({ center: 2 ** (depth - 1), width: 2 ** depth })
  results[`window${depth}`] = [...(await display.toRaw()).data]
}
for (const ext of ['pgm', 'tif', 'jxl']) {
  const image = await images.open(read(`color/gray2.${ext}`))
  results[`window2/${ext}`] = [...(await image.window({ center: 2, width: 4 }).toRaw()).data]
}
const jp2 = await images.open(read('../../benchmark/corpus/files/jp2/openjpeg-lossless-gray16.jp2'))
const narrow = jp2.window({ center: 32768, width: 4 }).crop({ x: 3, y: 3, width: 2, height: 1 })
results['window16/jp2'] = [...(await narrow.toRaw()).data]
for (const name of ['linear16', 'gamma16', 'p3-16']) {
  const image = await images.open(read(`color/${name}.png`))
  const saved = await image.to8Bit().composite(overlay, { left: 0, top: 0 }).png().toBuffer()
  results[name] = await pixels((await images.open(saved)).crop({ x: 0, y: 0, width: 2, height: 1 }))
}
console.log(JSON.stringify(results))
