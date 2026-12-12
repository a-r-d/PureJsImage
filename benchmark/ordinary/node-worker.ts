import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type Job,
  jpegWidth,
  maxAttempts,
  maxBytes,
  maxQuality,
  minQuality,
  type Result,
  widths,
} from './jobs.ts'
import { peakRssBytes } from './peak-rss.ts'

type Run = (input: Buffer) => Promise<Result>
type Frame = {
  jpeg: (quality: number) => Promise<Uint8Array>
  webp?: (quality: number) => Promise<Uint8Array>
}
type Photo = { resize: (width: number) => Promise<Frame>; png: () => Promise<Uint8Array> }

// Other libraries reuse the resized frame across the same bounded quality
// search. Always include container overhead in the byte limit.
const attachment = async (frame: Frame): Promise<Result> => {
  const tried = new Set<number>()
  let high = maxQuality
  let quality = maxQuality
  let best: Result | undefined
  for (let i = 0; i < maxAttempts; i++) {
    const bytes = await frame.jpeg(quality)
    tried.add(quality)
    if (bytes.length <= maxBytes) {
      best = { files: [bytes], quality }
      if (quality === maxQuality) break
    } else high = Math.min(high, quality - 1)
    const low = best?.quality === undefined ? minQuality : best.quality + 1
    if (!tried.has(minQuality)) quality = minQuality
    else if (low <= high) quality = Math.floor((low + high) / 2)
    else {
      quality = low
      while (tried.has(quality)) quality++
      if (quality > maxQuality) break
    }
  }
  if (!best) throw new Error('No JPEG met the byte limit')
  return { ...best, attempts: tried.size }
}
const moduleFor = async (name: string, path: string) =>
  WebAssembly.compile(readFileSync(new URL(path, import.meta.resolve(name))))
const prepare = async (name: string, job: Job): Promise<(input: Buffer) => Promise<Photo>> => {
  if (name === 'sharp') {
    const { default: sharp } = await import('sharp')
    return async (input) => ({
      png: () => sharp(input).png().toBuffer(),
      async resize(width) {
        const { data, info } = await sharp(input)
          .resize({ width })
          .raw()
          .toBuffer({ resolveWithObject: true })
        const frame = sharp(data, { raw: info })
        return {
          jpeg: (quality) => frame.clone().jpeg({ quality }).toBuffer(),
          webp: (quality) => frame.clone().webp({ quality }).toBuffer(),
        }
      },
    })
  }
  if (name === 'imagescript') {
    const { Image } = await import('imagescript')
    return async (input) => {
      const source = await Image.decode(input, { applyOrientation: false })
      return {
        png: () => source.encodePNG(),
        async resize(width) {
          const frame = (job === 'upload' ? source.clone() : source).resize({ width })
          return {
            jpeg: (quality) => frame.encodeJPEG({ quality }),
            webp: (quality) => frame.encodeWebP({ quality }),
          }
        },
      }
    }
  }
  if (name === 'image-js') {
    const { decode, encode } = await import('image-js')
    return async (input) => {
      const source = decode(input)
      return {
        png: async () => encode(source, { format: 'png' }),
        async resize(width) {
          const frame = source.resize({ width, preserveAspectRatio: true })
          return {
            jpeg: async (quality) => encode(frame, { format: 'jpeg', encoderOptions: { quality } }),
          }
        },
      }
    }
  }
  if (name === 'jimp') {
    const { Jimp } = await import('jimp')
    return async (input) => {
      const source = await Jimp.read(input)
      return {
        png: () => source.getBuffer('image/png'),
        async resize(width) {
          const frame = source.resize({ w: width })
          return { jpeg: (quality) => frame.getBuffer('image/jpeg', { quality }) }
        },
      }
    }
  }
  if (name !== 'jsquash') throw new Error('Unexpected comparison engine')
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
  const jpeg = await import('@jsquash/jpeg/encode.js')
  const decoder = await import('@jsquash/jpeg/decode.js')
  const resize = await import('@jsquash/resize')
  const webp = await import('@jsquash/webp/encode.js')
  const png = await import('@jsquash/png/encode.js')
  const readPng = await import('@jsquash/png/decode.js')
  if (job === 'screenshot') {
    const module = await moduleFor('@jsquash/png', 'codec/pkg/squoosh_png_bg.wasm')
    await readPng.init(module)
    await png.init(module)
  } else {
    await decoder.init(await moduleFor('@jsquash/jpeg', 'codec/dec/mozjpeg_dec.wasm'))
    await jpeg.init(await moduleFor('@jsquash/jpeg', 'codec/enc/mozjpeg_enc.wasm'))
    await resize.initResize(
      await moduleFor('@jsquash/resize', 'lib/resize/pkg/squoosh_resize_bg.wasm'),
    )
    if (job === 'upload')
      await webp.init(await moduleFor('@jsquash/webp', 'codec/enc/webp_enc.wasm'))
  }
  return async (input) => {
    const bytes = Uint8Array.from(input).buffer
    const source =
      job === 'screenshot' ? await readPng.default(bytes) : await decoder.default(bytes)
    return {
      png: async () => new Uint8Array(await png.default(source)),
      async resize(width) {
        const frame = await resize.default(source, {
          width,
          height: (width * 3) / 4,
          method: 'lanczos3',
          linearRGB: false,
        })
        return {
          jpeg: async (quality) => new Uint8Array(await jpeg.default(frame, { quality })),
          webp: async (quality) => new Uint8Array(await webp.default(frame, { quality })),
        }
      },
    }
  }
}
const setup = async (engine: string, job: Job): Promise<Run> => {
  if (engine === 'purejsimage') {
    const { createImageLibrary } = await import('purejsimage')
    const { jpegCodec } = await import('purejsimage/codecs/jpeg')
    const { webpCodec } = await import('purejsimage/codecs/webp')
    const { pngCodec } = await import('purejsimage/codecs/png')
    const images = createImageLibrary([jpegCodec, webpCodec, pngCodec])
    if (job === 'screenshot')
      return async (input) => ({ files: [await (await images.open(input)).png().toBuffer()] })
    if (job === 'attachment') {
      const { encodeToSize } = await import('purejsimage/encode-to-size')
      return async (input) => {
        const photo = (await images.open(input))
          .resize({ width: jpegWidth })
          .jpeg({ quality: maxQuality })
        const { data, quality, attempts } = await encodeToSize(photo, {
          maxBytes,
          minQuality,
          maxAttempts,
        })
        return { files: [data], quality, attempts }
      }
    }
    const { variants } = await import('purejsimage/variants')
    const requests = Object.fromEntries(
      widths.flatMap((width) => [
        [`jpeg${width}`, { width, format: 'jpeg', options: { quality: 80 } }] as const,
        [`webp${width}`, { width, format: 'webp', options: { quality: 80 } }] as const,
      ]),
    )
    return async (input) => {
      const files = await variants(await images.open(input), requests)
      return {
        files: Object.keys(requests).map((key) => {
          const file = files[key]
          if (!file) throw new Error('Missing variant')
          return file
        }),
      }
    }
  }
  const decode = await prepare(engine, job)
  return async (input) => {
    const image = await decode(input)
    if (job === 'screenshot') return { files: [await image.png()] }
    if (job === 'attachment') return attachment(await image.resize(jpegWidth))
    const files = []
    for (const width of widths) {
      const frame = await image.resize(width)
      if (!frame.webp) throw new Error('Missing WebP encoder')
      files.push(await frame.jpeg(80), await frame.webp(80))
    }
    return { files }
  }
}

const [, , engine, job, dir] = process.argv
if (!engine || !dir || (job !== 'upload' && job !== 'attachment' && job !== 'screenshot'))
  throw new Error('Expected an engine, job and scratch directory')
const input = readFileSync(join(dir, 'input'))
const start = performance.now()
const run = await setup(engine, job)
const setupMs = performance.now() - start
for (let trial = 0; trial < 4; trial++) {
  global.gc?.()
  const t = performance.now()
  const result = await run(input)
  const wallMs = performance.now() - t
  const peakRss = peakRssBytes()
  for (const [index, bytes] of result.files.entries()) {
    if (!bytes.length) throw new Error('Empty file')
    writeFileSync(join(dir, `${trial}-${index}.bin`), bytes)
  }
  console.log(
    trial,
    setupMs,
    wallMs,
    peakRss,
    result.quality ?? 0,
    result.attempts ?? 0,
    result.files.length,
  )
}
