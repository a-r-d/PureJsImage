/** Compare local source snapshots. See selector-results.md for pinned inputs and commands. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { defaultImageLimits } from '../../src/limits.ts'
import { Uint8ArraySink } from '../../src/sink.ts'

const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const [suite = 'photos', ...directories] = process.argv.slice(2)
if (!directories.length) throw new Error('Pass a suite and source directories')
const versions = await Promise.all(
  directories.map(async (directory) => {
    const { jpegxlCodec }: typeof import('../../src/codecs/jpegxl.ts') = await import(
      pathToFileURL(resolve(directory, 'src/codecs/jpegxl.ts')).href
    )
    return { name: basename(resolve(directory)), codec: jpegxlCodec }
  }),
)

function input(id: string, width: number, height: number) {
  if (['flat', 'gradient', 'noise'].includes(id)) {
    let state = 996
    return Uint8Array.from({ length: width * height * 3 }, (_, i) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      const p = Math.floor(i / 3)
      if (id === 'noise') return state >>> 24
      if (id === 'flat') return 40 * (i % 3)
      return i % 3 === 0
        ? Math.floor(((p % width) * 255) / width)
        : i % 3 === 1
          ? Math.floor((p * 255) / (width * height))
          : 128
    })
  }
  const path =
    id === 'photo'
      ? process.env.JXL_PHOTO
      : 'benchmark/jpegxl/production-program/visual-contrast-20260929/' +
        (id === 'screen' ? 'screenshot-photo.png' : `original-im26-${id}-center.png`)
  if (!path) throw new Error('Set JXL_PHOTO to the pinned test JPEG')
  if (
    id === 'photo' &&
    sha(readFileSync(path)) !== '0de3824939c164c81b2742b83b51a0f621ed1142b57ef8ad3f33a5a2c2634dd0'
  )
    throw new Error('Photo hash mismatch')
  return execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      path,
      '-vf',
      `format=rgb24,crop=${width}:${height}`,
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { maxBuffer: 32 * 1024 * 1024 },
  )
}

async function compare(
  id: string,
  width: number,
  height: number,
  effort: number,
  distance: number,
  warm: number,
  rounds: number,
) {
  const data = input(id, width, height)
  if (data.length !== width * height * 3) throw new Error('Invalid RGB input length')
  const hash = sha(data)
  let reference: Buffer | undefined
  for (let round = -warm; round < rounds; round++) {
    if (suite === 'isolated' && round === 0) {
      if (!globalThis.gc) throw new Error('Run isolated with node --expose-gc')
      await new Promise<void>((done) => setImmediate(done))
      globalThis.gc()
      globalThis.gc()
      console.error(JSON.stringify({ directory: versions[0]?.name, ...process.memoryUsage() }))
    }
    for (let j = 0; j < versions.length; j++) {
      const version = versions[(round + warm + j) % versions.length]
      if (!version?.codec.createEncoder) throw new Error('JPEG XL encoder unavailable')
      const cpu = process.threadCpuUsage()
      const start = performance.now()
      const sink = new Uint8ArraySink()
      const encoder = await version.codec.createEncoder(sink, {
        width,
        height,
        pixelFormat: 'rgb8',
        colorSemantics: {
          family: 'rgb',
          primaries: 'srgb',
          transfer: { kind: 'srgb' },
          matrix: 'identity',
          range: 'full',
          alpha: 'none',
          provenance: 'assumed-default',
          renderingIntent: 'relative',
        },
        options: { mode: 'lossy', distance, effort, container: false },
        limits: defaultImageLimits,
      })
      await encoder.write({ x: 0, y: 0, width, height, stride: width * 3, format: 'rgb8', data })
      await encoder.finish()
      const output = Buffer.from(sink.toUint8Array())
      const wall = performance.now() - start,
        usage = process.threadCpuUsage(cpu)
      reference ??= output
      if (!reference.equals(output))
        throw new Error(
          `Byte mismatch for ${id} at ${width}x${height}, effort ${effort}, distance ${distance}, ${version.name}`,
        )
      if (
        !('managedPeakBytes' in encoder) ||
        !('managedLiveBytes' in encoder) ||
        encoder.managedLiveBytes !== 0
      )
        throw new Error('Invalid memory accounting')
      console.log(
        JSON.stringify({
          id,
          width,
          height,
          effort,
          distance,
          r: round,
          name: version.name,
          wall,
          cpu: (usage.user + usage.system) / 1000,
          peak: encoder.managedPeakBytes,
          size: output.length,
          rss: process.resourceUsage().maxRSS,
          same: true,
          input: hash,
          sha: sha(output),
        }),
      )
    }
  }
}
switch (suite) {
  case 'large':
    for (const [w, h] of [
      [512, 512],
      [1024, 1024],
      [2048, 2048],
      [2725, 2225],
    ] as const)
      await compare('photo', w, h, 7, 3, 1, w <= 1024 ? 4 : 2)
    break
  case 'repeat':
    await compare('photo', 512, 512, 7, 3, 4, 10)
    break
  case 'ablation':
    for (const id of ['1009', '1030', '1221']) await compare(id, 768, 256, 7, 3, 3, 6)
    break
  case 'photos':
    for (const width of [256, 768])
      for (const id of ['1009', '1030', '1221']) await compare(id, width, 256, 7, 3, 3, 6)
    break
  case 'cold':
    await compare('1009', 768, 256, 7, 3, 0, 1)
    break
  case 'isolated':
    if (versions.length !== 1) throw new Error('Pass one version per process')
    await compare('1009', 768, 256, 7, 3, 3, 3)
    break
  case 'edges':
    for (const [id, w, h] of [
      ['flat', 1, 1],
      ['gradient', 63, 65],
      ['noise', 129, 131],
      ['screen', 193, 117],
      ['photo', 259, 137],
      ['1009', 511, 255],
    ] as const) {
      for (const [effort, distance] of [
        [1, 2],
        [3, 3],
        [5, 6],
        [7, 1],
        [7, 2],
        [7, 3],
        [9, 9],
      ] as const)
        await compare(id, w, h, effort, distance, 0, 2)
    }
    break
  default:
    throw new Error('Unknown suite')
}
