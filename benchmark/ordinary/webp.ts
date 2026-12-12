import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join, resolve } from 'node:path'
import sharp from 'sharp'
import pkg from '../../package.json' with { type: 'json' }
import corpus from '../corpus/manifest.json' with { type: 'json' }
import { matchedBytes } from '../quality/model.ts'

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const metric = join(
  process.env.QUALITY_METRICS_DIR ??
    '.tmp/jpegxl-oracles/libjxl-v0.12.0/source/build-m7-metrics/tools',
  'ssimulacra2',
)
const metricSha256 = hash(readFileSync(metric))
if (
  metricSha256 !== '820f6a08b46335000c0e2cd8c1c0baef5d343d8717a28682a100f5ee60278740' &&
  execFileSync('git', ['-C', resolve(dirname(metric), '../..'), 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim() !== 'a7a9c787341cf703dede03c2009fa460cae5e5df'
)
  throw new Error('Expected the pinned SSIMULACRA2 binary')
const inputs = [
  ...[
    'tundra-4000x3000',
    'old-faithful-6000x4000',
    'portrait-2400x3000',
    'transparent-logo-1200x480',
  ].map((id) => {
    const fixture = [...corpus.sources, ...corpus.generated].find((item) => item.id === id)
    if (!fixture) throw new Error('Missing quality fixture')
    return {
      id,
      path: `benchmark/corpus/files/${fixture.file}`,
      sha256: fixture.expected.sha256,
      width: id.startsWith('transparent') ? 600 : 800,
    }
  }),
  {
    id: 'text',
    path: 'benchmark/fixtures/jpegxl/pr35-holdout/workbench-screen.png',
    width: 640,
    sha256: 'f1ebc3d9a8ef300ad2008a157d6c5c42e7e020690cc009bada64a873088088ab',
  },
  { id: 'lines', width: 513 },
]
const raster = async (input: (typeof inputs)[number]) => {
  const width = input.width
  if ('path' in input) {
    const original = readFileSync(input.path)
    if (hash(original) !== input.sha256) throw new Error('Unexpected input')
    return sharp(original)
      .toColourspace('srgb')
      .resize({ width, kernel: 'lanczos3' })
      .ensureAlpha()
      .raw()
      .toBuffer()
  }
  const pixels = Buffer.alloc(width * 273 * 4, 255)
  for (let y = 0; y < 273; y++)
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x)
      if (x % 32 === 0 || y % 32 === 0) pixels.fill(245, i, i + 3)
      else {
        pixels[i] = ((x >> 5) * 23 + (y >> 5) * 27) & 255
        pixels[i + 1] = 170
        pixels[i + 2] = (x >> 5) * 12
      }
    }
  return pixels
}
const dir = mkdtempSync(join(os.tmpdir(), 'purejsimage-webp-'))
const ref = join(dir, 'reference.png')
const test = join(dir, 'test.png')
const settings = [20, 40, 50, 60, 75, 80, 90, 95, 100]
const engines = ['default', 'default-low', 'effort6', 'effort6-low', 'sharp', 'jsquash']
const measurements = []
try {
  for (const input of inputs) {
    const rgba = await raster(input)
    const { width, id } = input
    const height = rgba.length / (width * 4)
    writeFileSync(join(dir, 'input.rgba'), rgba)
    const flatten = (bytes: Uint8Array, path: string) =>
      sharp(bytes, { raw: { width, height, channels: 4 } })
        .flatten({ background: 'white' })
        .png()
        .toFile(path)
    await flatten(rgba, ref)
    for (const engine of engines) {
      const stats = execFileSync(
        process.execPath,
        [
          'benchmark/ordinary/webp-worker.ts',
          engine,
          dir,
          String(width),
          String(height),
          ...settings.map(String),
        ],
        { encoding: 'utf8' },
      )
        .trim()
        .split('\n')
      if (stats.length !== settings.length) throw new Error('Incomplete WebP sweep')
      const points = []
      for (const [i, line] of stats.entries()) {
        const values = line.split(' ').map(Number)
        const setting = values[0]
        if (
          !setting ||
          setting !== settings[i] ||
          values.length !== 5 ||
          !values.every(Number.isFinite)
        )
          throw new Error('Invalid timings')
        const encoded = readFileSync(join(dir, `${setting}.webp`))
        const { data, info } = await sharp(encoded)
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true })
        if (
          info.width !== width ||
          info.height !== height ||
          info.channels !== 4 ||
          encoded.toString('ascii', 8, 12) !== 'WEBP'
        )
          throw new Error('Invalid WebP image')
        let maxAlphaError = 0
        for (let j = 3; j < data.length; j += 4)
          maxAlphaError = Math.max(maxAlphaError, Math.abs((data[j] ?? 0) - (rgba[j] ?? 0)))
        if (maxAlphaError) throw new Error(`${engine} changed alpha on ${id}`)
        await flatten(data, test)
        const ssimulacra2 = Number(execFileSync(metric, [ref, test], { encoding: 'utf8' }).trim())
        if (!Number.isFinite(ssimulacra2)) throw new Error('Invalid metric')
        points.push({
          setting,
          bytes: encoded.length,
          ssimulacra2,
          maxAlphaError,
          ms: values.slice(1, 4),
          peakRss: values[4],
          sha256: hash(encoded),
        })
      }
      const bytesAt70 = matchedBytes(points, 70)
      console.log(id, engine, bytesAt70)
      measurements.push({
        id,
        engine,
        width,
        height,
        rgbaSha256: hash(rgba),
        bytesAt70,
        ...(id === 'lines' && { bytesAt55: matchedBytes(points, 55) }),
        points,
      })
    }
  }
  const report = {
    createdAt: new Date().toISOString(),
    node: process.version,
    os: os.release(),
    cpu: os.cpus()[0]?.model,
    sharp: sharp.versions.sharp,
    libwebp: sharp.versions.webp,
    jsquash: pkg.devDependencies['@jsquash/webp'],
    metricSha256,
    inputs,
    measurements,
  }
  writeFileSync(
    'benchmark/results/public/webp-quality.json',
    `${JSON.stringify(report, null, 2)}\n`,
  )
} finally {
  rmSync(dir, { recursive: true, force: true })
}
