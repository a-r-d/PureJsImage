import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { nexradLevel2Reader } from '../src/scientific/readers/nexrad-level2.ts'
import { HostileSource } from './hostile-source.ts'

// Synthetic Archive II records. The same four rays are stored directly and
// in two independently checksummed bzip2 members of two radials each.
const raw = readFileSync('tests/fixtures/scientific-containers/radar-raw.ar2v')
const compressed = readFileSync('tests/fixtures/scientific-containers/radar.ar2v')
const registry = new ScientificReaderRegistry([nexradLevel2Reader])
const input = (bytes: Uint8Array) => ({
  primary: { id: 'volume', source: new HostileSource(bytes) },
})
const open = async (bytes: Uint8Array) =>
  (await registry.open(input(bytes))).openDataset('sweep/1/REF')
const read = async (
  ds: ScientificDataset,
  x: number,
  y: number,
  width: number,
  height: number,
  signal?: AbortSignal,
) => {
  const result: number[] = []
  for await (const block of ds.readPlane({
    displayAxes: ['range', 'azimuth'],
    fixedIndices: [],
    x,
    y,
    width,
    height,
    ...(signal ? { signal } : {}),
  })) {
    expect(block.format.sampleType).toBe('uint8')
    expect(block.x).toBe(x)
    expect(block.y).toBe(y + result.length / width)
    result.push(...block.data)
    block.release?.()
  }
  return result
}
const traced = async (bytes: Uint8Array) => {
  const { primary } = input(bytes)
  const calls: number[][] = []
  const doc = await registry.open({
    primary: {
      ...primary,
      source: {
        size: primary.source.size,
        read(offset, length) {
          calls.push([offset, length])
          return primary.source.read(offset, length)
        },
      },
    },
  })
  const ds = await doc.openDataset('sweep/1/REF')
  calls.length = 0
  return { ds, calls }
}

describe('NEXRAD Archive II reflectivity', () => {
  it('detects extensionless archives and keeps raw missing and range-folded codes distinct', async () => {
    for (const bytes of [raw, compressed]) {
      const ds = await open(bytes)
      expect(ds.descriptor).toMatchObject({
        sampleType: 'uint8',
        noDataValue: 0,
        axes: [
          {
            id: 'azimuth',
            length: 4,
            coordinates: { type: 'lookup', values: [359.5, 0.5, 1.5, 3.5] },
          },
          {
            id: 'range',
            length: 6,
            unit: 'm',
            coordinates: { type: 'linear', origin: 2125, step: 250 },
          },
        ],
        metadata: {
          nexrad: {
            site: 'KXYZ',
            compressed: bytes === compressed,
            lat: 39.75,
            lon: -104.5,
            height: 1670,
            vcp: 12,
            quantity: 'REF',
            unit: 'dBZ',
            gain: 0.5,
            offset: -33,
            nodata: 0,
            rangeFolded: 1,
            startRangeMetres: 2000,
            rscale: 250,
            rayNumbers: [1, 2, 3, 5],
            startazA: [359, 0, 1, 3],
            stopazA: [0, 1, 2, 4],
            elevations: [0.5, 0.5, 0.5, 0.5],
            elangle: 0.5,
            timeMillis: [1, 2, 3, 5].map((n) => 19099 * 86400000 + 30000 + 5 * n),
          },
        },
      })
      expect(await read(ds, 0, 0, 6, 4)).toEqual([
        0, 1, 60, 70, 80, 90, 70, 80, 90, 100, 110, 120, 10, 20, 30, 40, 50, 60, 255, 0, 1, 10, 20,
        30,
      ])
    }
  })

  it('reads exact gate spans in uncompressed archives and stops at the first sweep end', async () => {
    const bytes = Buffer.concat([raw, raw.subarray(24)])
    bytes[24 + 3 * 206 + 28 + 21] = 2
    const { ds, calls } = await traced(bytes)
    expect(await read(ds, 1, 0, 3, 2)).toEqual([1, 60, 70, 80, 90, 100])
    expect(calls).toEqual([
      [225, 3],
      [431, 3],
    ])
    await expect(read(ds, 5, 0, 2, 1)).rejects.toThrow('outside')
  })

  it('fetches each selected bzip2 member once and supports a crop across the boundary', async () => {
    const { ds, calls } = await traced(compressed)
    expect(await read(ds, 1, 0, 3, 2)).toEqual([1, 60, 70, 80, 90, 100])
    expect(calls).toEqual([[28, 223]])
    calls.length = 0
    expect(await read(ds, 3, 1, 2, 2)).toEqual([100, 110, 40, 50])
    expect(calls).toEqual([
      [28, 223],
      [255, 225],
    ])
    calls.length = 0
    await expect(
      read(ds, 0, 1, 1, 1, AbortSignal.abort(new Error('cancel sweep'))),
    ).rejects.toThrow('cancel sweep')
    expect(calls).toEqual([])
  })

  it('validates bzip2 record lengths, completeness, capacity and CRC', async () => {
    await expect(open(compressed.subarray(0, 251))).rejects.toThrow('Missing end')
    await expect(open(compressed.subarray(0, -1))).rejects.toThrow('length')
    const bad = Buffer.from(compressed)
    bad[38] = 255 - (bad[38] ?? 0)
    await expect(open(bad)).rejects.toThrow('CRC')
    const large = Buffer.alloc(28 + 2 * 1024 * 1024 + 1)
    large.set(compressed.subarray(0, 24))
    large.writeInt32BE(large.length - 28, 24)
    await expect(open(large)).rejects.toThrow('member limits')
  })

  it('rejects incomplete sweeps and other archive editions', async () => {
    const old = Buffer.from(raw)
    old[7] = 53
    expect(await nexradLevel2Reader.probe(input(old))).toEqual({ confidence: 0 })
    await expect(open(raw.subarray(0, -206))).rejects.toThrow('Missing end')
    await expect(open(raw.subarray(0, -1))).rejects.toThrow('radial')
  })

  // The first common header is at byte 36. Its radial starts at byte 52.
  it.each([
    [39, 1, 'message 31'],
    [49, 2, 'segmented'],
    [52, 72, 'station'],
    [52 + 16, 1, 'uncompressed'],
    [52 + 21, 1, 'sweep start'],
    [52 + 22, 2, 'elevation 1'],
    [52 + 47, 112, 'block pointer'],
    [52 + 68, 0, 'RVOL'],
    [52 + 144, 0, 'DREF'],
    [52 + 144 + 9, 7, 'extent'],
    [52 + 144 + 19, 16, 'DREF'],
    [52 + 144 + 20, 0, 'calibration'],
    [52 + 206 + 11, 1, 'ray order'],
    [52 + 206 + 144 + 13, 200, 'geometry'],
  ] as const)('rejects malformed byte %i set to %i', async (offset, value, reason) => {
    const bytes = Buffer.from(raw)
    bytes[offset] = value
    await expect(open(bytes)).rejects.toThrow(reason)
  })
})
