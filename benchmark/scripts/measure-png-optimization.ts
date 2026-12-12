// Linux, after npm run build. Parent prepares and verifies. Each trial is a
// separate process, including the pngquant CLI. All consume the same PNG.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const fixtures = [
  [
    'logo',
    'corpus/files/transparent-logo-1200x480.png',
    '9c8a0d21e5094ca6080068ddc0bed3d2b0b660b4ad11535605a82b8086340d4b',
  ],
  [
    'gradient',
    'corpus/files/rgba-gradient-4000x3000.png',
    '3cb67d0ce361dbbf1d44b8e280db8a7bb68fe4e33566837ddfe64809d38e60c5',
  ],
  [
    'screen',
    'fixtures/jpegxl/pr35-holdout/workbench-screen.png',
    'f1ebc3d9a8ef300ad2008a157d6c5c42e7e020690cc009bada64a873088088ab',
  ],
  [
    'photo',
    'corpus/files/tundra-4000x3000.jpg',
    'af55711534d744a385a805d7c0ff20c7e32c19f9fb886b468b078af24ddb8ab6',
  ],
] as const

const engine = process.argv[2]
if (engine) {
  const input = readFileSync(0)
  if (engine === 'sharp') {
    const { default: sharp } = await import('sharp')
    sharp.concurrency(1)
    sharp.cache(false)
    process.stdout.write(
      await sharp(input).png({ palette: true, colours: 256, dither: 0 }).toBuffer(),
    )
  } else {
    const { createImageLibrary } = await import('../../dist/index.js')
    const { pngCodec } = await import('../../dist/codecs/png.js')
    const image = await createImageLibrary([pngCodec]).open(input)
    process.stdout.write(
      await image
        .png(
          engine === 'quantized'
            ? { quantize: { colors: 256 } }
            : { optimize: engine === 'optimized' },
        )
        .toBuffer(),
    )
  }
} else {
  const { default: sharp } = await import('sharp')
  for (const [name, file, hash] of fixtures) {
    const original = readFileSync(`benchmark/${file}`)
    if (createHash('sha256').update(original).digest('hex') !== hash)
      throw new Error('Unexpected fixture')
    const input = await sharp(original).resize(512).ensureAlpha().png().toBuffer()
    const reference = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    let ordinary = Infinity
    for (const method of ['ordinary', 'optimized', 'quantized', 'sharp', 'pngquant']) {
      const trials = []
      for (let i = 0; i < 3; i++) {
        const args =
          method === 'pngquant'
            ? ['pngquant', '--nofs', '--speed', '4', '256', '-']
            : [process.execPath, fileURLToPath(import.meta.url), method]
        const start = performance.now()
        const child = spawnSync('/usr/bin/time', ['-f', 'rss=%M', ...args], {
          input,
          env: { ...process.env, OMP_NUM_THREADS: '1', RAYON_NUM_THREADS: '1' },
          maxBuffer: 4 * 1024 * 1024,
        })
        const ms = performance.now() - start
        const rssKiB = Number(/rss=(\d+)/.exec(child.stderr.toString())?.[1])
        if (child.status !== 0 || !rssKiB) throw new Error(child.stderr.toString())
        const output = child.stdout
        const { data, info } = await sharp(output)
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true })
        if (info.width !== reference.info.width || info.height !== reference.info.height)
          throw new Error('Invalid dimensions')
        if (method === 'ordinary') ordinary = output.length
        if (method === 'ordinary' || method === 'optimized') {
          if (!reference.data.equals(data) || output.length > ordinary)
            throw new Error('Lossless regression')
        }
        const error = [0, 255].map((bg) => {
          let sum = 0
          for (let j = 0; j < data.length; j += 4)
            for (let c = 0; c < 3; c++) {
              const a = ((data[j + c] ?? 0) - bg) * (data[j + 3] ?? 0)
              const b = ((reference.data[j + c] ?? 0) - bg) * (reference.data[j + 3] ?? 0)
              sum += ((a - b) / 255) ** 2
            }
          return Math.sqrt(sum / (info.width * info.height * 3)).toFixed(2)
        })
        trials.push({
          name,
          method,
          bytes: output.length,
          ms: Math.round(ms),
          peakMiB: Math.round(rssKiB / 1024),
          error,
        })
      }
      console.log(JSON.stringify(trials.sort((a, b) => a.ms - b.ms)[1]))
    }
  }
}
