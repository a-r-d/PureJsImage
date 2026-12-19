import { describe, expect, it } from 'vitest'
import { wdfMap } from '../benchmark/scientific/wdf-map.ts'
import { createEvidenceSession, instrumentImageSource } from '../src/evidence.ts'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { wdfReader } from '../src/scientific/readers/wdf.ts'
import { reduceSpectralRange } from '../src/scientific/spectral.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const registry = new ScientificReaderRegistry([wdfReader])
const open = async (source: ImageSource) =>
  (await registry.open({ primary: { id: 'map', source } })).openDataset('image')
const xy = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
const range = { spectralAxis: 'shift', from: 502, to: 565, reduction: 'sum' } as const

interface Crop {
  x: number
  y: number
  width: number
  height: number
}

async function values(dataset: ScientificDataset, crop: Crop, signal?: AbortSignal) {
  const pixels: number[] = []
  let row = crop.y
  for await (const block of dataset.readPlane({ ...xy, ...crop, ...(signal ? { signal } : {}) })) {
    try {
      expect(block).toMatchObject({
        x: crop.x,
        y: row,
        width: crop.width,
        format: { sampleType: 'float64', channels: 1 },
      })
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let j = 0; j < block.height; j++, row++)
        for (let i = 0; i < block.width; i++) pixels.push(view.getFloat64(j * block.stride + i * 8))
    } finally {
      block.release?.()
    }
  }
  expect(row).toBe(crop.y + crop.height)
  return pixels
}

describe('WDF spectral reduction I/O', () => {
  it.each(['x', 'y'] as const)(
    'reads a single set of trimmed %s-fast runs with exact crop placement',
    async (fast) => {
      const width = 11
      const height = 69
      const bands = 80
      const { bytes, dataOffset } = wdfMap(width, height, bands, fast)
      const reads: { offset: number; size: number }[] = []
      const map = await open({
        size: bytes.length,
        async read(offset, size) {
          reads.push({ offset, size })
          return bytes.subarray(offset, offset + size)
        },
      })
      const result = reduceSpectralRange(map, range)
      expect(result.descriptor.axes).toEqual(map.descriptor.axes.slice(0, 2))
      expect(result.descriptor.components[0]?.unit).toBe('counts')
      for (const crop of [
        { x: 0, y: 0, width, height },
        { x: 2, y: 1, width: 7, height: 67 },
        { x: 10, y: 3, width: 1, height: 66 },
        { x: 1, y: 68, width: 10, height: 1 },
        { x: 10, y: 68, width: 1, height: 1 },
      ]) {
        reads.length = 0
        const output = await values(result, crop)
        expect(output).toEqual(
          Array.from(
            { length: crop.width * crop.height },
            (_, i) =>
              64 * (crop.x + (i % crop.width) + 256 * (crop.y + Math.floor(i / crop.width)) + 2) +
              2016,
          ),
        )
        const calls = fast === 'x' ? crop.height : crop.width * Math.ceil(crop.height / 64)
        expect(reads).toHaveLength(calls)
        expect(reads.reduce((sum, read) => sum + read.size, 0)).toBe(
          (crop.width * crop.height * bands - calls * (bands - 64)) * 4,
        )
        if (crop.width * crop.height === 1) {
          expect(reads).toEqual([
            { offset: dataOffset + ((width * height - 1) * bands + 2) * 4, size: 256 },
          ])
        }
      }
    },
  )

  it.each(['x', 'y'] as const)(
    'skips gaps in a %s-fast point or narrow crop without regrouping the sum',
    async (fast) => {
      const bands = 512
      const { bytes, dataOffset, shiftOffset } = wdfMap(3, 3, bands, fast)
      const view = new DataView(bytes.buffer)
      // One physical interval can cover several disjoint detector ranges.
      const indices = [0, 1, 100, 510, 511]
      for (const [i, k] of indices.entries()) {
        view.setFloat32(shiftOffset + 4 * k, 499 + i / 4, true)
        const v = [3, 1e24, 0, -1e24, 8][i] ?? 0
        for (let p = 0; p < 9; p++)
          view.setFloat32(dataOffset + (p * bands + k) * 4, i === 4 ? v + p : v, true)
      }
      const reads: number[] = []
      const map = await open({
        size: bytes.length,
        async read(at, length) {
          reads.push(length)
          return bytes.subarray(at, at + length)
        },
      })
      const skinny =
        fast === 'x' ? { x: 2, y: 0, width: 1, height: 3 } : { x: 0, y: 2, width: 3, height: 1 }
      for (const reduction of ['sum', 'mean'] as const) {
        const divisor = reduction === 'sum' ? 1 : 5
        const result = reduceSpectralRange(map, {
          spectralAxis: 'shift',
          from: 499,
          to: 500,
          reduction,
        })
        expect(result.sourceIndices).toEqual(indices)
        reads.length = 0
        expect(await values(result, { x: 2, y: 2, width: 1, height: 1 })).toEqual([16 / divisor])
        expect(reads).toEqual([8, 4, 8])
        reads.length = 0
        expect(await values(result, skinny)).toEqual([10 / divisor, 13 / divisor, 16 / divisor])
        expect(reads).toHaveLength(9)
        expect(reads.reduce((a, b) => a + b, 0)).toBe(60)
        reads.length = 0
        const all = await values(result, { x: 0, y: 0, width: 3, height: 3 })
        expect(all[8]).toBe(16 / divisor)
        expect(reads).toEqual([3 * bands * 4, 3 * bands * 4, 3 * bands * 4])
      }
      const missing = dataOffset + (8 * bands + 100) * 4
      view.setFloat32(missing, Number.NaN, true)
      const result = reduceSpectralRange(map, {
        spectralAxis: 'shift',
        from: 499,
        to: 500,
        reduction: 'sum',
      })
      expect(await values(result, skinny)).toEqual([10, 13, NaN])
    },
  )

  it('preserves stored order, float64 precision and nonfinite values on a descending uneven axis', async () => {
    const { bytes, dataOffset, shiftOffset } = wdfMap(3, 2, 5, 'y')
    const view = new DataView(bytes.buffer)
    for (const [i, shift] of [75, 71.75, 63.5, 63.25, 1].entries())
      view.setFloat32(shiftOffset + 4 * i, shift, true)
    for (const [point, spectrum] of [
      [NaN, 2 ** 55, -(2 ** 55), 1, Infinity],
      [2, 2 ** 25, 0.5, -(2 ** 25), 3],
      [1, NaN, 2, 3, 4],
      [1, 2, -Infinity, 4, 5],
      [1, 2, 3, Infinity, 5],
      [1, -0.25, -0.125, 0.5, 5],
    ].entries())
      for (const [i, sample] of spectrum.entries())
        view.setFloat32(dataOffset + 4 * (point * 5 + i), sample, true)
    const map = await open(new MemorySource(bytes))
    const planes = { descriptor: map.descriptor, readPlane: map.readPlane.bind(map) }
    const crop = { x: 0, y: 0, width: 3, height: 2 }
    for (const reduction of ['sum', 'mean'] as const) {
      const options = { ...range, from: 63.25, to: 71.75, reduction }
      const output = reduceSpectralRange(map, options)
      expect(output.sourceIndices).toEqual([1, 2, 3])
      const observed = await values(output, crop)
      expect(observed).toEqual(
        [1, NaN, NaN, 0.5, NaN, 0.125].map((value) => (reduction === 'mean' ? value / 3 : value)),
      )
      expect(observed).toEqual(await values(reduceSpectralRange(planes, options), crop))
    }
  })

  it('splits long spectra runs at 1 MiB, including an exact short tail', async () => {
    const { bytes } = wdfMap(259, 2, 1024, 'x')
    const sizes: number[] = []
    const map = await open({
      size: bytes.length,
      async read(offset, size) {
        sizes.push(size)
        return bytes.subarray(offset, offset + size)
      },
    })
    sizes.length = 0
    const crop = { x: 1, y: 1, width: 258, height: 1 }
    const output = await values(reduceSpectralRange(map, range), crop)
    expect(output[257]).toBe(64 * (258 + 256 + 2) + 2016)
    expect(sizes).toEqual([(255 * 1024 + 64) * 4, (1024 + 64) * 4])
  })

  it('releases unaligned scratch on failure or cancellation and retries from a clean strip', async () => {
    const { bytes, dataOffset } = wdfMap(3, 4, 72, 'x')
    const borrowed = new Uint8Array(4097).subarray(1)
    const controller = new AbortController()
    let calls = 0
    const failure = new Error('read failed')
    const evidence = createEvidenceSession({ mode: 'trace' })
    const source = instrumentImageSource(
      {
        size: bytes.length,
        async read(offset, size) {
          if (offset >= dataOffset) {
            calls++
            if (calls === 2) throw failure
            if (calls === 4) controller.abort()
          }
          borrowed.fill(0xcd)
          borrowed.set(bytes.subarray(offset, offset + size))
          return borrowed.subarray(0, size)
        },
      },
      evidence.context,
    )
    const doc = await registry.open({
      primary: { id: 'borrowed', source },
      evidence: evidence.context,
    })
    try {
      const result = reduceSpectralRange(await doc.openDataset('image'), range)
      const crop = { x: 0, y: 0, width: 3, height: 4 }
      await expect(values(result, crop, AbortSignal.abort())).rejects.toMatchObject({
        name: 'AbortError',
      })
      expect(calls).toBe(0)
      await expect(values(result, crop)).rejects.toBe(failure)
      expect(calls).toBe(2)
      await expect(values(result, crop, controller.signal)).rejects.toMatchObject({
        name: 'AbortError',
      })
      expect(calls).toBe(4)
      const output = await values(result, crop)
      expect(calls).toBe(8)
      expect(output).toEqual(
        Array.from({ length: 12 }, (_, i) => 64 * ((i % 3) + 256 * Math.floor(i / 3) + 2) + 2016),
      )
    } finally {
      await doc.close?.()
    }
    const report = evidence.finalize()
    expect(report.managedMemory).toMatchObject({
      allocationCount: 3,
      releaseCount: 3,
      currentLiveBytes: 0,
      stillLiveLeases: 0,
      peakLiveBytes: (2 * 72 + 64) * 4,
    })
    expect(report.operations).toContainEqual(
      expect.objectContaining({
        operationId: 'scientific-spectrum-run',
        phase: 'complete',
        count: 6,
      }),
    )
    expect(report.dependencies).toHaveLength(6)
  })
})
