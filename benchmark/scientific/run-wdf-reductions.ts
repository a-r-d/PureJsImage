// Run all correctness and byte gates, or one observation per process for timing.
// node --expose-gc benchmark/scientific/run-wdf-reductions.ts [reader|generic] [x|y] [1|8|32|64]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { arch, platform } from 'node:os'
import type { ScientificDataset } from '../../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../../src/scientific/reader.ts'
import { wdfReader } from '../../src/scientific/readers/wdf.ts'
import { reduceSpectralRange } from '../../src/scientific/spectral.ts'
import { type ImageSource, MemorySource } from '../../src/source.ts'
import { CountingImageSource } from '../scientific-readers/sources.ts'
import { wdfMap } from './wdf-map.ts'

const width = 128
const height = 64
const bands = 1024
const counts = [1, 8, 32, 64]
const [mode = 'reader', direction, selected] = process.argv.slice(2)
if (mode !== 'reader' && mode !== 'generic') throw new Error('Expected reader or generic')
if (direction !== undefined && direction !== 'x' && direction !== 'y')
  throw new Error('Expected x or y')
if (selected !== undefined && !counts.includes(Number(selected)))
  throw new Error('Expected 1, 8, 32 or 64 channels')

function metrics(source: CountingImageSource) {
  const {
    readCalls,
    requestedBytes,
    returnedBytes,
    uniqueSourceBytesTouched,
    largestIndividualReadBytes,
  } = source.snapshot
  assert.equal(returnedBytes, requestedBytes)
  return { readCalls, requestedBytes, uniqueSourceBytesTouched, largestIndividualReadBytes }
}

// Independent scan. Read the entire DATA payload once in 1 MiB blocks, advancing
// the slow coordinate only after a complete native row or column.
async function reference(source: ImageSource, start: number, fast: 'x' | 'y', n: number) {
  const sums = new Float64Array(width * height)
  let x = 0
  let y = 0
  for (let offset = start; offset < source.size; offset += 1024 * 1024) {
    const bytes = await source.read(offset, 1024 * 1024)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
    for (let i = 0; i < bytes.length; i += bands * 4) {
      let sum = 0
      for (let k = 100; k < 100 + n; k++) sum += view.getFloat32(i + k * 4, true)
      sums[y * width + x] = sum
      if (fast === 'x') {
        if (++x === width) {
          x = 0
          y++
        }
      } else if (++y === height) {
        y = 0
        x++
      }
    }
  }
  return sums
}

async function reduce(dataset: ScientificDataset, n: number) {
  const result = reduceSpectralRange(dataset, {
    spectralAxis: 'shift',
    from: 600,
    to: 599 + n,
    reduction: 'sum',
  })
  const pixels = new Float64Array(width * height)
  let row = 0
  for await (const block of result.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    try {
      if (
        block.x !== 0 ||
        block.y !== row ||
        block.width !== width ||
        block.format.sampleType !== 'float64'
      )
        throw new Error('Unexpected output strip')
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let y = 0; y < block.height; y++, row++)
        for (let x = 0; x < width; x++)
          pixels[row * width + x] = view.getFloat64(y * block.stride + x * 8)
    } finally {
      block.release?.()
    }
  }
  assert.equal(row, height)
  return pixels
}

async function measure(fast: 'x' | 'y', n: number) {
  const { bytes, dataOffset } = wdfMap(width, height, bands, fast)
  const raw = new MemorySource(bytes)
  let active = new CountingImageSource(raw)
  const source: ImageSource = { size: raw.size, read: (...args) => active.read(...args) }
  const registry = new ScientificReaderRegistry([wdfReader])
  global.gc?.({ type: 'major', execution: 'sync', flavor: 'last-resort' })
  const initial = process.memoryUsage()
  const start = performance.now()
  const doc = await registry.open({ primary: { id: 'map', source } })
  try {
    const map = await doc.openDataset('image')
    const openMs = performance.now() - start
    const open = metrics(active)
    // A normal dataset exposing only the portable plane contract exercises the fallback.
    const dataset =
      mode === 'generic' ? { descriptor: map.descriptor, readPlane: map.readPlane.bind(map) } : map
    active = new CountingImageSource(raw)
    const compute = performance.now()
    const pixels = await reduce(dataset, n)
    const computeMs = performance.now() - compute
    const memory = process.memoryUsage()
    const peakRssKiB = process.resourceUsage().maxRSS
    const logical = metrics(active)
    if (mode === 'reader') {
      assert.ok(logical.requestedBytes <= 40 * 1024 * 1024)
      assert.equal(logical.requestedBytes, logical.uniqueSourceBytesTouched)
      assert.ok(logical.largestIndividualReadBytes <= 1024 * 1024)
    }
    const native = new CountingImageSource(raw)
    const scan = performance.now()
    const expected = await reference(native, dataOffset, fast, n)
    const scanMs = performance.now() - scan
    assert.equal(native.snapshot.requestedBytes, 32 * 1024 * 1024)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x
        assert.equal(pixels[i], n * (x + 256 * y + 100) + (n * (n - 1)) / 2)
        assert.equal(pixels[i], expected[i])
      }
    }
    console.log(
      JSON.stringify({
        node: process.version,
        platform: platform(),
        arch: arch(),
        mode,
        fast,
        n,
        inputSha256: createHash('sha256').update(bytes).digest('hex'),
        outputSha256: createHash('sha256').update(pixels).digest('hex'),
        openMs,
        open,
        computeMs,
        logical,
        scanMs,
        native: metrics(native),
        selectedSamplesPerSecond: (width * height * n * 1000) / computeMs,
        initial,
        memory,
        peakRssKiB,
      }),
    )
  } finally {
    await doc.close?.()
  }
}

for (const fast of ['x', 'y'] as const) {
  if (direction !== undefined && direction !== fast) continue
  for (const n of counts)
    if (selected === undefined || n === Number(selected)) await measure(fast, n)
}
