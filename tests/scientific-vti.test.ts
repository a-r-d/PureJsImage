import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { vtiReader } from '../src/scientific/readers/vti.ts'
import { MemorySource } from '../src/source.ts'

// VTK 9.3.1 vtkXMLImageDataWriter, using the same scalars on a 4×3×2
// lattice. Each compressed fixture uses a 16-byte uncompressed block.
const fixture = (file = 'grid.vti') => readFileSync(`tests/fixtures/scientific-containers/${file}`)
const context = (bytes: Uint8Array) => ({
  primary: { id: 'input', name: 'grid.vti', source: new MemorySource(bytes) },
})
const open = (bytes: Uint8Array) => vtiReader.open(context(bytes))
const tracked = async (bytes: Uint8Array) => {
  const source = new MemorySource(bytes)
  const reads: number[][] = []
  const doc = await vtiReader.open({
    primary: {
      id: 'input',
      source: {
        size: source.size,
        async read(offset, length, options) {
          reads.push([offset, length])
          return source.read(offset, length, options)
        },
      },
    },
  })
  return { doc, reads }
}
const plane = async (
  dataset: ScientificDataset,
  z = 0,
  region: { x?: number; y?: number; width?: number; height?: number; signal?: AbortSignal } = {},
) => {
  const chunks: Buffer[] = []
  for await (const b of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [{ axisId: 'z', index: z }],
    ...region,
  })) {
    chunks.push(Buffer.from(b.data))
    b.release?.()
  }
  return Buffer.concat(chunks)
}
const crop = { x: 1, y: 1, width: 2, height: 2 }
const points = [0, 18, 0, 19, 0, 22, 0, 23]

const ascii = `<VTKFile type="ImageData" byte_order="LittleEndian">
<ImageData WholeExtent="0 1 0 1 4 4" Direction="-1 0 0 0 1 0 0 0 1">
<Piece Extent="0 1 0 1 4 4">
<PointData>
  <DataArray type="Float32" Name="temperature" format="ascii">1.5 -2 3e1 NaN</DataArray>
  <DataArray type="Int8" Name="bins" NumberOfTuples="4">-128 0 1 127</DataArray>
  <DataArray type="Float32" Name="vector" NumberOfComponents="2">1 2 3 4 5 6 7 8</DataArray>
</PointData>
<CellData><DataArray type="UInt64" Name="temperature">9007199254740993</DataArray></CellData>
</Piece>
</ImageData>
</VTKFile>`

describe('VTK XML ImageData', () => {
  it('detects ImageData at the root without relying on a file extension', async () => {
    for (const xml of [ascii, `<?xml version="1.0"?>\n<!-- comment -->\n${ascii}`])
      await expect(
        vtiReader.probe({ primary: { id: 'unknown', source: new MemorySource(Buffer.from(xml)) } }),
      ).resolves.toEqual({ confidence: 1 })
    for (const xml of [
      ascii.replace('ImageData', 'PolyData'),
      ascii.replace('VTKFile', 'VT<!-- comment -->KFile'),
      ascii.replace('type=', 'data-type='),
      `<other>${ascii}</other>`,
      `<!-- ${ascii} -->`,
    ])
      await expect(vtiReader.probe(context(Buffer.from(xml)))).resolves.toEqual({ confidence: 0 })
  })
  for (const file of ['grid.vti', 'grid-compressed.vti', 'grid-binary.vti']) {
    it(`maps nonzero extents and separates calibrated point and cell arrays in ${file}`, async () => {
      const { doc, reads } = await tracked(fixture(file))
      expect(doc.datasets.map(({ id, descriptor }) => [id, descriptor.sampleType])).toEqual([
        ['point/intensity', 'uint16'],
        ['cell/label', 'int32'],
      ])
      expect(doc.metadata).toMatchObject({
        extent: [-2, 1, 4, 6, 1, 2],
        origin: [5, -1, 10],
        spacing: [0.5, 2, 3],
      })
      const point = await doc.openDataset('point/intensity')
      const cell = await doc.openDataset('cell/label')
      expect(point.descriptor.axes).toMatchObject([
        { id: 'x', length: 4, coordinates: { origin: 4, step: 0.5 } },
        { id: 'y', length: 3, coordinates: { origin: 7, step: 2 } },
        { id: 'z', length: 2, coordinates: { origin: 13, step: 3 } },
      ])
      expect(cell.descriptor.axes).toMatchObject([
        { id: 'x', length: 3, coordinates: { origin: 4.25, step: 0.5 } },
        { id: 'y', length: 2, coordinates: { origin: 8, step: 2 } },
        { id: 'z', length: 1, coordinates: { origin: 14.5, step: 3 } },
      ])
      expect(cell.descriptor.metadata).toMatchObject({ association: 'cell' })
      reads.length = 0
      expect([...(await plane(point, 1, crop))]).toEqual(points)
      // Both cropped rows fall in the same compressed block. Inline binary
      // data lives in the XML prefix, appended data uses physical ranges.
      expect(reads).toEqual(
        file === 'grid.vti'
          ? [
              [815, 4],
              [823, 4],
            ]
          : file === 'grid-compressed.vti'
            ? [[973, 32]]
            : [],
      )
      const whole = await plane(point, 1)
      expect(Array.from({ length: 12 }, (_, i) => whole.readUInt16BE(2 * i))).toEqual([
        13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
      ])
      const labels = await plane(cell)
      expect(Array.from({ length: 6 }, (_, i) => labels.readInt32BE(4 * i))).toEqual([
        -10, -11, -12, -13, -14, -15,
      ])
      await expect(plane(cell, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await expect(
        plane(point, 1, { signal: AbortSignal.abort(new Error('stop')) }),
      ).rejects.toThrow('stop')
    })
  }
  it('reads named ASCII scalar arrays, keeps exact 64-bit values and leaves flat cell axes in place', async () => {
    const doc = await open(Buffer.from(ascii))
    expect(doc.datasets.map((d) => d.id)).toEqual([
      'point/temperature',
      'point/bins',
      'cell/temperature',
    ])
    const cell = await doc.openDataset('cell/temperature')
    expect(cell.descriptor.axes).toMatchObject([
      { length: 1, coordinates: { origin: -0.5, step: -1 } },
      { length: 1, coordinates: { origin: 0.5, step: 1 } },
      { length: 1, coordinates: { origin: 4, step: 1 } },
    ])
    expect((await plane(cell)).readBigUInt64BE()).toBe(9007199254740993n)
    const point = await plane(await doc.openDataset('point/temperature'))
    expect([0, 4, 8, 12].map((i) => point.readFloatBE(i))).toEqual([1.5, -2, 30, Number.NaN])
    expect([...(await plane(await doc.openDataset('point/bins')))]).toEqual([128, 0, 1, 127])
  })
  it('addresses base64 bytes after a continuous length header, including partial groups', async () => {
    const payload = Buffer.from([4, 0, 0, 0, 5, 11, 17, 23]).toString('base64')
    const xml = `<VTKFile type="ImageData" byte_order="LittleEndian">
<ImageData WholeExtent="0 1 0 1 0 0"><Piece Extent="0 1 0 1 0 0">
<PointData><DataArray type="UInt8" format="appended" offset="0"/></PointData>
</Piece></ImageData><AppendedData encoding="base64">_${payload}</AppendedData></VTKFile>`
    const doc = await open(Buffer.from(xml))
    const data = await doc.openDataset('point/array-0')
    expect([...(await plane(data, 0, { x: 1, width: 1 }))]).toEqual([11, 23])
    await expect(
      open(Buffer.from(xml.replace(payload, `${payload.slice(0, 4)}\n${payload.slice(4)}`))),
    ).rejects.toThrow('base64')
  })
  it('indexes a large raw payload by byte offset after UTF-8 names without fetching earlier planes', async () => {
    const extent = '0 511 0 255 0 7'
    const header =
      Buffer.from(`<VTKFile type="ImageData" byte_order="BigEndian" header_type="UInt64">
<ImageData WholeExtent="${extent}"><Piece Extent="${extent}">
<PointData><DataArray type="UInt8" Name="μ" format="appended" offset="0"/></PointData>
</Piece></ImageData><AppendedData encoding="raw">_`)
    const raw = Buffer.alloc(1048576 + 8)
    raw.writeBigUInt64BE(1048576n)
    raw.set([25, 26], raw.length - 2)
    const { doc, reads } = await tracked(
      Buffer.concat([header, raw, Buffer.from('</AppendedData></VTKFile>')]),
    )
    expect(reads.reduce((sum, [, n]) => sum + (n ?? 0), 0)).toBeLessThan(8192)
    reads.length = 0
    const data = await doc.openDataset('point/μ')
    expect([...(await plane(data, 7, { x: 510, y: 255, width: 2, height: 1 }))]).toEqual([25, 26])
    expect(reads).toEqual([[header.length + raw.length - 2, 2]])
    raw.writeBigUInt64BE(9007199254740992n)
    await expect(
      open(Buffer.concat([header, raw, Buffer.from('</AppendedData></VTKFile>')])),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
  it('rejects ambiguous geometry, unsupported arrays and invalid scalar counts', async () => {
    for (const input of [
      ascii.replace('0 1 0 1 4 4', '0 2 0 1 4 4'),
      ascii.replaceAll('0 1 0 1 4 4', '0 -2 0 1 4 4'),
      ascii.replace('</Piece>', '</Piece><Piece/>'),
      ascii.replace('-1 0 0', '0 1 0'),
      ascii.replace('Name="bins"', 'TimeStep="1"'),
      ascii.replace('NumberOfTuples="4"', 'NumberOfTuples="3"'),
      ascii.replace('NumberOfComponents="2"', 'NumberOfComponents="0"'),
      ascii.replace('1.5 -2 3e1 NaN', '1.5 -2'),
      ascii.replace('-128 0 1 127', '-128 0 1 128'),
      ascii.replace('9007199254740993', '18446744073709551616'),
    ])
      await expect(open(Buffer.from(input))).rejects.toThrow()
  })
  it('bounds appended spans, decoded lengths, block counts and compressed sizes before allocation', async () => {
    const raw = fixture()
    raw.writeUInt32LE(47, 777)
    await expect(open(raw)).rejects.toThrow('size')
    const text = fixture('grid-compressed.vti').toString()
    await expect(open(Buffer.from(text.replace('offset="128"', 'offset="127"')))).rejects.toThrow(
      'Truncated',
    )
    await expect(open(Buffer.from(text.replace('offset="128"', 'offset="0"')))).rejects.toThrow(
      'range',
    )
    await expect(open(Buffer.from(text.slice(0, -14)))).rejects.toThrow('closing tags')
    await expect(
      open(Buffer.from(text.replace('vtkZLibDataCompressor', 'vtkLZ4DataCompressor'))),
    ).rejects.toThrow('compressor')
    const head = text.indexOf('_AwAA') + 1
    for (const [offset, value, code] of [
      [0, 262145, 'LIMIT_EXCEEDED'],
      [4, 8388609, 'LIMIT_EXCEEDED'],
      [8, 17, 'INVALID_INPUT'],
      [12, 8388609, 'LIMIT_EXCEEDED'],
    ] as const) {
      const table = Buffer.from(text.slice(head, head + 32), 'base64')
      table.writeUInt32LE(value, offset)
      await expect(
        open(Buffer.from(text.slice(0, head) + table.toString('base64') + text.slice(head + 32))),
      ).rejects.toMatchObject({ code })
    }
  })
  it('inflates only intersecting blocks and rejects corrupt members when requested', async () => {
    const bytes = fixture('grid-compressed.vti')
    bytes.write('AAAA', 909)
    const doc = await open(bytes)
    const dataset = await doc.openDataset('point/intensity')
    expect([...(await plane(dataset, 1, crop))]).toEqual(points)
    await expect(plane(dataset)).rejects.toThrow('zlib')
  })
})
