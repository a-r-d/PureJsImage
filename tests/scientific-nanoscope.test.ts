import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { rasterBlockToNumericTile } from '../src/scientific/numeric-tile.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { nanoscopeReader } from '../src/scientific/readers/nanoscope.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const bytes = readFileSync('tests/fixtures/scientific-containers/trace.spm')
const header = bytes.toString('latin1', 0, bytes.indexOf(26) + 1)
const create = (text: string, payload = bytes.subarray(2048)) =>
  Buffer.concat([Buffer.from(text.padEnd(2048, '\xa5'), 'latin1'), payload])
const edit = (search: string, replace: string) => create(header.replace(search, replace))
const open = (source: ImageSource) =>
  new ScientificReaderRegistry([nanoscopeReader]).open({
    primary: { id: 'afm', name: 'test.spm', source },
  })
const read = (data: Uint8Array) => open(new MemorySource(data))
const xy: ScientificPlaneReadRequest = { displayAxes: ['x', 'y'], fixedIndices: [] }
const plane = async (data: ScientificDataset, request = xy) => {
  const values: number[] = []
  for await (const block of data.readPlane(request)) {
    const tile = rasterBlockToNumericTile(block)
    for (const value of tile.data) values.push(Number(value))
    tile.release()
  }
  return values
}

describe('Bruker NanoScope raw images', () => {
  it('keeps raw counts next to the calibrated, vertically reversed 10.00 height plane', async () => {
    const data = create(
      header.replace('0x09700105', '0x10000102').replaceAll('Bytes/pixel: 2', 'Bytes/pixel: 4'),
    )
    const doc = await read(data)
    const height = await doc.openDataset('height/0')
    expect(height.descriptor.components[0]?.unit).toBe('nm')
    expect(await plane(height)).toEqual(
      [7, -8, 9, 4, -5, 6, 1, -2, 3].map((v) => (v * 440 * 12.5) / 2 ** 32),
    )
    expect(await plane(await doc.openDataset('channel/0'))).toEqual([1, -2, 3, 4, -5, 6, 7, -8, 9])
  })

  it('retains signed 32-bit storage and scan directions when nominal Bytes/pixel is two', async () => {
    const doc = await read(bytes)
    expect(doc.metadata).toMatchObject({
      version: '0x09700105',
      headerBytes: 2048,
      rawCounts: true,
    })
    expect(doc.datasets.map(({ id, name }) => [id, name])).toEqual([
      ['channel/0', 'Height (Retrace)'],
      ['channel/1', 'Height (Trace)'],
    ])
    const retrace = await doc.openDataset('channel/0')
    const trace = await doc.openDataset('channel/1')
    expect(trace.descriptor).toMatchObject({
      sampleType: 'int32',
      axes: [
        { id: 'x', length: 3, unit: 'nm', coordinates: { type: 'linear', origin: 0, step: 2 } },
        { id: 'y', length: 3, unit: 'nm', coordinates: { type: 'linear', origin: 0, step: 2 } },
      ],
      components: [{ name: 'Height', unit: 'counts' }],
      metadata: {
        nanoscope: {
          lineDirection: 'Trace',
          frameDirection: 'Down',
          storedBytes: 4,
          nominalBytes: 2,
          dataOffset: 2084,
          dataLength: 36,
          z: {
            reference: 'Sens. Zsens',
            sensitivity: 'V 12.5 nm/V',
            applied: false,
          },
        },
      },
    })
    expect(await plane(retrace)).toEqual([1, -2, 3, 4, -5, 6, 7, -8, 9])
    expect(await plane(trace)).toEqual([-11, 12, -13, -14, 15, -16, -17, 18, -19])
  })

  it('checks the file and image contexts for 5.31, 9.30 and 10.00 storage', async () => {
    const narrow = header
      .replace('0x09700105', '0x05310001')
      .replace('OL2BIG', 'OL')
      .replaceAll('Data length: 36', 'Data length: 18')
      .replace('offset: 2084', 'offset: 2066')
      .replace('Size: 6 nm', 'Size: 6000 nm')
      .replaceAll('6 6 nm', '6 6 ~m')
    const samples = Buffer.alloc(36)
    samples.writeInt16LE(-32768, 18)
    samples.writeInt16LE(32767, 34)
    const legacy = await (await read(create(narrow, samples))).openDataset('channel/1')
    expect(legacy.descriptor.sampleType).toBe('int16')
    expect(legacy.descriptor.axes[1]).toMatchObject({ unit: 'nm', coordinates: { step: 2000 } })
    expect(await plane(legacy)).toEqual([-32768, 0, 0, 0, 0, 0, 0, 0, 32767])
    const modern = header.replaceAll('Start context: OL\r\n', 'Start context: OL1BIG\r\n')
    for (const revision of [
      modern.replace('0x09700105', '0x09300201').replace('Bytes/pixel: 2', 'Bytes/pixel: 4'),
      modern.replace('0x09700105', '0x10000108').replaceAll('Bytes/pixel: 2', 'Bytes/pixel: 4'),
    ]) {
      const data = create(revision)
      data.writeInt32LE(-91234567, 2048)
      const first = await (await read(data)).openDataset('channel/0')
      expect(first.descriptor.sampleType).toBe('int32')
      expect((await plane(first))[0]).toBe(-91234567)
    }
  })

  it('reads only the header and the selected rows from the second channel', async () => {
    const scratch = new Uint8Array(2048)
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
    const data = await doc.openDataset('channel/1')
    expect(reads.every(([start = 0, length = 0]) => start + length <= 2048)).toBe(true)
    reads.length = 0
    expect(await plane(data, { ...xy, x: 1, y: 1, width: 2, height: 2 })).toEqual([
      15, -16, 18, -19,
    ])
    expect(reads).toEqual([
      [2100, 8],
      [2112, 8],
    ])
    await expect(plane(data, { ...xy, signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toHaveLength(2)
  })

  it('requires the signature, complete AFM images and a tested storage layout', async () => {
    await expect(read(Buffer.from('ISO 28600'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    })
    for (const data of [
      edit('0x09700105', '0x09700106'),
      edit('OL2BIG', 'OL1BIG'),
      edit('Bytes/pixel: 2', 'Bytes/pixel: 4'),
      edit('Operating mode: Image', 'Operating mode: Force Volume'),
      edit('QNM Mode: Off', 'QNM Mode: On'),
      edit('Valid data len X: 3', 'Valid data len X: 2'),
      edit('Frame direction: Down', 'Frame direction: Unknown'),
      edit('Invalid Data Flag: None', 'Invalid Data Flag: Masked'),
      edit('6 6 nm', '6 6 V'),
      edit('*Ciao image list', '*Ciao force list'),
    ])
      await expect(read(data)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it('rejects malformed boundaries, duplicate fields, overlapping data and unresolved sensitivities', async () => {
    for (const data of [
      bytes.subarray(0, 1550),
      bytes.subarray(0, bytes.length - 1),
      Buffer.concat([bytes, Buffer.of(0)]),
      edit('\x1a', ''),
      edit('File list end', 'File list'),
      edit('Data offset: 2048', 'Data offset: 1000'),
      edit('Data offset: 2084', 'Data offset: 2066'),
      edit('Data length: 36', 'Data length: 18'),
      edit('Samps/line: 3', 'Samps/line: 3\r\n\\Samps/line: 3'),
      edit('6 6 nm', '6 5 nm'),
      edit('Retrace', 'Trace'),
      edit('@Sens. Zsens:', '@Sens. Missing:'),
      edit('[Sens. Zsens]', '[Sens. Missing]'),
    ])
      await expect(read(data)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('bounds header, channel and scan sizes before opening datasets', async () => {
    for (const data of [
      edit('Data length: 2048', 'Data length: 262145'),
      edit('Samps/line: 3', 'Samps/line: 9999999999'),
      edit(
        header.slice(header.indexOf('\\*Ciao image list'), -3),
        `${'\\*Ciao image list\r\n'.repeat(65)}\\*File list end`,
      ),
    ])
      await expect(read(data)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})
