// node --expose-gc benchmark/scientific/run-spectral-windows.ts [x|y|bip|bil|bsq] [repeats]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { ScientificDataset } from '../../src/scientific/dataset.ts'
import { toScientificDataset } from '../../src/scientific/dataset-adapters.ts'
import { type EnviInterleave, openEnvi } from '../../src/scientific/formats/envi.ts'
import { ScientificReaderRegistry } from '../../src/scientific/reader.ts'
import { wdfReader } from '../../src/scientific/readers/wdf.ts'
import { reduceSpectralRange } from '../../src/scientific/spectral.ts'
import type { SpectralWindowRequest } from '../../src/scientific/spectral-window-plan.ts'
import { prepareSpectralWindows } from '../../src/scientific/spectral-windows.ts'
import { type ImageSource, MemorySource } from '../../src/source.ts'
import { CountingImageSource } from '../scientific-readers/sources.ts'
import { wdfMap } from './wdf-map.ts'

const width = 128
const height = 64
const bands = 1024
type Layout = 'x' | 'y' | EnviInterleave
const inputs = ['x', 'y', 'bip', 'bil', 'bsq'] as const
const cases = ['band', 'single', 'overlap', 'disjoint', 'point'] as const
type Scenario = (typeof cases)[number]
const [layout, repeatsText = '1', scenario] = process.argv.slice(2)
const repeats = Number(repeatsText)
if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > 100)
  throw new Error('Expected 1–100 repeats')
if (layout && !inputs.some((input) => input === layout)) throw new Error('Unknown layout')
if (scenario && !cases.some((input) => input === scenario)) throw new Error('Unknown scenario')

function envi(interleave: EnviInterleave) {
  const bytes = new Uint8Array(3 + width * height * bands * 4)
  const view = new DataView(bytes.buffer)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let k = 0; k < bands; k++) {
        const p =
          interleave === 'bip'
            ? (y * width + x) * bands + k
            : interleave === 'bil'
              ? (y * bands + k) * width + x
              : (k * height + y) * width + x
        view.setFloat32(3 + p * 4, x + 256 * y + k, true)
      }
  const header = new TextEncoder().encode(`ENVI
samples = ${width}
lines = ${height}
bands = ${bands}
data type = 4
byte order = 0
file type = ENVI Standard
header offset = 3
interleave = ${interleave}
wavelength units = nm
wavelength = {${Array.from({ length: bands }, (_, i) => 500 + i).join(',')}}
`)
  return { header, bytes }
}

function task(input: Layout, mode: Scenario) {
  const wdf = input === 'x' || input === 'y'
  const common = {
    spectralAxis: wdf ? 'shift' : 'channel',
    unit: wdf ? 'cm⁻¹' : 'nm',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      ...(mode === 'point'
        ? { x: 113, y: 47, width: 1, height: 1 }
        : { x: 0, y: 0, width, height }),
    },
  } as const
  if (mode === 'band' || mode === 'single')
    return {
      ...common,
      windows: [{ name: 'a', from: 600, to: mode === 'band' ? 600 : 663, reduction: 'sum' }],
    } as const
  const overlap = mode === 'overlap'
  return {
    ...common,
    windows: [
      { name: 'a', from: 600, to: overlap ? 631 : 615, reduction: 'sum' },
      {
        name: 'backgroundA',
        from: overlap ? 624 : 580,
        to: overlap ? 639 : 587,
        reduction: 'mean',
      },
      { name: 'b', from: overlap ? 632 : 1200, to: overlap ? 663 : 1223, reduction: 'sum' },
      {
        name: 'backgroundB',
        from: overlap ? 640 : 1170,
        to: overlap ? 653 : 1185,
        reduction: 'mean',
      },
    ],
    corrections: [
      { name: 'netA', peak: 'a', background: 'backgroundA' },
      { name: 'netB', peak: 'b', background: 'backgroundB' },
    ],
    ratios: [{ name: 'ratio', numerator: 'netA', denominator: 'netB' }],
  } as const satisfies SpectralWindowRequest
}

type Task = ReturnType<typeof task>

async function separate(
  dataset: ScientificDataset,
  request: Task,
  values: Float64Array,
  valid: Uint8Array,
) {
  const { selection, windows, spectralAxis } = request
  const pixels = selection.width * selection.height
  for (const [plane, w] of windows.entries()) {
    const derived = reduceSpectralRange(dataset, {
      spectralAxis,
      from: w.from,
      to: w.to,
      reduction: w.reduction,
    })
    let target = plane * pixels
    for await (const block of derived.readPlane(selection)) {
      try {
        const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        for (let y = 0; y < block.height; y++)
          for (let x = 0; x < block.width; x++)
            values[target++] = view.getFloat64(y * block.stride + x * 8)
      } finally {
        block.release?.()
      }
    }
    assert.equal(target, (plane + 1) * pixels)
  }
  if (windows.length === 4) {
    const countA = windows[0].to - windows[0].from + 1
    const countB = windows[2].to - windows[2].from + 1
    for (let p = 0; p < pixels; p++) {
      const a = (values[p] ?? 0) - countA * (values[p + pixels] ?? 0)
      const b = (values[p + 2 * pixels] ?? 0) - countB * (values[p + 3 * pixels] ?? 0)
      values[p + 4 * pixels] = a
      values[p + 5 * pixels] = b
      values[p + 6 * pixels] = b === 0 ? Number.NaN : a / b
    }
  }
  for (let i = 0; i < values.length; i++) valid[i] = Number(Number.isFinite(values[i]))
  return undefined
}

async function fused(
  dataset: ScientificDataset,
  request: Task,
  values: Float64Array,
  valid: Uint8Array,
) {
  const prepared = prepareSpectralWindows(dataset, request)
  const { selection } = request
  for await (const tile of prepared.read()) {
    try {
      assert.equal(tile.width, selection.width)
      assert.equal(tile.height, selection.height)
      values.set(tile.data)
      valid.set(tile.valid)
    } finally {
      tile.release()
    }
  }
  const { access, maximumReadBytes, maximumWorkingBytes, selectedIndices } = prepared.plan
  return { access, maximumReadBytes, maximumWorkingBytes, channels: selectedIndices.length }
}

function verify(mode: Scenario, request: Task, values: Float64Array, valid: Uint8Array) {
  const { selection } = request
  const pixels = selection.width * selection.height
  for (let p = 0; p < pixels; p++) {
    const v =
      selection.x + (p % selection.width) + 256 * (selection.y + Math.floor(p / selection.width))
    const expected =
      mode === 'band'
        ? [v + 100]
        : mode === 'single'
          ? [64 * (v + 131.5)]
          : mode === 'overlap'
            ? [32 * (v + 115.5), v + 131.5, 32 * (v + 147.5), v + 146.5, -512, 32, -16]
            : [16 * (v + 107.5), v + 83.5, 24 * (v + 711.5), v + 677.5, 384, 816, 384 / 816]
    for (let i = 0; i < expected.length; i++) {
      assert.equal(values[p + i * pixels], expected[i])
      assert.equal(valid[p + i * pixels], 1)
    }
  }
}

async function run(input: Layout) {
  const fixture = input === 'x' || input === 'y' ? wdfMap(width, height, bands, input) : envi(input)
  const sha256 = createHash('sha256').update(fixture.bytes).digest('hex')
  const raw = new MemorySource(fixture.bytes)
  let counter = new CountingImageSource(raw)
  const source: ImageSource = { size: raw.size, read: (...args) => counter.read(...args) }
  const doc =
    'header' in fixture
      ? undefined
      : await new ScientificReaderRegistry([wdfReader]).open({ primary: { id: 'map', source } })
  try {
    const dataset = doc
      ? await doc.openDataset('image')
      : 'header' in fixture
        ? toScientificDataset(
            await openEnvi({ header: fixture.header, data: source, maxFrames: bands }),
          )
        : undefined
    if (!dataset) throw new Error('Fixture missing')
    for (const mode of cases) {
      if (scenario && scenario !== mode) continue
      const request = task(input, mode)
      const pixels = request.selection.width * request.selection.height
      let expectedHash = ''
      for (let pair = 0; pair < repeats; pair++) {
        for (const strategy of pair % 2 ? [fused, separate] : [separate, fused]) {
          counter = new CountingImageSource(raw)
          const values = new Float64Array(pixels * (request.windows.length === 1 ? 1 : 7))
          const valid = new Uint8Array(values.length)
          const iterations = mode === 'point' ? 50 : 1
          global.gc?.({ type: 'major', execution: 'sync', flavor: 'last-resort' })
          const initial = process.memoryUsage()
          const start = performance.now()
          let plan: Awaited<ReturnType<typeof fused>> | undefined
          for (let i = 0; i < iterations; i++)
            plan = await strategy(dataset, request, values, valid)
          const ms = (performance.now() - start) / iterations
          const memory = process.memoryUsage()
          const peakRssKiB = process.resourceUsage().maxRSS
          const {
            readCalls,
            requestedBytes,
            returnedBytes,
            uniqueSourceBytesTouched,
            largestIndividualReadBytes,
          } = counter.snapshot
          assert.equal(requestedBytes, returnedBytes)
          if (strategy === fused) {
            assert.equal(requestedBytes / iterations, uniqueSourceBytesTouched)
            assert.ok(requestedBytes / iterations <= 32 * 1024 * 1024)
            assert.ok(largestIndividualReadBytes <= 1_048_576)
          }
          verify(mode, request, values, valid)
          const hash = createHash('sha256').update(values).update(valid).digest('hex')
          expectedHash ||= hash
          assert.equal(hash, expectedHash)
          console.log(
            JSON.stringify({
              node: process.version,
              input,
              sha256,
              mode,
              pair,
              strategy: strategy.name,
              iterations,
              ms,
              pixelsPerSecond: (pixels * 1000) / ms,
              readCalls: readCalls / iterations,
              requestedBytes: requestedBytes / iterations,
              uniqueSourceBytesTouched,
              largestIndividualReadBytes,
              hash,
              initial,
              memory,
              peakRssKiB,
              plan,
            }),
          )
        }
      }
    }
  } finally {
    await doc?.close?.()
  }
}

for (const input of inputs) if (!layout || layout === input) await run(input)
