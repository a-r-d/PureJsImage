// See lossless.md for source directories, fixture preparation and methodology.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { webpCodec } from '../../src/codec-entries/webp.ts'
import type { createLosslessWebpEncoder } from '../../src/codecs/webp-lossless-encode.ts'
import { createImageLibrary, Uint8ArraySink } from '../../src/index.ts'

const images = createImageLibrary([webpCodec])
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const corpus = 'benchmark/corpus/files'
const assets = 'docs-astro/public/assets'
const photos = 'benchmark/jpegxl/production-program/visual-contrast-20260929'
interface Fixture {
  name: string
  file?: string
  width?: number
}
const sets: Record<string, Fixture[]> = {
  large: [{ name: 'tundra', file: `${corpus}/tundra-4000x3000.jpg` }],
  matrix: [
    { name: 'photo', file: `${photos}/original-im26-1030-center.png` },
    { name: 'ui', file: 'benchmark/fixtures/jpegxl/pr35-holdout/workbench-screen.png', width: 480 },
    { name: 'tux', file: `${corpus}/webp-lossless-tux-386x395.webp` },
    { name: 'gradient' },
    { name: 'indexed' },
    { name: 'hidden' },
    { name: 'noise' },
    { name: 'tiny' },
  ],
  graphics: [
    ...[
      '4d-stem-explorer',
      'hdr-surgery-og',
      'jpeg-xl-og',
      'ome-zarr-open-graph',
      'purejsimage-og',
      'scientific-hyperspectral-envi-viewer',
    ].map((name) => ({ name, file: `${assets}/${name}.png` })),
    { name: 'chart', file: 'benchmark/results/competitors-speed-2026-08-10.png' },
    { name: 'tissue', file: 'tests/fixtures/aperio-33003-first-tile-openslide.png' },
  ],
  holdout: [
    ...['tundra-4000x3000', 'old-faithful-6000x4000', 'portrait-2400x3000'].map((name) => ({
      name,
      file: `${corpus}/${name}.jpg`,
      width: 800,
    })),
    { name: 'logo', file: `${corpus}/transparent-logo-1200x480.png`, width: 600 },
    { name: 'rose', file: `${corpus}/webp-lossless-rose-400x301.webp` },
    { name: 'viewer', file: `${assets}/readme/whole-slide-viewer.jpg` },
    { name: 'header', file: `${photos}/screenshot-header.png` },
    { name: 'galaxy', file: `${assets}/readme/hubble-galaxy.jpg` },
    { name: 'lines' },
  ],
}

const [base, set = 'matrix', ...variants] = process.argv.slice(2)
if (!base) throw new Error('Expected a baseline checkout')
const fixtures: Fixture[] | undefined =
  set === 'original' ? [...(sets.graphics ?? []), { name: 'china' }, { name: 'flower' }] : sets[set]
if (!fixtures) throw new Error('Expected matrix, graphics, original, holdout or large')

const raster = async ({ name, file, width: resize }: Fixture) => {
  if (name === 'china' || name === 'flower') {
    const data = await readFile(resolve(base, 'samples', `${name}.raw`))
    assert.equal(data.length, 640 * 427 * 4)
    return { data, width: 640, height: 427 }
  }
  if (file) {
    const source = sharp(file).toColourspace('srgb')
    if (resize) source.resize({ width: resize })
    const { data, info } = await source.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    return { data, width: info.width, height: info.height }
  }
  const width = name === 'tiny' ? 7 : name === 'lines' ? 513 : 257
  const height = name === 'tiny' ? 5 : name === 'lines' ? 273 : 193
  const data = Buffer.alloc(width * height * 4, 255)
  let seed = 71
  for (let i = 0; i < width * height; i++) {
    const x = i % width,
      y = Math.floor(i / width)
    const offset = i * 4
    if (name === 'lines') {
      if (x % 32 === 0 || y % 32 === 0) data.fill(245, offset, offset + 3)
      else data.set([((x >> 5) * 23 + (y >> 5) * 27) & 255, 170, (x >> 5) * 12], offset)
    } else if (name === 'indexed') {
      const index = ((x >> 2) ^ (y >> 3)) & 15
      data.set([index * 17, 255 - index * 13, index * 5, index * 17], offset)
    } else if (name === 'noise') {
      for (let j = 0; j < 3; j++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        data[offset + j] = seed >>> 24
      }
    } else data.set([x, y, (x + y) >>> 1, name === 'hidden' && x % 9 < 4 ? 0 : 255], offset)
  }
  return { data, width, height }
}

type Encoder = (input: Awaited<ReturnType<typeof raster>>, effort: number) => Promise<Buffer>
const load = async (file: string): Promise<Encoder> => {
  const encoder: typeof createLosslessWebpEncoder = (
    await import(pathToFileURL(resolve(file)).href)
  ).createLosslessWebpEncoder
  return async ({ width, height, data }, effort) => {
    const sink = new Uint8ArraySink()
    const output = await encoder(sink, {
      width,
      height,
      pixelFormat: 'rgba8',
      options: { lossless: true, effort },
    })
    await output.write({ x: 0, y: 0, width, height, stride: width * 4, data, format: 'rgba8' })
    await output.finish()
    return Buffer.from(sink.toUint8Array())
  }
}
const native: Encoder = ({ width, height, data }, effort) =>
  sharp(data, { raw: { width, height, channels: 4 } })
    .webp({ lossless: true, exact: true, quality: 100, effort })
    .toBuffer()

const modulePath = 'src/codecs/webp-lossless-encode.ts'
const encoders = new Map<string, Encoder>([
  ['base', await load(resolve(base, modulePath))],
  ['current', await load(modulePath)],
  ['native', native],
])
for (const file of variants) encoders.set(basename(file), await load(file))
const rounds = Number(process.env.ROUNDS ?? 3)
assert.ok(Number.isSafeInteger(rounds) && rounds >= 2)
const efforts =
  process.env.EFFORTS?.split(',').map(Number) ?? (set === 'matrix' ? [0, 1, 2, 3, 4, 5, 6] : [4])
const order = [...encoders].filter(([name]) => !process.env.ONLY || name === process.env.ONLY)
assert.ok(order.length, 'Unknown encoder')
interface Sample {
  fixture: string
  effort: number
  name: string
  pixels: number
  ms: number
  decodeMs: number
  bytes: number
}
const samples: Sample[] = []
for (const fixture of fixtures) {
  const input = await raster(fixture)
  const { width, height, data } = input
  const inputHash = sha(data)
  for (const effort of efforts) {
    assert.ok(Number.isInteger(effort) && effort >= 0 && effort <= 6)
    const outputs = new Map<string, string>()
    for (let round = -1; round < rounds; round++) {
      for (const [name, encode] of round % 2 ? [...order].reverse() : order) {
        const start = performance.now()
        const bytes = await encode(input, effort)
        const ms = performance.now() - start
        const hash = sha(bytes)
        if (round === -1) {
          outputs.set(name, hash)
          const decoded = await sharp(bytes).ensureAlpha().raw().toBuffer()
          assert.ok(decoded.equals(data), `native decode: ${fixture.name} ${name} ${effort}`)
        } else assert.equal(hash, outputs.get(name), 'nondeterministic encode')
        const t = performance.now()
        const raw = await (await images.open(bytes)).toRaw({ format: 'rgba8' })
        const decodeMs = performance.now() - t
        assert.equal(raw.format, 'rgba8')
        assert.ok(raw.data instanceof Uint8Array)
        assert.ok(data.equals(raw.data), `JS decode: ${fixture.name} ${name} ${effort}`)
        if (round >= 0)
          samples.push({
            fixture: fixture.name,
            effort,
            name,
            pixels: width * height,
            ms,
            decodeMs,
            bytes: bytes.length,
          })
        console.log(
          JSON.stringify({
            fixture: fixture.name,
            width,
            height,
            inputHash,
            name,
            effort,
            round,
            bytes: bytes.length,
            hash,
            ms,
            decodeMs,
            peakKiB: process.resourceUsage().maxRSS,
          }),
        )
      }
    }
  }
}

const median = (values: number[]) => {
  const sorted = values.sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const right = sorted[middle]
  assert.ok(right !== undefined)
  return sorted.length % 2 ? right : ((sorted[middle - 1] ?? 0) + right) / 2
}

// Keep stdout machine-readable. Aggregate by bytes and elapsed time, so a
// tiny icon has the same weight per byte and pixel as a full-size photo.
for (const effort of efforts) {
  for (const [name] of order) {
    let bytes = 0,
      baseline = 0,
      pixels = 0,
      encode = 0,
      decode = 0
    const savings: number[] = []
    for (const fixture of fixtures) {
      const rows: Sample[] = samples.filter(
        (s) => s.effort === effort && s.fixture === fixture.name,
      )
      const measured = rows.filter((s) => s.name === name)
      const first = measured[0]
      assert.ok(first)
      bytes += first.bytes
      pixels += first.pixels
      encode += median(measured.map((s) => s.ms))
      decode += median(measured.map((s) => s.decodeMs))
      const reference = rows.find((s) => s.name === 'base')
      if (reference) {
        baseline += reference.bytes
        savings.push(100 * (1 - first.bytes / reference.bytes))
      }
    }
    console.error(
      JSON.stringify({
        effort,
        name,
        bytes,
        encodeMPs: pixels / encode / 1000,
        decodeMPs: pixels / decode / 1000,
        ...(baseline && {
          savedPct: 100 * (1 - bytes / baseline),
          medianPct: median(savings),
          worstPct: Math.min(...savings),
          smaller: savings.filter((s) => s > 0).length,
          same: savings.filter((s) => s === 0).length,
          larger: savings.filter((s) => s < 0).length,
        }),
      }),
    )
  }
}
