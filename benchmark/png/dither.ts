// Run from the repository root. See dither.md for the baseline and control.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { nodeRuntime } from '../../src/node-runtime.ts'
import { Uint8ArraySink } from '../../src/sink.ts'

const load = async (root: string) => {
  const file = (name: string) => pathToFileURL(resolve(root, 'src/codecs', name)).href
  const { createPngEncoder }: typeof import('../../src/codecs/png-encode.ts') = await import(
    file('png-encode.ts')
  )
  const { createPngAnimationEncoder }: typeof import('../../src/codecs/png-animation-encode.ts') =
    await import(file('png-animation-encode.ts'))
  return { createPngEncoder, createPngAnimationEncoder }
}

interface Sample {
  width: number
  height: number
  data: Uint8Array
  frames: number
  format: 'rgb8' | 'rgba8'
}

const encode = async (
  codec: Awaited<ReturnType<typeof load>>,
  { width, height, data, frames, format }: Sample,
  colors: number,
  dither: number,
) => {
  const sink = new Uint8ArraySink()
  const request = {
    width,
    height,
    pixelFormat: format,
    runtime: nodeRuntime,
    options: { quantize: { colors, dither } },
  }
  const stride = data.length / height / frames
  const animation =
    frames > 1
      ? await codec.createPngAnimationEncoder(sink, { ...request, frameCount: frames })
      : undefined
  for (let i = 0; i < frames; i++) {
    const encoder = animation
      ? await animation.frame({ durationMs: 80 })
      : await codec.createPngEncoder(sink, request)
    await encoder.write({
      x: 0,
      y: 0,
      width,
      height,
      stride,
      format,
      data: data.subarray(i * stride * height, (i + 1) * stride * height),
    })
    await encoder.finish()
  }
  await animation?.finish()
  return Buffer.from(sink.toUint8Array())
}

const directory = 'benchmark/jpegxl/production-program/visual-contrast-20260929'
const sources = new Map([
  ...['1009', '1030', '1221', '5034', '5052'].map(
    (id) => [id, `${directory}/original-im26-${id}-center.png`] as const,
  ),
  ['header', `${directory}/screenshot-header.png`],
  ['kodak', 'benchmark/corpus/files/avif/kodim03_yuv420_8bpc.avif'],
  ['galaxy', 'docs-astro/public/assets/readme/hubble-galaxy.jpg'],
  ['wpt', 'benchmark/corpus/files/wpt-webcodecs-mozjpeg-rgb.jpg'],
  ['nebula', 'docs-astro/public/assets/readme/hubble-nebula.jpg'],
  ['viewer', 'docs-astro/public/assets/readme/whole-slide-viewer.jpg'],
  ['tux', 'benchmark/corpus/files/webp-lossless-tux-386x395.webp'],
])
const sample = async (name: string): Promise<Sample> => {
  const source = sources.get(name)
  if (source) {
    const { data, info } = await sharp(source)
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true })
    assert.ok(info.channels === 3 || info.channels === 4)
    return {
      width: info.width,
      height: info.height,
      data,
      frames: 1,
      format: info.channels === 3 ? 'rgb8' : 'rgba8',
    }
  }
  if (
    !['icon', '4mp', '6mp', 'gradient', 'texture', 'noise', 'pixel-art', 'alpha', 'apng'].includes(
      name,
    )
  )
    throw new Error(`Unknown sample ${name}`)
  const widths = new Map([
    ['icon', 32],
    ['4mp', 2048],
    ['6mp', 2560],
    ['gradient', 1024],
  ])
  const width = widths.get(name) ?? 384
  const height = name === '6mp' ? 2400 : width
  const frames = name === 'apng' ? 4 : 1
  const channels = name === 'alpha' ? 4 : 3
  const data = new Uint8Array(width * height * frames * channels)
  let seed = 123456
  for (let i = 0; i < width * height * frames; i++) {
    const x = i % width,
      y = Math.floor(i / width)
    for (let c = 0; c < 3; c++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const value =
        c === 0 ? (x * 255) / width : c === 1 ? (y * 255) / height : ((x + y) * 128) / width
      data[i * channels + c] =
        name === 'noise'
          ? seed >>> 24
          : name === 'texture'
            ? ((x * 37) ^ (y * 13) ^ (seed >>> 28)) * (c + 1)
            : name === 'pixel-art'
              ? Math.floor(value / 32) * 32
              : value
    }
    if (channels === 4)
      data[i * 4 + 3] = Math.min(
        255,
        Math.max(0, 512 - 2 * Math.hypot(x - width / 2, y - height / 2)),
      )
  }
  return { width, height, data, frames, format: channels === 3 ? 'rgb8' : 'rgba8' }
}

const [base, control, run = '0', mode = 'main', candidate = '.'] = process.argv.slice(2)
if (!base || !control) throw new Error('Expected baseline and control source directories')
const codecs = [await load(base), await load(control), await load(candidate)]
const names =
  mode === 'matrix' || mode === 'threshold'
    ? ['1009', 'alpha', 'icon']
    : mode === 'large'
      ? ['4mp', '6mp']
      : mode === 'main'
        ? [...sources.keys(), 'icon', 'gradient', 'texture', 'noise', 'pixel-art', 'alpha', 'apng']
        : mode.split(',')
const palettes =
  mode === 'threshold' ? [2, 32, 64] : mode === 'matrix' ? [2, 4, 8, 16, 32, 64, 128, 256] : [256]
const strengths = mode === 'matrix' ? [0, 0.25, 0.5, 1] : [1]
const rounds = Number(process.env.ROUNDS ?? (mode === 'matrix' || mode === 'large' ? 1 : 3))
let pair = Number(run)
assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && Number.isSafeInteger(pair) && pair >= 0)
for (const name of names) {
  const input = await sample(name)
  for (const colors of palettes)
    for (const dither of strengths) {
      let reference: Buffer | undefined
      for (let round = -1; round < rounds; round++) {
        const order = [0, 1, 2]
        if (pair % 2) order.reverse()
        order.push(...order.splice(0, pair % 3))
        pair++
        for (const index of order) {
          const codec = codecs[index]
          assert.ok(codec)
          const before = process.cpuUsage(),
            start = performance.now()
          const bytes = await encode(codec, input, colors, dither)
          const ms = performance.now() - start,
            cpu = process.cpuUsage(before)
          reference ??= bytes
          assert.ok(bytes.equals(reference), `mismatch: ${name} ${colors} ${dither} ${index}`)
          console.log(
            JSON.stringify({
              run,
              name,
              colors,
              dither,
              round,
              index,
              ms,
              cpuMs: (cpu.user + cpu.system) / 1000,
              peakKiB: process.resourceUsage().maxRSS,
              pixels: input.width * input.height * input.frames,
              bytes: bytes.length,
              sha256: createHash('sha256').update(bytes).digest('hex'),
            }),
          )
        }
      }
    }
}
