// npm run build, then node benchmark/avif/compare-imagescript.ts decode [repetitions]
// or node benchmark/avif/compare-imagescript.ts encode [ImageScript quality]
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'
import { rgbQuality } from './rgb-quality.ts'

const folder = 'benchmark/corpus/files/avif/'
const fox = 'fox.profile0.8bpc.yuv420.avif'
const plum = 'linku-plum-10bpc-alpha-full.avif'
const cases = [
  [fox, 'cd94cd9d459af6338f77cf401749656b647f88b9e357c737a0a88c34584a46ec'],
  [plum, 'e9ea241d0f0b623f4813a15ada72323dd2483ee19f8246fba66b842f596ab940'],
] as const

const library = async () => {
  const [{ createImageLibrary }, { avifCodec }] = await Promise.all([
    import('purejsimage'),
    import('purejsimage/codecs/avif'),
  ])
  return createImageLibrary([avifCodec])
}

const decode = async (engine: string, phase: string, file: string) => {
  const test = cases.find(([name]) => name === file)
  if (!test) throw new Error('Unknown AVIF file')
  const bytes = await readFile(folder + file)
  const start = performance.now()
  let run: () => Promise<Uint8Array | Uint8ClampedArray>
  if (engine === 'purejsimage') {
    const images = await library()
    run = async () => {
      const { data, format } = await (await images.open(bytes)).toRaw()
      if (format !== 'rgba8' || !(data instanceof Uint8Array)) throw new Error('Expected RGBA8')
      return data
    }
  } else {
    const { Image } = await import('imagescript')
    run = async () => (await Image.decode(bytes, { threads: 1, applyOrientation: false })).bitmap
  }
  const loaded = performance.now()
  const measure = async () => {
    const begin = performance.now()
    const data = await run()
    const end = performance.now()
    if (createHash('sha256').update(data).digest('hex') !== test[1])
      throw new Error('Incorrect RGBA output')
    return { ms: end - begin, totalMs: end - start }
  }
  if (phase === 'warm') {
    for (let i = 0; i < 4; i++) await measure()
    for (let i = 0; i < 4; i++) {
      await setImmediate()
      globalThis.gc?.()
    }
  }
  const base = process.memoryUsage()
  const times = []
  for (let i = 0; i < (phase === 'cold' ? 1 : 7); i++) times.push(await measure())
  const result = times.sort((a, b) => a.ms - b.ms)[times.length >> 1]
  if (!result) throw new Error('No AVIF measurements')
  console.log(
    JSON.stringify({
      engine,
      phase,
      file,
      ms: result.ms,
      ...(phase === 'cold' ? { loadMs: loaded - start, totalMs: result.totalMs } : {}),
      peakMiB: process.resourceUsage().maxRSS / 1024,
      baseRss: base.rss,
      external: base.external,
      arrayBuffers: base.arrayBuffers,
    }),
  )
}

const photos = [
  fox,
  'libavif-paris-icc-exif-xmp.avif',
  'ms-mexico-nonstill-sequence.avif',
  'ms-Tomsk-with-thumbnails.avif',
  'diagnostic-baby-ffmpeg-crf30-yuv420.avif',
  'diagnostic-mc3-sharp-q50-yuv420.avif',
  'kodim03_yuv420_8bpc.avif',
]

const encode = async (quality: number) => {
  const images = await library()
  const { Image } = await import('imagescript')
  const { default: sharp } = await import('sharp')
  for (const file of photos) {
    const {
      data: rgb,
      info: { width, height, channels },
    } = await sharp(folder + file)
      .resize({ width: 512, withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    if (channels !== 3) throw new Error('Expected RGB')
    const source = images.fromRaw(rgb, { width, height, format: 'rgb8' })
    const image = new Image(width, height)
    const rgba = image.bitmap
    for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
      rgba[j] = rgb[i] ?? 0
      rgba[j + 1] = rgb[i + 1] ?? 0
      rgba[j + 2] = rgb[i + 2] ?? 0
      rgba[j + 3] = 255
    }
    const score = async (bytes: Uint8Array, quality: number) => {
      const { data, info } = await sharp(bytes)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
      if (info.width !== width || info.height !== height || data.length !== rgb.length)
        throw new Error('Wrong output dimensions')
      return { quality, bytes: bytes.length, ...rgbQuality(rgb, data, width, height) }
    }
    for (const effort of [1, 2] as const) {
      const reference = await score(
        await image.encodeAVIF({ threads: 1, quality, subsampling: '4:2:0', effort }),
        quality,
      )
      // Bracket the actual file size. No extrapolation and no equality assumption
      // about unrelated encoders' quality scales. Keep both actual encodes.
      let low = 1,
        high = 99
      let below: typeof reference | undefined
      let above: typeof reference | undefined
      while (low <= high) {
        const q = (low + high) >> 1
        const probe = await score(
          await source.avif({ quality: q, chromaSubsampling: '420', effort }).toUint8Array(),
          q,
        )
        if (probe.bytes <= reference.bytes) {
          below = probe
          low = q + 1
        } else {
          above = probe
          high = q - 1
        }
      }
      const matched =
        below && above
          ? {
              psnr:
                below.psnr +
                ((above.psnr - below.psnr) * Math.log(reference.bytes / below.bytes)) /
                  Math.log(above.bytes / below.bytes),
              ssim:
                below.ssim +
                ((above.ssim - below.ssim) * Math.log(reference.bytes / below.bytes)) /
                  Math.log(above.bytes / below.bytes),
            }
          : undefined
      console.log(JSON.stringify({ file, width, height, effort, reference, below, above, matched }))
    }
  }
}

const [, , mode, option, file, phase] = process.argv
if (mode === 'worker' && option && file && phase) await decode(option, phase, file)
else if (mode === 'decode') {
  const count = Number(option ?? 3)
  if (!Number.isSafeInteger(count) || count < 1)
    throw new Error('Expected a positive repetition count')
  const engines = ['purejsimage', 'imagescript']
  for (let run = 0; run < count; run++) {
    for (const [name] of cases)
      for (const phase of ['cold', 'warm'])
        for (const engine of engines) {
          execFileSync(
            process.execPath,
            ['--expose-gc', import.meta.filename, 'worker', engine, name, phase],
            { stdio: 'inherit' },
          )
        }
    engines.reverse()
  }
} else if (mode === 'encode') await encode(Number(option ?? 72))
else throw new Error('Specify decode or encode')
