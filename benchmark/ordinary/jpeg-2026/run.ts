import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { allFixtures, fixturePath, readManifest } from '../../lib/corpus.ts'
import { createQualityReference, measureQualityPsnr } from '../../lib/quality.ts'
import { validateExecution } from '../../lib/validate-output.ts'
import { workflows } from '../../workflows.ts'
import pkg from './package.json' with { type: 'json' }

const engines = ['sharp', 'purejsimage', 'jimp', 'imagescript', 'jsquash']
const rounds = process.argv.includes('--smoke') ? 1 : engines.length
const versions = pkg.devDependencies
for (const [name, version] of Object.entries(versions)) {
  const path = new URL(`node_modules/${name}/package.json`, import.meta.url)
  const installed: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (
    !installed ||
    typeof installed !== 'object' ||
    !('version' in installed) ||
    installed.version !== version
  )
    throw new Error(`Expected ${name}@${version}. Run npm ci --prefix benchmark/ordinary/jpeg-2026`)
}
if (process.platform !== 'linux') throw new Error('This study measures Linux VmHWM')

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const worker = fileURLToPath(new URL('worker.ts', import.meta.url))
const width = 1200
const height = 900
const quality = 80

type Trial = { wallMs: number; peakRssBytes: number }
const measure = (engine: string, path: string, mode: 'cold' | 'warm') => {
  const raw = execFileSync(
    process.execPath,
    ['--expose-gc', worker, engine, path, mode, String(width), String(height), String(quality)],
    { encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024 },
  )
  const sample: unknown = JSON.parse(raw)
  if (
    !sample ||
    typeof sample !== 'object' ||
    !('wallMs' in sample) ||
    typeof sample.wallMs !== 'number' ||
    !(sample.wallMs > 0) ||
    !('peakRssBytes' in sample) ||
    typeof sample.peakRssBytes !== 'number' ||
    !(sample.peakRssBytes > 0) ||
    !('jpeg' in sample) ||
    typeof sample.jpeg !== 'string'
  )
    throw new Error('Invalid trial')
  return {
    output: Buffer.from(sample.jpeg, 'base64'),
    trial: { wallMs: Number(sample.wallMs.toFixed(3)), peakRssBytes: sample.peakRssBytes },
  }
}

const median = (values: number[]) => {
  const value = values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
  if (value === undefined || values.length % 2 === 0) throw new Error('Expected an odd trial count')
  return value
}
const summarize = (trials: Trial[]) => ({
  medianMs: median(trials.map((trial) => trial.wallMs)),
  medianPeakMiB: median(trials.map((trial) => trial.peakRssBytes)) / 2 ** 20,
  trials,
})

const measuredAt = new Date().toISOString()
const fixtures = []
const results = []
const corpus = allFixtures(await readManifest())
for (const input of ['baseline', 'progressive']) {
  const id = input === 'baseline' ? 'jpeg-resize-1200' : 'jpeg-progressive-resize-1200'
  const workflow = workflows.find((entry) => entry.id === id)
  if (!workflow || workflow.batch) throw new Error('Missing thumbnail workflow')
  const fixture = corpus.find((file) => file.id === workflow.input)
  if (!fixture) throw new Error('Missing input photo')
  const path = fixturePath(fixture)
  const photo = readFileSync(path)
  if (sha256(photo) !== fixture.expected.sha256) throw new Error('Fixture changed')
  fixtures.push({ input, file: fixture.file, bytes: photo.length, sha256: sha256(photo) })
  const reference = createQualityReference(workflow, photo)
  const rows: { engine: string; cold: Trial[]; warm: Trial[]; jpeg: Buffer }[] = engines.map(
    (engine) => ({
      engine,
      cold: [],
      warm: [],
      jpeg: Buffer.alloc(0),
    }),
  )
  // Every engine occupies every position once. Cold and warm never share a process.
  for (let round = 0; round < rounds; round++) {
    const order = rows.slice(round).concat(rows.slice(0, round))
    for (const row of order) {
      for (const mode of ['cold', 'warm'] as const) {
        const { output, trial } = measure(row.engine, path, mode)
        if (row.jpeg.length && !row.jpeg.equals(output))
          throw new Error(`${row.engine} JPEG changed`)
        row.jpeg = output
        row[mode].push(trial)
        console.error(input, round + 1, row.engine, mode, trial.wallMs, trial.peakRssBytes)
      }
    }
  }

  for (const { engine, cold, warm, jpeg } of rows) {
    const check = await validateExecution({ workflow, execution: { output: jpeg } })
    if (!check.valid) throw new Error(`${engine}: ${check.errors.join(', ')}`)
    const psnr = measureQualityPsnr(jpeg, reference)
    if (typeof psnr !== 'number' || !Number.isFinite(psnr) || psnr < 18)
      throw new Error(`${engine} failed the quality check`)
    const { isProgressive, chromaSubsampling } = await sharp(jpeg).metadata()
    results.push({
      input,
      engine,
      outputBytes: jpeg.length,
      sha256: sha256(jpeg),
      psnrDb: Number(psnr.toFixed(3)),
      progressive: isProgressive,
      chromaSubsampling,
      cold: summarize(cold),
      warm: summarize(warm),
    })
  }
}
const environment = {
  node: process.version,
  platform: process.platform,
  release: os.release(),
  arch: process.arch,
  cpu: os.cpus()[0]?.model,
  logicalCpus: os.cpus().length,
  sharpConcurrency: sharp.concurrency(),
  libvips: sharp.versions.vips,
}
console.log(
  JSON.stringify(
    {
      measuredAt,
      environment,
      versions,
      width,
      height,
      quality,
      rounds,
      fixtures,
      results,
    },
    null,
    2,
  ),
)
