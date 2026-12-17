import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { lsmReader } from '../src/scientific/readers/lsm.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { MemorySource } from '../src/source.ts'

const fixture = (file = 'stack.lsm') => readFileSync(`tests/fixtures/scientific-containers/${file}`)
const context = (bytes: Uint8Array) => ({
  primary: { id: 'scan', source: new MemorySource(bytes) },
})
const open = async (bytes: Uint8Array) =>
  (await lsmReader.open(context(bytes))).openDataset('image-0')

const selection = async (
  dataset: ScientificDataset,
  time = 0,
  z = 0,
  channel = 0,
  region: Partial<ScientificPlaneReadRequest> = {},
) => {
  const output: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [
      { axisId: 'time', index: time },
      { axisId: 'z', index: z },
      { axisId: 'channel', index: channel },
    ],
    ...region,
  })) {
    const data = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let y = 0; y < block.height; y++) {
      for (let x = 0; x < block.width; x++) {
        const row = y * block.stride
        output.push(
          block.format.sampleType === 'uint8'
            ? data.getUint8(row + x)
            : block.format.sampleType === 'uint16'
              ? data.getUint16(row + x * 2)
              : data.getFloat32(row + x * 4),
        )
      }
    }
    block.release?.()
  }
  return output
}

// Synthetic LSM 4.0. Full pages alternate with RGB previews, and the blue
// strip precedes the green strip in the file. The zero third TIFF sample
// duplicates the padding seen in Zeiss two-channel FRAP records.
const header = 1288
const colors = 1808
const timestamps = 1875
const crop = { x: 1, y: 1, width: 2, height: 2 }

describe('Zeiss LSM', () => {
  it('requires CZ_LSMINFO and its signature to take precedence over generic TIFF', async () => {
    const registry = new ScientificReaderRegistry([tiffReader, lsmReader])
    const bytes = fixture()
    await expect(registry.detect(context(bytes))).resolves.toMatchObject({
      reader: { id: 'purejsimage/lsm' },
    })
    bytes[header] = 0
    await expect(registry.detect(context(bytes))).resolves.toMatchObject({
      reader: { id: 'purejsimage/tiff' },
    })
    await expect(lsmReader.open(context(bytes))).rejects.toThrow('CZ_LSMINFO')
    const ordinary = fixture('imagej.tif')
    await expect(
      lsmReader.probe({ primary: { ...context(ordinary).primary, name: 'scan.lsm' } }),
    ).resolves.toEqual({ confidence: 0 })
  })

  it('keeps the full Z/T stack and detector order with physical coordinates and relative time', async () => {
    const doc = await lsmReader.open(context(fixture()))
    expect(doc.metadata).toMatchObject({
      scanType: 6,
      fullResolutionPages: 4,
      thumbnailPages: 4,
      timeStamps: [12.25, 15.75],
    })
    expect(doc.datasets.map((d) => d.id)).toEqual(['image-0'])
    const dataset = await doc.openDataset('image-0')
    expect(dataset.descriptor).toMatchObject({
      sampleType: 'uint16',
      capabilities: { regionReads: true, resolutionLevels: false },
      axes: [
        {
          id: 'x',
          length: 4,
          unit: 'm',
          coordinates: { type: 'linear', step: 2.5e-7, origin: 1.125e-6 },
          calibration: { kind: 'embedded', resourceId: 'scan', locator: 'CZ_LSMINFO.VoxelSizeX' },
        },
        {
          id: 'y',
          length: 3,
          unit: 'm',
          coordinates: { type: 'linear', step: 3.75e-7, origin: -4.5e-6 },
        },
        { id: 'z', length: 2, unit: 'm', coordinates: { type: 'linear', step: 1.5e-6, origin: 0 } },
        {
          id: 'channel',
          length: 2,
          entries: [
            { name: 'Green', color: 0x00ff00 },
            { name: 'Blue', color: 0x0000ff },
          ],
        },
        {
          id: 'time',
          length: 2,
          unit: 's',
          coordinates: { type: 'lookup', values: [0, 3.5] },
          calibration: { kind: 'derived', locator: 'CZ_LSMINFO.OffsetTimeStamps' },
        },
      ],
    })
    for (let t = 0; t < 2; t++)
      for (let z = 0; z < 2; z++)
        for (let c = 0; c < 2; c++) {
          const base = 1000 * t + 100 * z + 10 * c
          expect(await selection(dataset, t, z, c)).toEqual(
            Array.from({ length: 12 }, (_, p) => base + p),
          )
        }
  })

  it('keeps the header across scratch-buffer reads and loads only the selected row windows', async () => {
    const bytes = fixture()
    const scratch = new Uint8Array(bytes.length)
    const reads: number[][] = []
    const doc = await lsmReader.open({
      primary: {
        id: 'scratch',
        source: {
          size: bytes.length,
          async read(offset, length) {
            reads.push([offset, length])
            scratch.fill(0)
            scratch.set(bytes.subarray(offset, offset + length))
            return scratch.subarray(0, length)
          },
        },
      },
    })
    const dataset = await doc.openDataset('image-0')
    expect(dataset.descriptor.axes[2]?.coordinates).toMatchObject({ step: 1.5e-6 })
    expect(reads.every(([offset]) => (offset ?? 0) < 2241 || (offset ?? 0) >= 2289)).toBe(true)
    reads.length = 0
    expect(await selection(dataset, 1, 1, 1, crop)).toEqual([1115, 1116, 1119, 1120])
    expect(reads).toEqual([
      [2251, 4],
      [2259, 4],
    ])
    await expect(selection(dataset, 1, 1, 2)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      selection(dataset, 1, 1, 1, { signal: AbortSignal.abort(new Error('stopped')) }),
    ).rejects.toThrow('stopped')
    expect(reads).toHaveLength(2)
  })

  it('uses TimeInterval without timestamps and index axes without valid calibration', async () => {
    const bytes = fixture()
    bytes.writeUInt32LE(0, header + 132)
    const axis = (await open(bytes)).descriptor.axes[4]
    expect(axis).toMatchObject({
      unit: 's',
      coordinates: { type: 'linear', origin: 0, step: 1.75 },
      calibration: { locator: 'CZ_LSMINFO.TimeInterval' },
    })
    bytes.writeDoubleLE(0, header + 112)
    bytes.writeDoubleLE(Number.NaN, header + 56)
    bytes.writeUInt32LE(0, header + 108)
    const { axes } = (await open(bytes)).descriptor
    for (const i of [2, 4]) {
      expect(axes[i]?.coordinates).toEqual({ type: 'index' })
      expect(axes[i]?.unit).toBeUndefined()
    }
    expect(axes[3]?.entries).toBeUndefined()
  })

  it('preserves signed fractional float samples and singleton axes', async () => {
    const dataset = await open(fixture('float.lsm'))
    expect(dataset.descriptor.sampleType).toBe('float32')
    expect(await selection(dataset, 0, 0, 0, { fixedIndices: [] })).toEqual([
      -1.125, -0.875, -0.625, -0.375, -0.125, 0.125, 0.375, 0.625,
    ])
  })

  it('decodes the selected libtiff 4.7.0 LZW strip with and without horizontal prediction', async () => {
    const bytes = fixture('lzw.lsm')
    const reads: number[][] = []
    const doc = await lsmReader.open({
      primary: {
        id: 'lzw',
        source: {
          size: bytes.length,
          async read(offset, length) {
            reads.push([offset, length])
            return bytes.subarray(offset, offset + length)
          },
        },
      },
    })
    const dataset = await doc.openDataset('image-0')
    expect(dataset.descriptor.sampleType).toBe('uint8')
    reads.length = 0
    expect(await selection(dataset, 1, 0, 0, { x: 1, y: 1, width: 3, height: 1 })).toEqual([
      132, 178, 162,
    ])
    expect(reads).toEqual([[1716, 316]])
    for (const t of [0, 1])
      expect(await selection(dataset, t)).toEqual(
        Array.from(
          { length: 29 * 13 },
          (_, i) => (97 * i * i + 17 * i + 13 * Math.floor(i / 17) + 117 * t) % 256,
        ),
      )
  })

  it('bounds LZW input and expansion before allocating, and rejects truncated selected payloads', async () => {
    const bytes = fixture('lzw.lsm')
    bytes.writeUInt32LE(67108865, 114)
    await expect(open(bytes)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    bytes.writeUInt32LE(12, 114)
    const dataset = await open(bytes)
    await expect(selection(dataset)).rejects.toMatchObject({ code: 'TRUNCATED_INPUT' })
    expect(await selection(dataset, 1, 0, 0, { width: 1, height: 1 })).toEqual([117])
    // Advertise the same oversized plane in CZ_LSMINFO and the first IFD.
    bytes.writeUInt32LE(8193, 648 + 8)
    bytes.writeUInt32LE(8192, 648 + 12)
    bytes.writeUInt32LE(8193, 30)
    bytes.writeUInt32LE(8192, 42)
    await expect(open(bytes)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it('rejects inconsistent channel, timestamp, directory and pixel extents', async () => {
    for (const [offset, value] of [
      [header + 4, 513],
      [header + 20, 0],
      [102, 3],
      [colors + 4, 1],
      [colors + 48, 0xffffff],
      [timestamps, 25],
      [142, 8],
      [142, 0],
      [1953, 1899],
      [1953, 0xffffff],
      [1965, 23],
    ] as const) {
      const bytes = fixture()
      bytes.writeUInt32LE(value, offset)
      await expect(open(bytes), `offset ${offset}`).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    const bytes = fixture()
    bytes.writeDoubleLE(2, timestamps + 16)
    await expect(open(bytes)).rejects.toThrow('timestamp sequence')
  })

  it('rejects unsupported versions, scan modes, positions, mixed sample types and compression', async () => {
    for (const [offset, value] of [
      [header, 0x0500494c],
      [header + 88, 1],
      [header + 148, 333],
      [header + 264, 2],
      [1804, 1],
      [66, 7],
      [126, 1],
    ] as const) {
      const bytes = fixture()
      bytes.writeUInt32LE(value, offset)
      await expect(open(bytes), `offset ${offset}`).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    }
  })
})
