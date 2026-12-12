import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import pkg from '../../package.json' with { type: 'json' }
import { jobs, jpegWidth, maxAttempts, maxBytes, maxQuality, minQuality, widths } from './jobs.ts'

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const photo = readFileSync('benchmark/corpus/files/tundra-4000x3000.jpg')
const tile = readFileSync('benchmark/fixtures/jpegxl/pr35-holdout/workbench-screen.png')
if (
  hash(photo) !== 'af55711534d744a385a805d7c0ff20c7e32c19f9fb886b468b078af24ddb8ab6' ||
  hash(tile) !== 'f1ebc3d9a8ef300ad2008a157d6c5c42e7e020690cc009bada64a873088088ab'
)
  throw new Error('Unexpected benchmark fixture')

const width = 3840
const height = 2880
const raw = { width, height, channels: 4 } as const
const screen = await sharp({ create: { ...raw, background: '#00000000' } })
  .composite([{ input: tile, tile: true }])
  .raw()
  .toBuffer()
// Transparent gutters with a 255-pixel fade on each side.
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const i = 4 * (y * width + x)
    const alpha = Math.min(x - 32, width - 33 - x, 255)
    if (alpha <= 0) screen.fill(0, i, i + 4)
    else screen[i + 3] = alpha
  }
}
const png = await sharp(screen, { raw }).png().toBuffer()
const targets = new Map<number, Buffer>()
for (const w of [...widths, jpegWidth])
  targets.set(w, await sharp(photo).resize({ width: w }).removeAlpha().raw().toBuffer())

const validate = async (bytes: Buffer, format: string, w: number) => {
  const image = sharp(bytes)
  if ((await image.metadata()).format !== format) throw new Error('Wrong output format')
  const { data, info } = await (format === 'png' ? image.ensureAlpha() : image.removeAlpha())
    .raw()
    .toBuffer({ resolveWithObject: true })
  if (info.width !== w || info.height !== (w * 3) / 4) throw new Error('Wrong output dimensions')
  const file = { format, width: w, bytes: bytes.length, sha256: hash(bytes) }
  if (format === 'png') {
    if (!data.equals(screen)) throw new Error('Changed RGBA pixels')
    return { ...file, exact: true }
  }
  const reference = targets.get(w)
  if (!reference || data.length !== reference.length) throw new Error('Invalid RGB output')
  let error = 0
  for (let i = 0; i < data.length; i++) error += ((data[i] ?? 0) - (reference[i] ?? 0)) ** 2
  const psnr = 10 * Math.log10((255 ** 2 * data.length) / error)
  if (!Number.isFinite(psnr) || psnr < 18) throw new Error(`Bad photo output: ${psnr} dB`)
  return { ...file, psnr }
}

const deps = pkg.devDependencies
const engines = {
  purejsimage: pkg.version,
  sharp: sharp.versions.sharp,
  jimp: deps.jimp,
  'image-js': deps['image-js'],
  imagescript: deps.imagescript,
  jsquash: {
    jpeg: deps['@jsquash/jpeg'],
    png: deps['@jsquash/png'],
    resize: deps['@jsquash/resize'],
    webp: deps['@jsquash/webp'],
  },
}
const measurements = []
for (const job of jobs) {
  const expected =
    job === 'upload'
      ? widths.flatMap((w) => [
          { format: 'jpeg', w },
          { format: 'webp', w },
        ])
      : job === 'attachment'
        ? [{ format: 'jpeg', w: jpegWidth }]
        : [{ format: 'png', w: width }]
  for (const engine of Object.keys(engines)) {
    if (job === 'upload' && (engine === 'jimp' || engine === 'image-js')) {
      measurements.push({ job, engine, status: 'unsupported', reason: 'No WebP encoder' })
      continue
    }
    const dir = mkdtempSync(join(os.tmpdir(), 'purejsimage-job-'))
    let status = 'failed'
    try {
      writeFileSync(join(dir, 'input'), job === 'screenshot' ? png : photo)
      const lines = execFileSync(
        process.execPath,
        ['--expose-gc', 'benchmark/ordinary/node-worker.ts', engine, job, dir],
        { encoding: 'utf8' },
      )
        .trim()
        .split('\n')
      if (lines.length !== 4) throw new Error('Incomplete trials')
      const trials = []
      status = 'incorrect'
      for (const [trial, line] of lines.entries()) {
        const values = line.split(' ').map(Number)
        const [index, setupMs, wallMs, peakRss, quality, attempts, count] = values
        if (
          values.length !== 7 ||
          !values.every(Number.isFinite) ||
          trial !== index ||
          !setupMs ||
          !wallMs ||
          !peakRss ||
          count !== expected.length
        )
          throw new Error('Invalid worker result')
        const files = []
        for (const [i, { format, w }] of expected.entries()) {
          const bytes = readFileSync(join(dir, `${trial}-${i}.bin`))
          if (
            job === 'attachment' &&
            (bytes.length > maxBytes ||
              !quality ||
              quality < minQuality ||
              quality > maxQuality ||
              !attempts ||
              attempts > maxAttempts)
          )
            throw new Error('Attachment outside budget')
          const file = await validate(bytes, format, w)
          if (trial > 0 && file.sha256 !== trials[0]?.files[i]?.sha256)
            throw new Error('Nondeterministic output')
          files.push(file)
        }
        trials.push({
          trial,
          setupMs,
          wallMs,
          peakRss,
          ...(job === 'attachment' && { quality, attempts }),
          files,
        })
      }
      const warm = trials
        .slice(1)
        .map((t) => t.wallMs)
        .sort((a, b) => a - b)
      const medianMs = warm[1]
      if (!medianMs) throw new Error('Missing median')
      console.log(job, engine, medianMs)
      measurements.push({
        job,
        engine,
        status: 'ok',
        medianMs,
        jobsPerSecond: 1000 / medianMs,
        trials,
      })
    } catch (error) {
      const reason = String(error).split('\n')[0]
      console.error(job, engine, status, reason)
      measurements.push({ job, engine, status, reason })
      process.exitCode = 1
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
const report = {
  createdAt: new Date().toISOString(),
  node: process.version,
  os: os.release(),
  cpu: os.cpus()[0]?.model,
  engines,
  photoSha256: hash(photo),
  tileSha256: hash(tile),
  screenSha256: hash(png),
  screenRgbaSha256: hash(screen),
  widths,
  quality: 80,
  jpegWidth,
  maxBytes,
  minQuality,
  maxQuality,
  maxAttempts,
  measurements,
}
writeFileSync('benchmark/results/public/ordinary-jobs.json', `${JSON.stringify(report, null, 2)}\n`)
