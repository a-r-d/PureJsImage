import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { rasterBlockToNumericTile } from '../src/scientific/numeric-tile.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { metroproReader } from '../src/scientific/readers/metropro.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const bytes = readFileSync('tests/fixtures/scientific-containers/phase.dat')
const open = (source: ImageSource) =>
  new ScientificReaderRegistry([metroproReader]).open({ primary: { id: 'camera', source } })
const read = (input: Uint8Array) => open(new MemorySource(input))
const xy: ScientificPlaneReadRequest = { displayAxes: ['x', 'y'], fixedIndices: [] }
const plane = async (dataset: ScientificDataset, request = xy) => {
  const out: number[] = []
  for await (const block of dataset.readPlane(request)) {
    const tile = rasterBlockToNumericTile(block)
    for (const value of tile.data) out.push(Number(value))
    tile.release()
  }
  return out
}
const changed = (offset: number, value: number) => {
  const copy = Buffer.from(bytes)
  copy.writeUInt16BE(value, offset)
  return copy
}

describe('Zygo MetroPro format 1', () => {
  it('keeps separate camera rectangles and masks phase dropouts only in calibrated heights', async () => {
    const doc = await read(bytes)
    expect(doc.metadata).toMatchObject({
      intensity: { x: 0, y: 0, width: 4, height: 3 },
      phase: { x: 1, y: 1, width: 3, height: 2 },
      phaseOffset: 858,
      countsPerFringe: 32768,
      wavelength: 2 ** -21,
      metersPerCount: 2 ** -37,
    })
    const intensity = await doc.openDataset('intensity')
    expect(intensity.descriptor).toMatchObject({
      sampleType: 'uint16',
      axes: [
        { id: 'x', length: 4 },
        { id: 'y', length: 3 },
      ],
    })
    expect(await plane(intensity)).toEqual([
      100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111,
    ])
    const phase = await doc.openDataset('phase')
    expect(phase.descriptor).toMatchObject({ sampleType: 'int32', noDataValue: 2147483640 })
    expect(await plane(phase)).toEqual([-32768, 0, 32768, 65536, 2147483640, -65536])
    const height = await doc.openDataset('height')
    const pitch = 2 ** -18
    expect(height.descriptor).toMatchObject({
      sampleType: 'float64',
      noDataValue: Number.NaN,
      components: [{ id: 'height', unit: 'm' }],
      axes: [
        {
          id: 'x',
          length: 3,
          unit: 'm',
          coordinates: { type: 'linear', origin: pitch, step: pitch },
        },
        {
          id: 'y',
          length: 2,
          unit: 'm',
          coordinates: { type: 'linear', origin: pitch, step: pitch },
        },
      ],
    })
    const values = await plane(height)
    expect(values).toEqual([-(2 ** -22), 0, 2 ** -22, 2 ** -21, Number.NaN, -(2 ** -21)])
    expect((values[2] ?? 0) - (values[0] ?? 0)).toBe(2 ** -21)
  })
  it('checks reserved values before applying interferometric and obliquity corrections', async () => {
    const data = Buffer.from(bytes)
    data.writeFloatBE(0.75, 176)
    data.writeInt32BE(0x7ffffff7, 858)
    data.writeInt32BE(0x7fffffff, 862)
    const height = await (await read(data)).openDataset('height')
    expect(await plane(height, { ...xy, x: 0, y: 0, width: 3, height: 1 })).toEqual([
      0x7ffffff7 * 0.75 * 2 ** -37,
      Number.NaN,
      0.75 * 2 ** -22,
    ])
  })
  it('skips intensity bytes when reading a height crop and honors cancellation', async () => {
    const reads: number[][] = []
    const scratch = new Uint8Array(834)
    const doc = await open({
      size: bytes.length,
      async read(start, length) {
        reads.push([start, length])
        scratch.fill(0)
        scratch.set(bytes.subarray(start, start + length))
        return scratch.subarray(0, length)
      },
    })
    const image = await doc.openDataset('height')
    expect(reads.every(([start = 0, length = 0]) => start + length <= 834)).toBe(true)
    reads.length = 0
    expect(await plane(image, { ...xy, x: 1, y: 0, width: 2, height: 2 })).toEqual([
      0,
      2 ** -22,
      Number.NaN,
      -(2 ** -21),
    ])
    expect(reads).toEqual([
      [862, 8],
      [874, 8],
    ])
    await expect(plane(image, { ...xy, signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toHaveLength(2)
  })
  it('keeps requested blocks valid across unaligned final rows and late releases', async () => {
    const data = Buffer.alloc(858 + 3 * 65 * 4)
    bytes.copy(data, 0, 0, 858)
    data.writeUInt16BE(65, 70)
    data.writeUInt32BE(3 * 65 * 4, 72)
    data.writeUInt16BE(66, 236)
    for (let i = 0; i < 65; i++) data.writeInt32BE(i + 1, 858 + i * 12)
    const image = await (await read(data)).openDataset('height')
    const blocks = []
    for await (const block of image.readPlane(xy)) blocks.push(block)
    expect(blocks.map(({ y, height }) => [y, height])).toEqual([
      [0, 32],
      [32, 32],
      [64, 1],
    ])
    expect(
      blocks.map((block) => {
        const value = new DataView(block.data.buffer, block.data.byteOffset).getFloat64(0)
        block.release?.()
        return value
      }),
    ).toEqual([1, 33, 65].map((n) => n * 2 ** -37))
  })
  it('rejects inconsistent payloads and invalid scales', async () => {
    const nan = Buffer.from(bytes)
    nan.writeFloatBE(Number.NaN, 168)
    for (const input of [
      nan,
      bytes.subarray(0, bytes.length - 1),
      Buffer.concat([bytes, Buffer.of(0)]),
      changed(64, 2),
      changed(68, 4),
      changed(70, 0),
      changed(62, 12),
      changed(74, 12),
      changed(164, 0),
      changed(184, 0),
    ])
      await expect(read(input)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('checks the content signature and rejects other encodings', async () => {
    for (const input of [changed(2, 0x0370), changed(4, 2), changed(8, 0)])
      await expect(read(input)).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
    for (const input of [changed(56, 2), changed(218, 0), changed(232, 1)])
      await expect(read(input)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })
})
