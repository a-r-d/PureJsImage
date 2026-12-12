import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { peakRssBytes } from './peak-rss.ts'

const [, , engine, dir, w, h, ...settings] = process.argv
const width = Number(w)
const height = Number(h)
if (!engine || !dir || !Number.isSafeInteger(width) || !Number.isSafeInteger(height))
  throw new Error('Missing WebP measurement arguments')
const rgba = readFileSync(join(dir, 'input.rgba'))
if (rgba.length !== width * height * 4) throw new Error('Incorrect input length')
const prepare = async (): Promise<(quality: number) => Promise<Uint8Array>> => {
  if (engine === 'sharp') {
    const { default: sharp } = await import('sharp')
    return (quality) =>
      sharp(rgba, { raw: { width, height, channels: 4 } })
        .webp({ quality })
        .toBuffer()
  }
  if (engine === 'jsquash') {
    const { default: encode, init } = await import('@jsquash/webp/encode.js')
    const binary = readFileSync(
      new URL('codec/enc/webp_enc.wasm', import.meta.resolve('@jsquash/webp')),
    )
    await init(await WebAssembly.compile(binary))
    const pixels = {
      width,
      height,
      data: new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength),
      colorSpace: 'srgb' as const,
    }
    return async (quality) => new Uint8Array(await encode(pixels, { quality }))
  }
  const { createImageLibrary } = await import('../../src/index.ts')
  const { webpCodec } = await import('../../src/codec-entries/webp.ts')
  const image = createImageLibrary([webpCodec]).fromRaw(rgba, { width, height, format: 'rgba8' })
  const options = {
    ...(engine.startsWith('effort6') && { effort: 6 }),
    lowMemory: engine.endsWith('-low'),
  }
  return (quality) => image.webp({ quality, ...options }).toBuffer()
}
const encode = await prepare()
await encode(80)
for (const setting of settings) {
  const quality = Number(setting)
  const times: number[] = []
  let result: Uint8Array | undefined
  for (let i = 0; i < 3; i++) {
    const start = performance.now()
    const file = await encode(quality)
    times.push(performance.now() - start)
    if (result && !Buffer.from(file).equals(result)) throw new Error('Nondeterministic WebP output')
    result = file
  }
  if (!result) throw new Error('Missing WebP output')
  writeFileSync(join(dir, `${quality}.webp`), result)
  console.log(quality, ...times, peakRssBytes())
}
