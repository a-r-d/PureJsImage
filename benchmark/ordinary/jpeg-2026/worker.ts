import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { peakRssBytes } from '../peak-rss.ts'

type Resize = (input: Buffer<ArrayBuffer>) => Promise<Uint8Array>

const load = async (
  name: string,
  width: number,
  height: number,
  quality: number,
): Promise<Resize> => {
  if (name === 'sharp') {
    const { default: sharp } = await import('sharp')
    return (input) => sharp(input).resize({ width }).jpeg({ quality }).toBuffer()
  }
  if (name === 'purejsimage') {
    const { createImageLibrary } = await import('purejsimage')
    const { jpegCodec } = await import('purejsimage/codecs/jpeg')
    const images = createImageLibrary([jpegCodec])
    return async (input) =>
      (await images.open(input)).resize({ width }).jpeg({ quality }).toBuffer()
  }
  if (name === 'imagescript') {
    const { Image } = await import('imagescript')
    return async (input) => (await Image.decode(input)).resize({ width }).encodeJPEG({ quality })
  }
  if (name === 'jimp') {
    const { Jimp } = await import('jimp')
    return async (input) =>
      (await Jimp.read(input)).resize({ w: width }).getBuffer('image/jpeg', { quality })
  }
  if (name !== 'jsquash') throw new Error('Unknown engine')
  // The jSquash bindings construct ImageData for their return values.
  if (!('ImageData' in globalThis)) {
    class Pixels {
      readonly data: Uint8ClampedArray
      readonly width: number
      readonly height: number
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data
        this.width = width
        this.height = height
      }
    }
    Object.defineProperty(globalThis, 'ImageData', { value: Pixels })
  }
  const decoder = await import('@jsquash/jpeg/decode.js')
  const resize = await import('@jsquash/resize')
  const encoder = await import('@jsquash/jpeg/encode.js')
  const compile = (name: string, path: string) =>
    WebAssembly.compile(readFileSync(new URL(path, import.meta.resolve(name))))
  await decoder.init(await compile('@jsquash/jpeg', 'codec/dec/mozjpeg_dec.wasm'))
  await resize.initResize(await compile('@jsquash/resize', 'lib/resize/pkg/squoosh_resize_bg.wasm'))
  await encoder.init(await compile('@jsquash/jpeg', 'codec/enc/mozjpeg_enc.wasm'))
  return async (input) => {
    const image = await decoder.default(input.buffer)
    const frame = await resize.default(image, { width, height })
    return new Uint8Array(await encoder.default(frame, { quality }))
  }
}

const [name, path, mode, width, height, quality] = process.argv.slice(2)
if (
  !global.gc ||
  !name ||
  !path ||
  !width ||
  !height ||
  !quality ||
  (mode !== 'cold' && mode !== 'warm')
)
  throw new Error('Use run.ts to start a trial')
const input = readFileSync(path)
if (input.byteOffset || input.length !== input.buffer.byteLength)
  throw new Error('Expected a standalone input buffer')

const collect = async () => {
  for (let i = 0; i < 3; i++) {
    await setImmediate()
    global.gc?.({ type: 'major', execution: 'sync', flavor: 'last-resort' })
  }
  return process.memoryUsage().arrayBuffers
}

let resize: Resize | undefined
if (mode === 'warm') {
  resize = await load(name, Number(width), Number(height), Number(quality))
  await resize(input)
  const first = await collect()
  await resize(input)
  const second = await collect()
  if (Math.abs(first - second) > 8192)
    throw new Error(`Unstable warmup buffers: ${first}, ${second}`)
} else {
  await collect()
}

const start = performance.now()
resize ??= await load(name, Number(width), Number(height), Number(quality))
const result = await resize(input)
const wallMs = performance.now() - start
const peakRss = peakRssBytes()
// The parent decodes and checks the JPEG after measurement.
console.log(
  JSON.stringify({ wallMs, peakRssBytes: peakRss, jpeg: Buffer.from(result).toString('base64') }),
)
