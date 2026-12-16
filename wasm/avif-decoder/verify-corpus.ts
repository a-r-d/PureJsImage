// Run from the repository root with Node. Each file, mode and engine gets a
// fresh process so an abort, timeout or unexpected reference fallback fails the gate.
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createWasmAvifAcceleratorWithLoader } from '../../src/accelerators/wasm/avif.ts'
import { avifCodec } from '../../src/codec-entries/avif.ts'
import { defaultImageLimits } from '../../src/limits.ts'
import { MemorySource } from '../../src/source.ts'

// Pinned complete superblock-row counts for eligible committed inputs. The
// remaining fixtures exercise reference dispatch and previous filter coverage.
const bands: Readonly<Record<string, number>> = {
  // For sequences, this check selects the first displayed key frame only.
  'compound-distance.avif': 1,
  'compound-motion.avif': 1,
  'compound-pan.avif': 1,
  'compound-skip.avif': 1,
  'compound-wedge.avif': 1,
  'half-pixel-motion.avif': 1,
  'hidden-alpha.avif': 2,
  'hidden-resilient.avif': 1,
  'hidden.avif': 1,
  'independent.avif': 1,
  'inter-intra-motion.avif': 1,
  'motion-deblock.avif': 2,
  'motion-field.avif': 2,
  'new-motion.avif': 1,
  'overlap-motion-420.avif': 1,
  'overlap-motion.avif': 1,
  'rotation-motion.avif': 1,
  'show-existing.avif': 1,
  'small-motion-420.avif': 1,
  'small-motion.avif': 1,
  'switchable-motion.avif': 1,
  'timing-equal-frame-id.avif': 1,
  'timing-frame-id.avif': 1,
  'timing-operating-points.avif': 1,
  'zero-motion.avif': 2,
  'cfl-edge-8.avif': 1,
  'alpha-full-10bpc-64x48.avif': 2,
  'linku-plum-10bpc-alpha-full.avif': 32,
  'self-guided-10bpc-yuv444-320x192.avif': 2,
  'sofa_grid1x5_420.avif': 15,
  'libavif-color-grid-alpha-items-80x80.avif': 4,
  'libavif-imir-clap-irot-grid-alpha-160x160.avif': 16,
  'libaom-full-header-tile-groups-yuv420-256x256.avif': 4,
  'libaom-lossy-multitile-yuv420-256x256.avif': 4,
  'libavif-bounded-filtered-yuv420-3840x2160.avif': 17,
  'tiled-lossless-10bpc-yuv444-2x2-256x256.avif': 4,
  'alpha-premultiplied-64x48.avif': 2,
  'alpha-straight-64x48.avif': 2,
  'bounded-row-alpha-lossless-64x192.avif': 6,
  'colors-animated-8bpc-alpha-exif-xmp.avif': 4,
  'draw_points_idat.avif': 2,
  'libavif-color-irot-alpha-irot-512x256.avif': 8,
  'libavif-color-irot-alpha-noirot-512x256.avif': 8,
  'ms-bbb-alpha-inverted.avif': 34,
  'xiph-alpha-limited-8bpc-2048x2048.avif': 32,
  'bounded-row-lossless-64x192.avif': 3,
  'clean-aperture-lossless-16x12.avif': 1,
  'coded-lossless-10bpc-yuv420-32x24.avif': 1,
  'filter-free-lossy-10bpc-yuv420-32x24.avif': 1,
  'filtered-lossy-10bpc-yuv420-192x128.avif': 2,
  'diagnostic-baby-ffmpeg-crf30-yuv420.avif': 5,
  'diagnostic-baby-ffmpeg-crf45-yuv444.avif': 5,
  'diagnostic-mc3-sharp-q50-yuv420.avif': 9,
  'fox.profile0.8bpc.yuv420.avif': 7,
  'fox.profile0.8bpc.yuv420.monochrome.avif': 7,
  'fox.profile1.8bpc.yuv444.avif': 7,
  'kodim03_yuv420_8bpc.avif': 4,
  'libavif-colors-text-wcg-sdr-rec2020.avif': 4,
  'libavif-depth-role.avif': 2,
  'libavif-imir-axis0-160x160.avif': 3,
  'libavif-imir-axis1-160x160.avif': 3,
  'libavif-paris-icc-exif-xmp.avif': 5,
  'linku-kimono-crop.avif': 8,
  'lossless-q0-64x48.avif': 1,
  'lossy-q0-64x48.avif': 1,
  'ms-mexico-nonstill-sequence.avif': 9,
  'post-filter-cdef-66x70.avif': 2,
  'post-filter-deblock-96x74.avif': 2,
  'post-filter-disabled-66x70.avif': 2,
  'post-filter-restoration-units-300x130.avif': 3,
  'post-filter-wiener-sgr-66x70.avif': 2,
  'sharp-qmatrix-q30-256x192.avif': 3,
  'sharp-qmatrix-q50-256x192.avif': 3,
  'sharp-qmatrix-q65-256x192.avif': 3,
  'sharp-qmatrix-q80-256x192.avif': 3,
  'sharp-qmatrix-q90-256x192.avif': 3,
  'svt-skipped-intra-tx-size-512x512.avif': 8,
  'tiger-3layer-3res-lsel0.avif': 2,
  'xiph-tiger-3layer-lsel0-1216x832.avif': 7,
}
type Engine = 'ts' | 'scalar' | 'simd'
const child = async (file: string, engine: Engine, tolerant: boolean) => {
  let completed = 0,
    failed = 0,
    streamed = false,
    outputBlocks = 0,
    cdefBands = 0,
    restoredBands = 0,
    rgbaBands = 0,
    merges = 0,
    linearBytes = 0
  const memories = new Set<WebAssembly.Memory>()
  const codec =
    engine === 'ts'
      ? avifCodec
      : createWasmAvifAcceleratorWithLoader(
          async (variant) => {
            const module = new URL(
              `../../src/accelerator-entries/avif-decoder${variant === 'simd' ? '-simd' : ''}.wasm`,
              import.meta.url,
            )
            const instance = (await WebAssembly.instantiate(await readFile(module))).instance
            const exports = { ...instance.exports }
            for (const name of [
              'avif_tile_prepare',
              'avif_tile_prepare_10',
              'avif_tile_prepare_10_sgr',
              'avif_bounded_tile_prepare',
              'avif_tile_band',
              'avif_stream_output',
              'avif_stream_rgba',
              'avif_merge_alpha',
              'avif_merge_alpha_10',
              'avif_deblock_band',
              'avif_cdef_band',
              'avif_restore_band',
            ]) {
              const run = exports[name]
              if (typeof run !== 'function') throw new Error(`Missing ${name}`)
              exports[name] = (...args: number[]) => {
                try {
                  const status: unknown = run(...args)
                  const prepare = name.includes('prepare')
                  if (prepare ? status === 0 : status !== 0) failed++
                  else if (name === 'avif_tile_band') completed++
                  else if (name.startsWith('avif_merge_alpha')) merges++
                  else if (name === 'avif_stream_output') outputBlocks++
                  else if (name === 'avif_cdef_band') cdefBands++
                  else if (name === 'avif_restore_band') restoredBands++
                  else if (name === 'avif_stream_rgba') rgbaBands++
                  else if (prepare && (args[1] === 1 || args[1] === 2)) streamed = true
                  const memory = exports.memory
                  if (memory instanceof WebAssembly.Memory) {
                    memories.add(memory)
                    linearBytes = 0
                    for (const item of memories) linearBytes += item.buffer.byteLength
                  }
                  return status
                } catch (error) {
                  failed++
                  throw error
                }
              }
            }
            return { exports }
          },
          { variant: engine, minimumPixels: 1 },
        ).accelerate(avifCodec)
  const source = new MemorySource(await readFile(file))
  const options = { frame: 0, tolerantDecoding: tolerant }
  const metadata = await codec.metadata?.(source, defaultImageLimits, options)
  const decoder = await codec.createDecoder?.(source, defaultImageLimits, options)
  if (!metadata || !decoder) throw new Error('Missing AVIF decoder or metadata')
  const pixels = createHash('sha256'),
    rows = createHash('sha256')
  for await (const block of decoder.decode()) {
    rows.update(
      JSON.stringify([block.x, block.y, block.width, block.height, block.stride, block.format]),
    )
    pixels.update(block.data)
  }
  const result = JSON.stringify([metadata, rows.digest('hex'), pixels.digest('hex')])
  const expected = engine === 'ts' ? 0 : (bands[basename(file)] ?? 0)
  if (failed || completed !== expected || (streamed && outputBlocks === 0))
    throw new Error(
      `${file} ${engine}: ${completed}/${expected} tile bands, ${failed} failed calls`,
    )
  if (engine !== 'ts') {
    const name = basename(file)
    if (
      [
        'alpha-full-10bpc-64x48.avif',
        'linku-plum-10bpc-alpha-full.avif',
        'ms-bbb-alpha-inverted.avif',
        'xiph-alpha-limited-8bpc-2048x2048.avif',
        'alpha-premultiplied-64x48.avif',
        'alpha-straight-64x48.avif',
      ].includes(name) &&
      (!merges || memories.size !== 2)
    )
      throw new Error('Expected separate native color and alpha readers and a native alpha merge')
    if (
      name === 'filtered-lossy-10bpc-yuv420-192x128.avif' &&
      (!streamed || cdefBands !== 2 || restoredBands !== 9 || rgbaBands !== 0)
    )
      throw new Error('Expected bounded native high-depth deblocking, CDEF and Wiener restoration')
    if (
      name === 'fox.profile0.8bpc.yuv420.avif' &&
      (!streamed || restoredBands === 0 || rgbaBands !== 25)
    )
      throw new Error('Expected bounded native fox restoration and all 25 color blocks')
  }
  console.log(
    JSON.stringify({ hash: createHash('sha256').update(result).digest('hex'), linearBytes }),
  )
}

const [file, engine, mode] = process.argv.slice(2)
if (file !== undefined) {
  if (
    (engine !== 'ts' && engine !== 'scalar' && engine !== 'simd') ||
    (mode !== 'strict' && mode !== 'tolerant')
  )
    throw new Error('Expected file, engine and decoding mode')
  await child(file, engine, mode === 'tolerant')
} else {
  const run = promisify(execFile)
  const files = execFileSync('git', ['ls-files', '-z', '*.avif'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
  if (!files.length) throw new Error('No committed AVIF files')
  const script = fileURLToPath(import.meta.url)
  let peak = 0
  for (const file of files) {
    for (const mode of ['strict', 'tolerant']) {
      const results = await Promise.all(
        ['ts', 'scalar', 'simd'].map(async (engine) =>
          (
            await run(process.execPath, ['--max-old-space-size=512', script, file, engine, mode], {
              timeout: 60_000,
              killSignal: 'SIGKILL',
            })
          ).stdout.trim(),
        ),
      )
      const hashes = results.map((result) => {
        const record: unknown = JSON.parse(result)
        if (
          typeof record !== 'object' ||
          !record ||
          !('hash' in record) ||
          typeof record.hash !== 'string' ||
          !('linearBytes' in record) ||
          typeof record.linearBytes !== 'number'
        )
          throw new Error('Invalid child result')
        peak = Math.max(peak, record.linearBytes)
        return record.hash
      })
      if (!hashes[0] || !hashes.every((r) => r === hashes[0]))
        throw new Error(`${file} ${mode}: differing output`)
      console.log(file, mode, hashes[0])
    }
  }
  console.log(
    `Verified ${files.length} committed inputs in both modes and both WASM variants, peak linear memory ${peak} bytes`,
  )
}
