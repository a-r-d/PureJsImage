import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parentPort } from 'node:worker_threads'
import { resolveLibraryRegistration } from '../src/accelerator.ts'
import { createWasmAvifAcceleratorWithLoader } from '../src/accelerators/wasm/avif.ts'
import { CodecRegistry } from '../src/codec.ts'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { parseCodedImageFrame } from '../src/codecs/avif-decode.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif-metadata.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { pixelBytesPerPixel } from '../src/pixel.ts'
import { MemorySource } from '../src/source.ts'
import {
  compareDecoded,
  copies,
  damagedCopies,
  directoryCopies,
  release,
  result,
  startCase,
} from './error-handling-cases.ts'

const variant = process.argv[2]
assert(variant === 'scalar' || variant === 'simd')
const lane = `avif-${variant}`
const compiled = await WebAssembly.compile(
  await readFile(
    new URL(
      `../src/accelerator-entries/avif-decoder${variant === 'simd' ? '-simd' : ''}.wasm`,
      import.meta.url,
    ),
  ),
)

let tileBands = 0
let injectFailure = false
let injected = false
let trappedExport: string | undefined
const accelerator = createWasmAvifAcceleratorWithLoader(
  async (selected) => {
    assert.equal(selected, variant)
    const { exports } = await WebAssembly.instantiate(compiled)
    assert(typeof exports.avif_tile_band === 'function')
    const observed = { ...exports }
    for (const [name, fn] of Object.entries(exports)) {
      if (typeof fn !== 'function') continue
      observed[name] = (...args: unknown[]) => {
        if (name === 'avif_tile_band' && injectFailure && !injected) {
          injected = true
          throw new WebAssembly.RuntimeError('simulated tile execution failure')
        }
        try {
          const value: unknown = fn(...args)
          if (name === 'avif_tile_band' && value === 0) tileBands++
          return value
        } catch (error) {
          trappedExport = name
          throw error
        }
      }
    }
    return { exports: observed }
  },
  { variant, minimumPixels: 1 },
)
const accelerated = new CodecRegistry(
  resolveLibraryRegistration({
    codecs: [avifCodec],
    accelerators: [accelerator],
  }).codecs,
)
const referenceRegistry = new CodecRegistry([avifCodec])

const limits = { ...defaultImageLimits, maxWidth: 512, maxHeight: 512, maxPixels: 512 * 512 }
async function pixels(registry: CodecRegistry, input: Uint8Array): Promise<string> {
  const source = new MemorySource(input)
  const codec = await registry.detect(source)
  const decoder = await codec.createDecoder?.(source, limits)
  assert(decoder)
  const hash = createHash('sha256')
  let y = 0
  for await (const block of decoder.decode()) {
    assert.equal(block.y, y)
    assert.equal(block.x, 0)
    assert.equal(block.width, decoder.width)
    assert.equal(block.format, decoder.pixelFormat)
    const channels = pixelBytesPerPixel(block.format)
    assert(channels && block.height > 0 && block.stride >= block.width * channels)
    for (let row = 0; row < block.height; row++) {
      const at = row * block.stride
      const data = block.data.subarray(at, at + block.width * channels)
      assert.equal(data.length, block.width * channels)
      hash.update(data)
    }
    y += block.height
    block.release?.()
  }
  assert.equal(y, decoder.height)
  return [decoder.width, y, decoder.pixelFormat, hash.digest('hex')].join('/')
}

let totalReconstructed = 0
let totalCopies = 0
let totalTileMatches = 0
for (const id of [
  'bounded-row-lossless-64x192',
  'libaom-lossy-multitile-yuv420-256x256',
  'bounded-row-alpha-lossless-64x192',
  'libavif-imir-clap-irot-grid-alpha-160x160',
  'coded-lossless-10bpc-yuv420-32x24',
]) {
  startCase(`${id} original`)
  const bytes = await readFile(
    new URL(`../benchmark/corpus/files/avif/${id}.avif`, import.meta.url),
  )
  const expected = await pixels(referenceRegistry, bytes)
  tileBands = 0
  await compareDecoded(bytes, lane, await pixels(accelerated, bytes), expected)
  const originalBands = tileBands
  assert(originalBands > 0, `${id} requires WASM reconstruction`)

  startCase(`${id} simulated trap`)
  injectFailure = true
  injected = false
  await compareDecoded(bytes, lane, await pixels(accelerated, bytes), expected)
  assert(injected)
  injectFailure = false

  // These pinned samples end with a top-level mdat box.
  let pos = 0
  while (bytes.toString('ascii', pos + 4, pos + 8) !== 'mdat') {
    const size = bytes.readUInt32BE(pos)
    assert(size >= 8 && pos + size <= bytes.length)
    pos += size
  }
  assert.equal(pos + bytes.readUInt32BE(pos), bytes.length)
  const inspection = await inspectAvifBitstreams(new MemorySource(bytes))
  const tileRanges = inspection.codedImages.flatMap((coded) =>
    parseCodedImageFrame(coded, limits).tiles.map(({ data }) => {
      assert.equal(data.buffer, bytes.buffer, 'Expected a tile view of the original file')
      const start = data.byteOffset - bytes.byteOffset
      return { start, end: start + data.length }
    }),
  )
  async function matchesWithWasm(input: Uint8Array) {
    tileBands = 0
    const actual = await result(() => pixels(accelerated, input))
    const reference = await result(() => pixels(referenceRegistry, input))
    assert.equal(trappedExport, undefined, 'Unexpected exception from a WASM export')
    await compareDecoded(input, lane, actual, reference)
    return actual !== undefined && tileBands >= originalBands
  }
  let reconstructed = 0
  for (const input of directoryCopies(id, bytes, pos + 8)) {
    if (await matchesWithWasm(input)) reconstructed++
  }
  let wholeFileMatches = 0
  let insideTile = 0
  let tileMatches = 0
  const wholeFileCopies = 2 * copies
  for (const { at, input } of damagedCopies(id, bytes, wholeFileCopies)) {
    const inTile = tileRanges.some(({ start, end }) => at >= start && at < end)
    if (inTile) insideTile++
    if (await matchesWithWasm(input)) {
      wholeFileMatches++
      if (inTile) tileMatches++
    }
  }

  for (const length of [7, pos + 7, bytes.length - 1]) {
    startCase(`${id} truncated to ${length} bytes`)
    const input = bytes.subarray(0, length)
    assert.equal(await result(() => pixels(accelerated, input)), undefined)
    assert.equal(await result(() => pixels(referenceRegistry, input)), undefined)
  }
  assert.equal(trappedExport, undefined, 'Unexpected exception from a WASM export')
  totalReconstructed += reconstructed
  totalCopies += copies
  totalTileMatches += tileMatches
  parentPort?.postMessage({
    summary: `${variant} ${id} accelerated pixel matches: directory ${reconstructed}/${copies}, whole file ${wholeFileMatches}/${wholeFileCopies}, including tile data ${tileMatches}/${insideTile}`,
  })
  if (release) assert(reconstructed >= copies / 10, `Too few accelerated copies of ${id}`)
}
assert(totalReconstructed >= totalCopies / 20, 'Too few damaged copies used WASM reconstruction')
if (release && copies >= 512) {
  assert(totalTileMatches > 0, 'Expected a tile-data edit to decode fully with WASM')
}
