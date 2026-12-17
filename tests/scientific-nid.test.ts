import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { rasterBlockToNumericTile } from '../src/scientific/numeric-tile.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { nidReader } from '../src/scientific/readers/nid.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const bytes = readFileSync('tests/fixtures/scientific-containers/paired.nid')
const offset = bytes.indexOf('#!') + 2
const header = bytes.toString('utf8', 0, offset)
const edit = (search: string, replace: string) =>
  Buffer.concat([Buffer.from(header.replace(search, replace)), bytes.subarray(offset)])
const open = (source: ImageSource) =>
  new ScientificReaderRegistry([nidReader]).open({ primary: { id: 'scan', source } })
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
describe('Nanosurf NID', () => {
  it('pairs sparse channels without flipping the registered backward raster', async () => {
    const doc = await read(bytes)
    expect(doc.metadata).toMatchObject({
      scanDirection: 'Up',
      software: '3.10.2.19',
      channels: [1, 7],
    })
    expect(doc.datasets.map(({ id }) => id)).toEqual([
      'channel/1/forward',
      'channel/1/backward',
      'channel/7/forward',
      'channel/7/backward',
    ])
    const left = await doc.openDataset('channel/1/forward')
    const right = await doc.openDataset('channel/1/backward')
    expect(left.descriptor).toMatchObject({
      sampleType: 'int32',
      axes: [
        { id: 'x', length: 3, unit: 'm', coordinates: { type: 'linear', origin: 0, step: 2e-6 } },
        { id: 'y', length: 2, unit: 'm', coordinates: { type: 'linear', origin: 0, step: 4e-6 } },
      ],
      components: [{ id: 'counts', unit: 'counts', name: 'Z-Axis' }],
      metadata: {
        nid: {
          direction: 'forward',
          channel: 1,
          pairedDataset: 'channel/1/backward',
          dataOffset: offset,
          reportedSignal: { signal: 'Z-Axis', unit: 'm', min: -5e-6, range: 1e-5 },
        },
      },
    })
    expect(right.descriptor.metadata?.nid).toMatchObject({
      direction: 'backward',
      pairedDataset: 'channel/1/forward',
      dataOffset: offset + 48,
    })
    expect(await plane(left)).toEqual([1, 2, 30, 4, 5, 6])
    expect(await plane(right)).toEqual([11, 12, 40, 14, 15, 16])
    expect(await plane(await doc.openDataset('channel/7/forward'))).toEqual([
      -99, -98, -70, -96, -95, -94,
    ])
    expect(await plane(await doc.openDataset('channel/7/backward'))).toEqual([
      -89, -88, -60, -86, -85, -84,
    ])
  })
  it('reads the end of the final channel with two exact borrowed ranges', async () => {
    const scratch = new Uint8Array(1024)
    const reads: number[][] = []
    const doc = await open({
      size: bytes.length,
      async read(start, length) {
        reads.push([start, length])
        scratch.fill(0)
        scratch.set(bytes.subarray(start, start + length))
        return scratch.subarray(0, length)
      },
    })
    const data = await doc.openDataset('channel/7/backward')
    reads.length = 0
    expect(await plane(data, { ...xy, x: 1, y: 0, width: 2, height: 2 })).toEqual([
      -88, -60, -85, -84,
    ])
    expect(reads).toEqual([
      [offset + 76, 8],
      [offset + 88, 8],
    ])
    await expect(plane(data, { ...xy, signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toHaveLength(2)
  })
  it('rejects missing or redirected pairs and incomplete scans', async () => {
    for (const data of [
      bytes.subarray(0, bytes.length - 1),
      Buffer.concat([bytes, Buffer.of(0)]),
      edit('#!', ''),
      edit('Gr1-Ch1=DataSet-1:1\r\n', ''),
      edit('Gr1-Ch1=DataSet-1:1', 'Gr1-Ch1=DataSet-1:7'),
      edit(
        'Gr0-Ch1=DataSet-0:1\r\nGr0-Ch7=DataSet-0:7',
        'Gr0-Ch7=DataSet-0:7\r\nGr0-Ch1=DataSet-0:1',
      ),
      edit('[DataSet-1:7]', '[DataSet-1:1]'),
      edit('CurLine=1', 'CurLine=0'),
      edit('SaveBits=32', 'SaveBits=32\r\nSaveBits=32'),
      edit('Dim0Range=6e-6', 'Dim0Range=7e-6'),
      edit('Dim2Name=Z-Axis', 'Dim2Name=Friction'),
      edit('Dim2Unit=m', 'Dim2Unit=V'),
    ])
      await expect(read(data)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('checks storage, direction and metadata limits', async () => {
    for (const data of [
      edit('Line mode=Standard', 'Line mode=Other'),
      edit('Scan direction=Up', 'Scan direction=Down'),
      edit('Rotation=0', 'Rotation=90'),
      edit('Frame=Scan backward', 'Frame=Scan forward'),
      edit('SaveBits=32', 'SaveBits=16'),
      edit('SaveOrder=Intel', 'SaveOrder=Motorola'),
      edit('SaveSign=Signed', 'SaveSign=Unsigned'),
    ])
      await expect(read(data)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    for (const data of [
      edit('Gr0-Count=8', 'Gr0-Count=129'),
      edit('Points=3', 'Points=99999999'),
      edit('#!', 'a'.repeat(262145)),
    ])
      await expect(read(data)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(read(edit('Version=2', 'Version=1'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    })
  })
})
