import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { rasterBlockToNumericTile } from '../src/scientific/numeric-tile.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { jpkReader } from '../src/scientific/readers/jpk.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const bytes = readFileSync('tests/fixtures/scientific-containers/height.jpk')
const directory = bytes.readUInt32BE(10 + bytes.readUInt16BE(8) * 12)
const tag = (id: number, offset = directory) => {
  for (let i = 0; i < bytes.readUInt16BE(offset); i++) {
    const pos = offset + 2 + i * 12
    if (bytes.readUInt16BE(pos) === id) return pos + 8
  }
  throw new Error(`No fixture tag ${id}`)
}
const external = (id: number, offset = directory) => bytes.readUInt32BE(tag(id, offset))
const edit = (pos: number, value: number | string) => {
  const copy = Buffer.from(bytes)
  if (typeof value === 'number') copy.writeUInt32BE(value, pos)
  else copy.write(value, pos)
  return copy
}
const open = (source: ImageSource) =>
  new ScientificReaderRegistry([tiffReader, jpkReader]).open({ primary: { id: 'scan', source } })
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

describe('JPK image TIFF', () => {
  it('ignores the thumbnail and follows the selected calibration to signed raw counts', async () => {
    const doc = await read(bytes)
    expect(doc.reader.id).toBe('purejsimage/jpk')
    expect(doc.datasets.map(({ id }) => id)).toEqual(['channel/1', 'raw/1'])
    const height = await doc.openDataset('channel/1')
    const raw = await doc.openDataset('raw/1')
    expect(raw.descriptor).toMatchObject({ sampleType: 'int32', components: [{ unit: 'counts' }] })
    expect(height.descriptor).toMatchObject({
      sampleType: 'float64',
      components: [{ unit: 'm' }],
      axes: [
        { id: 'x', length: 3, unit: 'm', coordinates: { type: 'linear', origin: 0, step: 2e-6 } },
        { id: 'y', length: 2, unit: 'm', coordinates: { type: 'linear', origin: 0, step: 4e-6 } },
      ],
      metadata: {
        jpk: {
          index: 1,
          channel: 'height',
          retrace: true,
          rawDataset: 'raw/1',
          selected: 'calibrated',
          chain: [
            { name: 'volts', parent: 'raw', unit: 'V', scale: 0.125, offset: 1 },
            { name: 'nominal', parent: 'volts', unit: 'm', scale: -2.5e-7, offset: 2e-6 },
            { name: 'calibrated', parent: 'nominal', unit: 'm', scale: -5e-7, offset: 4e-6 },
          ],
        },
      },
    })
    const counts = [-3, 0, 5, 1, 7, -2]
    expect(await plane(raw)).toEqual(counts)
    expect(await plane(height)).toEqual(counts.map((value) => 4e-6 - 5e-7 * value))
  })
  it('uses the named slot even when later slots use different units', async () => {
    const alternative = edit(external(0x8081), 'volts\0')
    alternative.writeUInt32BE(6, tag(0x8081) - 4)
    const data = await (await read(alternative)).openDataset('channel/1')
    expect(data.descriptor.components[0]?.unit).toBe('V')
    expect(await plane(data)).toEqual([0.625, 1, 1.625, 1.125, 1.875, 0.75])
  })
  it('selects independent strip fragments and supports borrowed input buffers', async () => {
    const scratch = new Uint8Array(4096)
    const reads: number[][] = []
    const doc = await open({
      size: bytes.length,
      async read(start, length) {
        reads.push([start, length])
        scratch.fill(0)
        const part = bytes.subarray(start, start + length)
        scratch.set(part)
        return scratch.subarray(0, part.length)
      },
    })
    const image = await doc.openDataset('raw/1')
    reads.length = 0
    expect(await plane(image, { ...xy, x: 1, y: 0, width: 2, height: 2 })).toEqual([0, 5, 7, -2])
    expect(reads).toEqual([
      [bytes.length - 20, 8],
      [bytes.length - 8, 8],
    ])
    await expect(plane(image, { ...xy, signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toHaveLength(2)
  })
  it('rejects unknown or cyclic calibration links and cross-page values', async () => {
    const zero = Buffer.from(bytes)
    zero.writeDoubleBE(0, external(0x8134))
    const duplicate = edit(external(0x80f0), 'volts\0')
    duplicate.writeUInt32BE(6, tag(0x80f0) - 4)
    for (const input of [
      zero,
      duplicate,
      edit(external(0x8081), 'unresolved\0'),
      edit(external(0x80f2), 'wrong\0'),
      edit(tag(0x8134), external(0x8042, 8)),
      edit(tag(0x8135), bytes.length - 8),
      edit(tag(0x8046, 8), 7),
    ])
      await expect(read(input)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const cyclic = edit(tag(0x80f2), external(0x80f0))
    cyclic.writeUInt32BE(8, tag(0x80f2) - 4)
    await expect(read(cyclic)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(read(edit(external(0x8133), 'OtherScaling\0'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })
  it('rejects strip gaps, overlap and truncated or trailing samples', async () => {
    for (const input of [
      bytes.subarray(0, bytes.length - 1),
      Buffer.concat([bytes, Buffer.of(0)]),
      edit(external(273) + 4, bytes.length - 11),
      edit(external(273) + 4, bytes.length - 16),
      edit(external(279), 8),
    ])
      await expect(read(input)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('does not claim an ordinary TIFF or a JPK force archive', async () => {
    for (const value of [edit(external(0x8050, 8), 'ordinary\0'), Buffer.from('PK\x03\x04')]) {
      const probe = await jpkReader.probe({
        primary: { id: 'ordinary', source: new MemorySource(value) },
      })
      expect(probe.confidence).toBe(0)
    }
    await expect(read(edit(tag(0x8080), 100))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})
