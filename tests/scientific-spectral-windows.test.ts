import { describe, expect, it } from 'vitest'
import { wdfMap } from '../benchmark/scientific/wdf-map.ts'
import { createEvidenceSession } from '../src/evidence.ts'
import {
  integrateSpectralRange,
  type NumericTileSource,
  type PreparedSpectralWindows,
  prepareSpectralWindows,
  reduceSpectralRange,
  type ScientificDataset,
  ScientificReaderRegistry,
  type SpectralWindowRequest,
  validateNumericTile,
} from '../src/scientific/index.ts'
import { wdfReader } from '../src/scientific/readers/wdf.ts'
import type { ImageSource } from '../src/source.ts'

const xy = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
const windows = [
  { name: 'peakA', from: 27, to: 30, reduction: 'sum' },
  { name: 'baseA', from: 21, to: 26.5, reduction: 'mean' },
  { name: 'peakB', from: 9, to: 20, reduction: 'sum' },
  { name: 'baseB', from: 1, to: 8, reduction: 'mean' },
] as const
const request = {
  spectralAxis: 'shift',
  unit: 'cm⁻¹',
  selection: xy,
  windows,
  corrections: [
    { name: 'netA', peak: 'peakA', background: 'baseA' },
    { name: 'netB', peak: 'peakB', background: 'baseB' },
  ],
  ratios: [{ name: 'ratio', numerator: 'netA', denominator: 'netB' }],
} as const satisfies SpectralWindowRequest

const centers = [31.5, 30, 27, 26.5, 21, 20, 11, 9, 8, 1]
const base = [16, 12, 18, 4, 6, 3, 9, 6, 5, 3]

function makeMap(fast: 'x' | 'y', width = 5, height = 3) {
  const { bytes, shiftOffset, dataOffset } = wdfMap(width, height, centers.length, fast)
  const view = new DataView(bytes.buffer)
  for (const [k, center] of centers.entries()) view.setFloat32(shiftOffset + 4 * k, center, true)
  const set = (x: number, y: number, k: number, value: number) => {
    const p = fast === 'x' ? y * width + x : x * height + y
    view.setFloat32(dataOffset + 4 * (p * centers.length + k), value, true)
  }
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (const [k, value] of base.entries()) set(x, y, k, value + x * 2 + y * 10)
  const reads: { offset: number; length: number }[] = []
  const source: ImageSource = {
    size: bytes.length,
    async read(offset, length) {
      reads.push({ offset, length })
      return bytes.subarray(offset, offset + length)
    },
  }
  return { source, set, reads, dataOffset }
}

async function open(source: ImageSource) {
  return (
    await new ScientificReaderRegistry([wdfReader]).open({ primary: { id: 'test', source } })
  ).openDataset('image')
}

function fallback(map: ScientificDataset) {
  return { descriptor: map.descriptor, readPlane: map.readPlane.bind(map) }
}

async function collect(prepared: PreparedSpectralWindows) {
  const { selection, outputs } = prepared.plan
  const result = new Array<number[]>(selection.width * selection.height)
  for await (const tile of prepared.read()) {
    try {
      validateNumericTile(tile)
      expect(tile.componentCount).toBe(outputs.length)
      for (let y = 0; y < tile.height; y++)
        for (let x = 0; x < tile.width; x++) {
          const target = (tile.y - selection.y + y) * selection.width + tile.x - selection.x + x
          expect(result[target]).toBeUndefined()
          result[target] = outputs.map((_, i) => {
            const index = i * tile.planeStrideElements + y * tile.width + x
            const value = tile.data[index] ?? Number.NaN
            expect(tile.valid[index]).toBe(Number(Number.isFinite(value)))
            return value
          })
        }
    } finally {
      tile.release()
    }
  }
  expect(Object.keys(result)).toHaveLength(result.length)
  return result
}

describe('named spectral windows', () => {
  it.each(['x', 'y'] as const)(
    'plans once, then reuses overlapping samples on a descending %s-fast map',
    async (fast) => {
      const { reads, source } = makeMap(fast)
      const map = await open(source)
      reads.length = 0
      const spec = {
        ...request,
        selection: { ...xy, x: 1, y: 1, width: 4, height: 2 },
        windows: [
          ...windows,
          { name: 'area', from: 26.5, to: 31.5, reduction: 'integral' },
          { name: 'one', from: 20, to: 20, reduction: 'integral' },
        ],
      } as const
      const measurement = prepareSpectralWindows(map, spec)
      const plan = measurement.plan
      expect(reads).toEqual([])
      expect(plan).toMatchObject({
        spectralAxis: 'shift',
        unit: 'cm⁻¹',
        access: 'interleaved-spectra',
        maxInFlight: 1,
        centers,
        calibration: { kind: 'embedded', locator: 'XLST', resourceId: 'test' },
        selectedIndices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
        inclusion: 'inclusive-centers',
        outputs: [
          { name: 'peakA', indices: [1, 2], unit: 'counts' },
          { indices: [3, 4] },
          { indices: [5, 6, 7] },
          { indices: [8, 9] },
          { name: 'area', indices: [3, 2, 1, 0], unit: 'counts·cm⁻¹' },
          { name: 'one', indices: [5], unit: 'counts' },
          { name: 'netA', peakChannels: 2 },
          { name: 'netB', peakChannels: 3 },
          { name: 'ratio', unit: '1' },
        ],
      })
      expect(JSON.parse(JSON.stringify(plan))).toEqual(plan)
      expect(Object.isFrozen(plan.outputs[0])).toBe(true)
      expect(Object.isFrozen(plan.centers)).toBe(true)
      const expected = Array.from({ length: 8 }, (_, p) => {
        const v = (1 + (p % 4)) * 2 + (1 + Math.floor(p / 4)) * 10
        return [30 + 2 * v, 5 + v, 18 + 3 * v, 4 + v, 71.5 + 5 * v, 3 + v, 20, 6, 10 / 3]
      })
      expect(await collect(measurement)).toEqual(expected)
      expect(reads).toHaveLength(fast === 'x' ? 2 : 4)
      expect(reads.reduce((s, r) => s + r.length, 0)).toBe(8 * 10 * 4)
      const other = prepareSpectralWindows(fallback(map), spec)
      expect(other.plan.access).toBe('selected-planes')
      expect(await collect(other)).toEqual(expected)
      const legacy = integrateSpectralRange(map, { spectralAxis: 'shift', from: 26.5, to: 31.5 })
      const values: number[] = []
      for await (const tile of legacy.readPlane(spec.selection)) {
        try {
          const view = new DataView(tile.data.buffer, tile.data.byteOffset, tile.data.byteLength)
          for (let y = 0; y < tile.height; y++)
            for (let x = 0; x < tile.width; x++)
              values.push(view.getFloat64(y * tile.stride + x * 8))
        } finally {
          tile.release?.()
        }
      }
      expect(values).toEqual(expected.map((row) => row[4]))
    },
  )

  it('propagates invalid samples locally and excludes zero divisors without clipping negative results', async () => {
    const { source, set } = makeMap('y', 5, 2)
    set(2, 0, 2, NaN)
    set(3, 0, 8, Infinity)
    set(4, 0, 5, -1)
    // Subtract exactly six counts from the second peak at x=1.
    set(1, 0, 5, -1)
    const map = await open(source)
    for (const dataset of [map, fallback(map)]) {
      const result = await collect(prepareSpectralWindows(dataset, request))
      expect(result.slice(0, 5)).toEqual([
        [30, 5, 18, 4, 20, 6, 10 / 3],
        [34, 7, 18, 6, 20, 0, NaN],
        [NaN, 9, 30, 8, NaN, 6, NaN],
        [42, 11, 36, NaN, 20, NaN, NaN],
        [46, 13, 30, 12, 20, -6, -10 / 3],
      ])
    }
  })

  it('keeps the sign of a single-center integral on every access path', async () => {
    const { source, set } = makeMap('x')
    set(0, 0, 1, -0)
    const map = await open(source)
    const options = { spectralAxis: 'shift', from: 30, to: 30 }
    const selection = { ...xy, width: 1, height: 1 }
    const integral = integrateSpectralRange(map, options)
    for await (const block of integral.readPlane(selection)) {
      try {
        expect(new DataView(block.data.buffer, block.data.byteOffset).getFloat64(0)).toBe(-0)
      } finally {
        block.release?.()
      }
    }
    const point = { name: 'point', from: 30, to: 30, reduction: 'integral' } as const
    const sum = { ...point, name: 'sum', reduction: 'sum' } as const
    const other = { ...point, name: 'other', from: 21, to: 21 }
    for (const dataset of [map, fallback(map)]) {
      for (const retainSamples of [false, true]) {
        for (const windows of [
          [point, sum],
          [point, sum, other],
        ]) {
          const measured = prepareSpectralWindows(dataset, {
            selection,
            spectralAxis: 'shift',
            unit: 'cm⁻¹',
            windows,
            retainSamples,
          })
          expect(await collect(measured)).toEqual(windows.length === 2 ? [[-0, 0]] : [[-0, 0, 6]])
        }
      }
    }
  })

  it('keeps the original plane method when a reader is reused after planning', async () => {
    const first = makeMap('x')
    const second = makeMap('y')
    second.set(0, 0, 1, 1000)
    const dataset = fallback(await open(first.source))
    const product = prepareSpectralWindows(dataset, request)
    const sum = reduceSpectralRange(dataset, {
      spectralAxis: 'shift',
      from: 27,
      to: 30,
      reduction: 'sum',
    })
    const replacement = await open(second.source)
    dataset.readPlane = replacement.readPlane.bind(replacement)
    expect((await collect(product))[0]?.[0]).toBe(30)
    for await (const block of sum.readPlane({ ...xy, width: 1, height: 1 })) {
      try {
        expect(new DataView(block.data.buffer, block.data.byteOffset).getFloat64(0)).toBe(30)
      } finally {
        block.release?.()
      }
    }
  })

  it('captures a direct numeric reader without bypassing its releases', async () => {
    const map = await open(makeMap('x').source)
    let released = 0
    const direct: NumericTileSource = {
      descriptor: map.descriptor,
      directSemantics: {
        sourceSampleType: 'float32',
        nativeSampleType: 'float32',
        componentCount: 1,
        layout: 'interleaved',
        supportedTargetSampleTypes: ['float32'],
      },
      async *readNumericTiles() {
        yield {
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          componentCount: 1,
          layout: 'interleaved',
          rowStrideElements: 1,
          sampleType: 'float32',
          data: Float32Array.of(7),
          release() {
            released++
          },
        }
      },
    }
    const dataset = { ...fallback(map), numericTileSource: direct }
    const product = prepareSpectralWindows(dataset, {
      spectralAxis: 'shift',
      unit: 'cm⁻¹',
      selection: { ...xy, width: 1, height: 1 },
      windows: [windows[0]],
    })
    direct.readNumericTiles = () => {
      throw Error('Used a replacement reader')
    }
    expect(await collect(product)).toEqual([[14]])
    expect(released).toBe(2)
  })

  it('collects only the exact disjoint samples at a point, in native index order', async () => {
    const { source, reads, dataOffset } = makeMap('y')
    const map = await open(source)
    reads.length = 0
    const spec = {
      ...request,
      selection: { ...xy, x: 4, y: 2, width: 1, height: 1 },
      windows: [windows[0], windows[3]],
      corrections: [],
      ratios: [],
      retainSamples: true,
    }
    const result = prepareSpectralWindows(map, spec)
    expect(result.plan.access).toBe('selected-intervals')
    for await (const tile of result.read()) {
      expect(tile.samples).toEqual(new Float32Array([40, 46, 33, 31]))
      expect(tile.data).toEqual(new Float64Array([86, 32]))
      tile.release()
    }
    expect(reads).toEqual([
      { offset: dataOffset + 564, length: 8 },
      { offset: dataOffset + 592, length: 8 },
    ])
  })

  it('splits columns, rows and spectra within limits without losing edge samples', async () => {
    const { source, reads } = makeMap('y', 7, 9)
    const map = await open(source)
    const expected = await collect(prepareSpectralWindows(map, request))
    for (const dataset of [map, fallback(map)]) {
      const spec = {
        ...request,
        limits: { maxReadBytes: 8, maxWorkingBytes: 300 },
        retainSamples: true,
      }
      const prepared = prepareSpectralWindows(dataset, spec)
      expect(prepared.plan.maximumWorkingBytes).toBeLessThanOrEqual(300)
      expect(prepared.plan.maximumReadBytes).toBeLessThanOrEqual(8)
      expect(prepared.plan.tileWidth).toBe(2)
      expect(prepared.plan.tileHeight).toBe(1)
      reads.length = 0
      expect(await collect(prepared)).toEqual(expected)
      if (dataset === map) expect(Math.max(...reads.map((r) => r.length))).toBe(8)
    }
  })

  it('refuses malformed or oversized requests without reading a single sample', async () => {
    const { source, reads } = makeMap('x')
    const map = await open(source)
    reads.length = 0
    const refuse = (overrides: Partial<SpectralWindowRequest>, reason: RegExp) =>
      expect(() => prepareSpectralWindows(map, { ...request, ...overrides })).toThrow(reason)
    refuse({ unit: 'nm' }, /cm⁻¹/)
    refuse({ windows: [] }, /at least one/)
    refuse({ windows: [{ ...windows[1], from: 24, to: 25 }] }, /no channel/)
    refuse({ windows: [{ ...windows[0], to: 5 }] }, /from <= to/)
    refuse({ windows: [{ ...windows[1], to: NaN }] }, /finite/)
    refuse({ windows: [...windows, windows[1]] }, /Duplicate/)
    refuse({ corrections: [{ name: 'peakA', peak: 'peakA', background: 'baseA' }] }, /Duplicate/)
    refuse({ corrections: [{ name: 'net', peak: 'baseA', background: 'peakA' }] }, /sum peak/)
    refuse({ ratios: [{ name: 'bad', numerator: 'absent', denominator: 'netA' }] }, /absent/)
    refuse(
      {
        windows: [...windows, { ...windows[0], name: 'integral', reduction: 'integral' }],
        ratios: [{ name: 'bad', numerator: 'integral', denominator: 'netA' }],
      },
      /compatible units/,
    )
    refuse({ limits: { maxOutputs: 6 } }, /maxOutputs/)
    refuse({ limits: { maxSelectedChannels: 8 } }, /maxSelectedChannels/)
    refuse({ limits: { maxWorkingBytes: 60 } }, /maxWorkingBytes/)
    refuse({ limits: { maxReadBytes: 3 } }, /maxReadBytes/)
    refuse({ selection: { ...xy, fixedIndices: [{ axisId: 'shift', index: 1 }] } }, /repeats axis/)
    const unknownKeys = { ...request, limits: { maxReadBytes: 256, typo: true } }
    expect(() => prepareSpectralWindows(map, unknownKeys)).toThrow(/typo/)
    expect(reads).toEqual([])
  })

  it('holds one lease through early return and releases scratch on errors or abort', async () => {
    const { source, reads } = makeMap('x')
    const controller = new AbortController()
    const evidence = createEvidenceSession({ mode: 'trace' })
    const failure = new Error('failed read')
    let state = 'open'
    const map = await open({
      size: source.size,
      async read(offset, length) {
        if (state === 'fail') throw failure
        if (state !== 'cancel') return source.read(offset, length)
        if (reads.length === 1) controller.abort()
        const unaligned = new Uint8Array(length + 1).subarray(1)
        unaligned.set(await source.read(offset, length))
        return unaligned
      },
    })
    const prepared = prepareSpectralWindows(map, request)
    const options = { evidence: evidence.context }
    reads.length = 0
    await expect(
      prepared.read({ ...options, signal: AbortSignal.abort() }).next(),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(reads).toHaveLength(0)
    state = 'fail'
    await expect(prepared.read(options).next()).rejects.toBe(failure)
    state = 'cancel'
    await expect(
      prepared.read({ ...options, signal: controller.signal }).next(),
    ).rejects.toMatchObject({ name: 'AbortError' })
    state = 'retry'
    const first = prepared.read(options)
    const tile = await first.next()
    if (tile.done) throw new Error('Missing tile')
    await expect(prepared.read(options).next()).rejects.toThrow(/one spectral reader/)
    await first.return(undefined)
    await expect(prepared.read(options).next()).rejects.toThrow(/in flight/)
    tile.value.release()
    tile.value.release()
    const second = prepared.read(options)
    const other = await second.next()
    if (other.done) throw new Error('Missing second tile')
    await expect(second.next()).rejects.toThrow(/Release/)
    other.value.release()
    expect((await collect(prepared))[0]).toEqual([30, 5, 18, 4, 20, 6, 10 / 3])
    expect(evidence.finalize().managedMemory).toMatchObject({
      stillLiveLeases: 0,
      currentLiveBytes: 0,
      categories: {
        'scientific-spectrum-alignment': {
          currentBytes: 0,
          peakBytes: prepared.plan.maximumReadBytes,
        },
      },
    })
  })
})
