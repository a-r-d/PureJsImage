// Run from the repository root. Scratch files stay in this checkout.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import sharp from 'sharp'
import corpus from '../corpus/manifest.json' with { type: 'json' }
import { avifFixtures } from '../avif/corpus.ts'
import holdout from '../jpegxl/production-program/pr35-holdout-manifest.json' with { type: 'json' }
import { loadEncoders, type Raster } from './encoders.ts'
import { formats, type Format, matchedBytes, type Point, type Series, targets } from './model.ts'

const { values } = parseArgs({ options: { format: { type: 'string' } } })
const selected = formats.filter((f) => values.format === undefined || f === values.format)
if (!selected.length) throw new Error(`--format must be one of ${formats.join(', ')}`)
const tmpRoot = '.tmp/quality-curves'
const output = values.format
  ? join(tmpRoot, `${values.format}.json`)
  : 'docs-astro/src/data/quality-curves.json'
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const tools =
  process.env.QUALITY_METRICS_DIR ??
  join(
    dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir')),
    '.tmp/jpegxl-oracles/libjxl-v0.12.0/source/build-m7-metrics/tools',
  )
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const pinned = [
  ['ssimulacra2', '820f6a08b46335000c0e2cd8c1c0baef5d343d8717a28682a100f5ee60278740'],
  ['butteraugli_main', '2bf52b536892c8b027843dd9fd72316262a524d22270e53ef12e9c971b0c6bde'],
] as const
const metricBinaries = Object.fromEntries(
  await Promise.all(
    pinned.map(async ([name, pin]) => {
      const hash = sha256(await readFile(join(tools, name)))
      // A local build from the pinned source can legitimately have different binary hashes.
      if (
        hash !== pin &&
        git('-C', resolve(tools, '../..'), 'rev-parse', 'HEAD') !==
          'a7a9c787341cf703dede03c2009fa460cae5e5df'
      ) {
        throw new Error(
          `Unrecognized ${name}. Use the published binaries or build the pinned libjxl checkout.`,
        )
      }
      return [name, hash] as const
    }),
  ),
)

async function packageVersion(path: string) {
  const value: unknown = JSON.parse(await readFile(path, 'utf8'))
  if (
    !value ||
    typeof value !== 'object' ||
    !('version' in value) ||
    typeof value.version !== 'string'
  )
    throw new Error(`Missing version in ${path}`)
  return value.version
}

function corpusImage(id: string, label: string, width: number) {
  const row = [...corpus.sources, ...corpus.generated].find((x) => x.id === id)
  if (!row) throw new Error(`Missing corpus input ${id}`)
  return {
    id,
    label,
    width,
    path: `benchmark/corpus/files/${row.file}`,
    sha256: row.expected.sha256,
  }
}
const kodak = avifFixtures.find((x) => x.file === 'kodim03_yuv420_8bpc.avif')
const screen = holdout.cases.find((x) => x.id === 'workbench-screen')
if (!kodak || !screen) throw new Error('Missing pinned Kodak or workbench fixture')
const inputs = [
  corpusImage('tundra-4000x3000', 'Tundra', 800),
  corpusImage('avif-fox-profile0-1204x800', 'Fox', 512),
  {
    id: 'kodim03',
    label: 'Kodak 03',
    width: 512,
    path: `benchmark/corpus/files/avif/${kodak.file}`,
    sha256: kodak.expected.sha256,
  },
  corpusImage('transparent-logo-1200x480', 'Logo', 600),
  {
    id: screen.id,
    label: 'Workbench screenshot',
    width: 640,
    path: screen.path,
    sha256: screen.sha256,
  },
]

const rgbPng = (rgb: Uint8Array, width: number, height: number, channels: 3 | 4 = 3) =>
  sharp(rgb, { raw: { width, height, channels } }).removeAlpha().png().toBuffer()

async function measure(
  format: Format,
  file: Uint8Array,
  raster: Raster,
  reference: string,
  decoded: string,
) {
  const input = format === 'jxl' ? pool.decodeJxl(file) : file
  const pipeline = sharp(input)
  const metadata = await pipeline.metadata()
  const expected = format === 'jxl' ? 'png' : format === 'avif' ? 'heif' : format
  if (metadata.format !== expected || (format === 'avif' && metadata.compression !== 'av1'))
    throw new Error(`Invalid ${format} output`)
  const { data, info } = await pipeline
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })
  if (
    info.width !== raster.width ||
    info.height !== raster.height ||
    (info.channels !== 3 && info.channels !== 4) ||
    data.length !== raster.width * raster.height * info.channels
  )
    throw new Error('Decoded raster dimensions changed')
  let error = 0
  for (let s = 0, d = 0; d < data.length; s += 3, d += info.channels) {
    if (info.channels === 4 && data[d + 3] !== 255) throw new Error('Encoder changed opacity')
    for (let c = 0; c < 3; c++) error += ((data[d + c] ?? 0) - (raster.rgb[s + c] ?? 0)) ** 2
  }
  await writeFile(decoded, await rgbPng(data, info.width, info.height, info.channels))
  const metric = (name: string) => {
    const result = execFileSync(join(tools, name), [reference, decoded], { encoding: 'utf8' })
    // butteraugli_main prints maximum distance on its first line, then the 3-norm.
    const score = Number(result.trim().split(/\s+/u)[0])
    if (!result.trim() || !Number.isFinite(score))
      throw new Error(`Invalid ${name} result: ${result}`)
    return score
  }
  const psnr =
    error === 0 ? ('Infinity' as const) : 10 * Math.log10((255 ** 2 * raster.rgb.length) / error)
  return {
    bytes: file.length,
    encodedSha256: sha256(file),
    ssimulacra2: metric('ssimulacra2'),
    butteraugli: metric('butteraugli_main'),
    psnr,
  }
}

sharp.concurrency(1)
const packages = [
  '@jsquash/jpeg',
  '@jsquash/webp',
  '@jsquash/avif',
  '@jsquash/jxl',
  'imagescript',
  'jimp',
  'jpeg-js',
  'image-js',
  'wasm-vips',
  '@stacksjs/ts-avif',
  'sharp',
]
const versions = Object.fromEntries(
  await Promise.all(
    packages.map(
      async (name) => [name, await packageVersion(`node_modules/${name}/package.json`)] as const,
    ),
  ),
)
await mkdir(tmpRoot, { recursive: true })
const work = await mkdtemp(join(tmpRoot, 'run-'))
const reference = join(work, 'reference.png')
const decoded = join(work, 'decoded.png')
const pool = await loadEncoders(selected)
try {
  const images = []
  const charts: { format: Format; image: string; series: Series[] }[] = []
  for (const input of inputs) {
    const original = await readFile(input.path)
    if (sha256(original) !== input.sha256) throw new Error(`Checksum mismatch: ${input.path}`)
    const { data: rgb, info } = await sharp(original)
      .toColourspace('srgb')
      .flatten({ background: 'white' })
      .resize({ width: input.width, kernel: 'lanczos3' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    if (info.channels !== 3 || info.width !== input.width)
      throw new Error('Expected normalized RGB8 input')
    const rgba = Buffer.alloc(info.width * info.height * 4, 255)
    for (let s = 0, d = 0; s < rgb.length; s += 3, d += 4) {
      rgba[d] = rgb[s] ?? 0
      rgba[d + 1] = rgb[s + 1] ?? 0
      rgba[d + 2] = rgb[s + 2] ?? 0
    }
    const rgbSha256 = sha256(rgb)
    const rgbaSha256 = sha256(rgba)
    images.push({ ...input, height: info.height, rgbSha256, rgbaSha256 })
    await writeFile(reference, await rgbPng(rgb, info.width, info.height))
    const raster = { rgb, rgba, width: info.width, height: info.height }
    for (const format of selected) {
      const series: Series[] = []
      for (const encoder of await pool.forRaster(format, raster)) {
        console.log(`${input.label} / ${format} / ${encoder.name}`)
        const points: Point[] = []
        for (const setting of [...encoder.settings, null]) {
          try {
            const file = await encoder.encode(setting)
            points.push({ setting, ...(await measure(format, file, raster, reference, decoded)) })
          } catch (cause) {
            throw new Error(
              `${input.label} / ${format} / ${encoder.name} / ${setting ?? 'default'} failed`,
              { cause },
            )
          }
        }
        if (sha256(rgb) !== rgbSha256 || sha256(rgba) !== rgbaSha256)
          throw new Error(`${encoder.name} modified the reference samples`)
        series.push({
          encoder: encoder.name,
          parameter: encoder.parameter,
          points,
          matchedBytes: targets.map((target) => matchedBytes(points, target)),
        })
      }
      charts.push({ format, image: input.id, series })
    }
  }
  const report = {
    schemaVersion: 1,
    purejsimageRevision: git('rev-parse', 'HEAD'),
    purejsimageVersion: await packageVersion('package.json'),
    nodeVersion: process.version,
    platform: process.platform,
    architecture: process.arch,
    packages: versions,
    sharpLibraries: sharp.versions,
    wasmVipsLibrary: pool.vipsVersion,
    metrics: {
      libjxl: '0.12.0',
      revision: 'a7a9c787341cf703dede03c2009fa460cae5e5df',
      sha256: metricBinaries,
    },
    normalization: 'Sharp, sRGB8, white matte, Lanczos3 resize by width, opaque RGB/RGBA',
    decoders: { jpeg: 'Sharp', webp: 'Sharp', avif: 'Sharp', jxl: 'wasm-vips / libjxl' },
    settings:
      'Only the listed quality, Q or lossy distance is set. ImageScript and wasm-vips use one thread. wasm-vips selects AV1 for HEIF. Null denotes the actual encoder default.',
    targets,
    images,
    charts,
  }
  const staged = join(work, 'report.json')
  await writeFile(staged, `${JSON.stringify(report, null, 2)}\n`)
  await rename(staged, output)
  console.log(`Wrote ${output}`)
} finally {
  pool.close()
  await rm(work, { recursive: true, force: true })
}
