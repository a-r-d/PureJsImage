import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { wdfMap } from '../benchmark/scientific/wdf-map.ts'
import {
  prepareSpectralWindows,
  type ScientificDataset,
  ScientificReaderRegistry,
  type SpectralWindow,
  validateNumericTile,
} from '../src/scientific/index.ts'
import { enviReader } from '../src/scientific/readers/envi.ts'
import { wdfReader } from '../src/scientific/readers/wdf.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const layouts = ['x', 'y', 'bip', 'bil', 'bsq'] as const
type Layout = (typeof layouts)[number]

// Generate logical pixels before serializing any instrument layout. All
// coordinates are exactly representable as both WDF float32 and ENVI text.
function scene(seed: number) {
  // Mix neighboring seeds before drawing the first (width) variate.
  let state = Math.imul(seed, 0x9e3779b1)
  function random(max: number) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 4294967296) * max)
  }
  const width = 3 + random(7),
    height = 3 + random(6),
    bands = 6 + random(12)
  const x = random(width - 1),
    y = random(height - 1)
  const roi = {
    x,
    y,
    width: seed % 3 === 0 ? width - x : 1 + random(width - x),
    height: seed % 3 === 1 ? height - y : 1 + random(height - y),
  }
  let center = 400
  const centers = Array.from({ length: bands }, () => {
    center += (1 + random(20)) / 4
    return center
  })
  if (seed % 2) centers.reverse()
  const values = Float32Array.from(
    { length: width * height * bands },
    () => (random(600) - 250) / 7,
  )
  const first = (y * width + x) * bands
  values.fill(12, first, first + bands) // zero corrected denominator
  const last = ((y + roi.height - 1) * width + x + roi.width - 1) * bands
  if (last !== first)
    values[last + random(bands)] = seed % 2 ? Number.NaN : Number.POSITIVE_INFINITY
  function interval(name: string, reduction: SpectralWindow['reduction'], i: number, j: number) {
    const a = centers[i],
      b = centers[j]
    assert(a !== undefined && b !== undefined)
    return {
      name,
      reduction,
      from: Math.min(a, b) - random(2) / 16,
      to: Math.max(a, b) + random(2) / 16,
    }
  }
  const pivot = 1 + random(bands - 2)
  const windows = [
    interval('a', 'sum', random(pivot), pivot),
    interval('bgA', 'mean', pivot, random(bands)),
    interval('b', 'sum', random(bands), bands - 1),
    interval('bgB', 'mean', random(bands), random(bands)),
  ]
  if (seed % 3)
    windows.push(
      interval('area', 'integral', seed % 3 === 1 ? 0 : pivot, seed % 3 === 1 ? bands - 1 : pivot),
    )
  return {
    width,
    height,
    bands,
    roi,
    centers,
    values,
    windows,
    offset: random(11),
    little: seed % 4 < 2,
    retain: seed % 5 < 2,
    limits: {
      maxWorkingBytes: 1024 + random(700),
      maxReadBytes: seed % 4 === 0 ? 4 : 9 + random(180),
    },
  }
}
type Scene = ReturnType<typeof scene>

async function open(layout: Layout, data: Scene) {
  const { width, height, bands, centers, values, offset } = data
  const wdf = layout === 'x' || layout === 'y' ? wdfMap(width, height, bands, layout) : undefined
  const bytes = wdf?.bytes ?? new Uint8Array(offset + values.byteLength)
  const view = new DataView(bytes.buffer)
  if (wdf)
    for (const [i, center] of centers.entries())
      view.setFloat32(wdf.shiftOffset + i * 4, center, true)
  const start = wdf?.dataOffset ?? offset
  for (const [i, value] of values.entries()) {
    const p = Math.floor(i / bands),
      k = i % bands
    const x = p % width,
      y = Math.floor(p / width)
    const index =
      layout === 'y'
        ? (x * height + y) * bands + k
        : layout === 'bsq'
          ? k * height * width + p
          : layout === 'bil'
            ? (y * bands + k) * width + x
            : i
    view.setFloat32(start + index * 4, value, Boolean(wdf) || data.little)
  }
  const reads: number[] = []
  const source: ImageSource = {
    size: bytes.length,
    async read(at, length) {
      reads.push(length)
      return bytes.subarray(at, at + length)
    },
  }
  if (wdf) {
    const doc = await new ScientificReaderRegistry([wdfReader]).open({
      primary: { id: 'map', source },
    })
    return { doc, id: 'image', spectralAxis: 'shift', unit: 'cm⁻¹', reads }
  }
  const header = new TextEncoder().encode(`ENVI
samples = ${width}
lines = ${height}
bands = ${bands}
header offset = ${offset}
data type = 4
file type = ENVI Standard
byte order = ${data.little ? 0 : 1}
interleave = ${layout}
wavelength units = nm
wavelength = {${centers.join(',')}}
`)
  const doc = await new ScientificReaderRegistry([enviReader]).open({
    readerId: enviReader.descriptor.id,
    primary: { id: 'header', name: 'map.hdr', source: new MemorySource(header) },
    companions: {
      async resolve(ref) {
        return ref.kind === 'role' && ref.role === 'data'
          ? { id: 'data', name: 'map', source }
          : undefined
      },
    },
  })
  return { doc, id: 'raster', spectralAxis: 'channel', unit: 'nm', reads }
}

// Use a scalar reference, independent of the reader, reducer and window planner.
function reference(data: Scene) {
  const { roi, centers, windows, bands, values } = data
  const keys = centers.map((center, index) => ({ center, index }))
  const groups = windows.map(({ from, to, reduction }) => {
    const members = keys.filter((k) => k.center >= from && k.center <= to)
    if (reduction === 'integral') members.sort((a, b) => a.center - b.center)
    return members
  })
  const union = [...new Set(groups.flat().map((k) => k.index))].sort((a, b) => a - b)
  const products: number[] = [],
    samples: number[] = []
  for (let y = roi.y; y < roi.y + roi.height; y++)
    for (let x = roi.x; x < roi.x + roi.width; x++) {
      const base = (y * data.width + x) * bands
      const read = (index: number) => values[base + index] ?? Number.NaN
      samples.push(...union.map(read))
      const raw = groups.map((group, i) => {
        const points = group.map((k) => ({ ...k, value: read(k.index) }))
        if (points.some((p) => !Number.isFinite(p.value))) return Number.NaN
        const kind = windows[i]?.reduction
        if (kind === 'integral' && points.length > 1) {
          let area = 0
          for (const [j, p] of points.entries()) {
            const prev = points[j - 1]
            if (prev) area += ((p.value + prev.value) / 2) * (p.center - prev.center)
          }
          return area
        }
        const total = points.reduce((a, p) => a + p.value, 0)
        return kind === 'mean' ? total / points.length : total
      })
      const [a, bgA, b, bgB] = raw
      assert(a !== undefined && bgA !== undefined && b !== undefined && bgB !== undefined)
      const left = a - (groups[0]?.length ?? 0) * bgA
      const right = b - (groups[2]?.length ?? 0) * bgB
      products.push(...raw, left, right, right === 0 ? Number.NaN : left / right)
    }
  return { union, products, samples }
}

async function verify(
  dataset: ScientificDataset,
  file: Awaited<ReturnType<typeof open>>,
  data: Scene,
  expected: ReturnType<typeof reference>,
  layout: Layout,
  fallback: boolean,
) {
  const { reads, unit, spectralAxis } = file
  const { roi, windows, limits } = data
  reads.length = 0
  const prepared = prepareSpectralWindows(dataset, {
    unit,
    spectralAxis,
    windows,
    limits,
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], ...roi },
    corrections: [
      { name: 'left', peak: 'a', background: 'bgA' },
      { name: 'right', peak: 'b', background: 'bgB' },
    ],
    ratios: [{ name: 'ratio', numerator: 'left', denominator: 'right' }],
    retainSamples: data.retain,
  })
  const { plan } = prepared
  const label = `${layout} ${plan.access}${fallback ? ' fallback' : ''}`
  assert.equal(reads.length, 0)
  assert.deepEqual(plan.selectedIndices, expected.union)
  assert.deepEqual(
    plan.centers,
    expected.union.map((i) => data.centers[i]),
  )
  assert(plan.maximumWorkingBytes <= limits.maxWorkingBytes)
  assert(plan.maximumReadBytes <= limits.maxReadBytes)
  if (fallback || layout === 'bil' || layout === 'bsq') assert.equal(plan.access, 'selected-planes')
  else assert(plan.access === 'interleaved-spectra' || plan.access === 'selected-intervals')
  const seen = new Uint8Array(roi.width * roi.height)
  for await (const tile of prepared.read()) {
    try {
      validateNumericTile(tile)
      assert(tile.x >= roi.x && tile.x + tile.width <= roi.x + roi.width, label)
      assert(tile.y >= roi.y && tile.y + tile.height <= roi.y + roi.height, label)
      assert.equal(tile.componentCount, windows.length + 3)
      assert.equal(Boolean(tile.samples), data.retain)
      for (let y = 0; y < tile.height; y++)
        for (let x = 0; x < tile.width; x++) {
          const target = (tile.y - roi.y + y) * roi.width + tile.x - roi.x + x
          const source = y * tile.rowStrideElements + x
          assert.equal(seen[target], 0, label)
          seen[target] = 1
          for (let k = 0; k < tile.componentCount; k++) {
            const v = expected.products[target * tile.componentCount + k]
            const i = k * tile.planeStrideElements + source
            assert.equal(tile.valid[i], Number(Number.isFinite(v)), label)
            assert.equal(tile.data[i], v, label)
          }
          if (tile.samples)
            for (let i = 0; i < expected.union.length; i++) {
              assert.equal(
                tile.samples[source * expected.union.length + i],
                expected.samples[target * expected.union.length + i],
                label,
              )
            }
        }
    } finally {
      tile.release()
    }
  }
  assert(
    seen.every((v) => v === 1),
    label,
  )
  assert(reads.length > 0, label)
  if (!fallback) {
    assert(Math.max(...reads) <= plan.maximumReadBytes, label)
    const requested = reads.reduce((a, b) => a + b, 0)
    const minimum = seen.length * expected.union.length * 4
    if (plan.access === 'interleaved-spectra') {
      assert(requested >= minimum && requested <= seen.length * data.bands * 4, label)
    } else assert.equal(requested, minimum, label)
  }
}

describe('seeded spectral layout comparisons', () => {
  const length = process.env.PUREJSIMAGE_SPECTRAL_EXHAUSTIVE === '1' ? 1024 : 24
  it.each(Array.from({ length }, (_, i) => 0x57df00 + i))('replays seed %i', async (seed) => {
    const data = scene(seed)
    const expected = reference(data)
    for (const layout of layouts) {
      const file = await open(layout, data)
      try {
        const dataset = await file.doc.openDataset(file.id)
        await verify(dataset, file, data, expected, layout, false)
        if (layout === 'x' || layout === 'y' || layout === 'bip') {
          await verify(
            { descriptor: dataset.descriptor, readPlane: dataset.readPlane.bind(dataset) },
            file,
            data,
            expected,
            layout,
            true,
          )
        }
      } finally {
        await file.doc.close?.()
      }
    }
  })
})
