// Run once outside measured processes. All engines must use the same bytes.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegxlCodec } from 'purejsimage/codecs/jpegxl'
import photo from '../../tests/fixtures/jpegxl/m7-effort1-context-map/manifest.json' with {
  type: 'json',
}

const images = createImageLibrary([jpegxlCodec])
const { width, height } = photo
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const bytes = await readFile('tests/fixtures/jpegxl/m7-effort1-context-map/image.jxl')
if (hash(bytes) !== photo.encodedSha256) throw new Error('Changed source photo')
const raw = await (await images.open(bytes)).toRaw()
const rgb = raw.data
if (raw.format !== 'rgb8' || !(rgb instanceof Uint8Array)) throw new Error('Expected RGB bytes')
const directory = 'benchmark/.tmp/jpegxl-workers'
await mkdir(directory, { recursive: true })
const write = async (name: string, data: Uint8Array) => {
  await writeFile(`${directory}/${name}`, data)
  console.log(name, data.length, hash(data))
}
await write('photo.rgb', rgb)
const source = images.fromRaw(rgb, { width, height, format: 'rgb8', ownership: 'borrow' })
const lossy = { mode: 'lossy', effort: 1, distance: 1 } as const
await write('lossy.jxl', await source.jpegxl(lossy).toUint8Array())
await write('modular.jxl', await source.jpegxl({ mode: 'lossless', effort: 1 }).toUint8Array())
const rgba = new Uint8Array(width * height * 4)
for (let i = 0; i < width * height; i++) {
  rgba[i * 4] = rgb[i * 3] ?? 0
  rgba[i * 4 + 1] = rgb[i * 3 + 1] ?? 0
  rgba[i * 4 + 2] = rgb[i * 3 + 2] ?? 0
  rgba[i * 4 + 3] = ((i % width) + Math.floor(i / width)) & 255
}
const alpha = images.fromRaw(rgba, { width, height, format: 'rgba8', ownership: 'borrow' })
const encoded = await alpha.jpegxl(lossy).toUint8Array()
await write('alpha.jxl', encoded)
const pixels = await (await images.open(encoded)).toRaw()
if (!(pixels.data instanceof Uint8Array) || pixels.format !== 'rgba8')
  throw new Error('Expected RGBA')
for (let i = 3; i < rgba.length; i += 4)
  if (pixels.data[i] !== rgba[i]) throw new Error('Changed alpha')
console.log('alpha pixels', hash(pixels.data))
