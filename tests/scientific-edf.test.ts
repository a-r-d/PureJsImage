import { readFileSync } from 'node:fs'
import { deflateSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { rasterBlockToNumericTile } from '../src/scientific/numeric-tile.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { edfReader } from '../src/scientific/readers/edf.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = () => readFileSync('tests/fixtures/scientific-containers/frames.edf')
const registry = new ScientificReaderRegistry([edfReader])
const open = (source: ImageSource) =>
  registry.open({ primary: { id: 'detector', name: 'untitled.bin', source } })
const read = (data: Uint8Array) => open(new MemorySource(data))

const header = (fields: string) =>
  Buffer.from(`${(`{\r\nHeaderID = EH:000001:000000:000000 ;\r\n${fields}`).padEnd(510, ' ')}}\n`)
const onePixel = (type: string, bytes: string, fields = '') =>
  Buffer.concat([
    header(`ByteOrder=LowByteFirst;DataType=${type};Dim_1=1;Dim_2=1;${fields}`),
    Buffer.from(bytes, 'hex'),
  ])

const values = async (dataset: ScientificDataset, x = 0, y = 0, signal?: AbortSignal) => {
  const samples: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    x,
    y,
    ...(signal ? { signal } : {}),
  })) {
    const tile = rasterBlockToNumericTile(block)
    for (const value of tile.data) samples.push(Number(value))
    tile.release()
  }
  return samples
}

describe('ESRF EDF', () => {
  it('inflates sized zlib and gzip frames with checked extents', async () => {
    for (const [method, encode] of [
      ['ZCompression', deflateSync],
      ['GzipCompression', gzipSync],
    ] as const) {
      const body = encode(Buffer.from([7, 1]))
      const fields = `Compression=${method};Size=512;`
      const padded = Buffer.alloc(512, 32)
      padded.set(body)
      const doc = await read(onePixel('UnsignedShort', padded.toString('hex'), fields))
      expect(await values(await doc.openDataset('frame/0'))).toEqual([263])
      padded[0] = 0
      await expect(
        read(onePixel('UnsignedShort', padded.toString('hex'), fields)),
      ).rejects.toThrow()
    }
  })
  it('indexes consecutive frames independently across changes of geometry, byte order and sample type', async () => {
    const doc = await read(fixture())
    expect(doc.metadata.frameCount).toBe(2)
    expect(doc.datasets.map(({ id, name }) => [id, name])).toEqual([
      ['frame/0', '1.Image.Psd'],
      ['frame/1', 'EH:000002:000000:000000'],
    ])
    const first = await doc.openDataset('frame/0')
    expect(first.descriptor).toMatchObject({
      sampleType: 'uint16',
      axes: [
        {
          id: 'x',
          length: 3,
          unit: 'm',
          coordinates: { type: 'linear', origin: 0, step: 0.000172 },
          calibration: { locator: 'PSize_1', resourceId: 'detector' },
        },
        {
          id: 'y',
          length: 2,
          unit: 'm',
          coordinates: { type: 'linear', origin: 0, step: 0.000184 },
        },
      ],
      metadata: { edf: { headerOffset: 0, dataOffset: 512, binaryBytes: 512, payloadBytes: 12 } },
    })
    const last = await doc.openDataset('frame/1')
    expect(last.descriptor).toMatchObject({
      sampleType: 'float32',
      axes: [
        { id: 'x', length: 2, coordinates: { type: 'index' } },
        { id: 'y', length: 3, coordinates: { type: 'index' } },
      ],
      metadata: {
        edf: {
          headerOffset: 1024,
          dataOffset: 2048,
          binaryBytes: 24,
          header: { Title: 'sample=reference' },
        },
      },
    })
    expect(await values(last)).toEqual([-1.25, 2.5, -3.75, 4.5, -5.75, 6.25])
    expect(await values(first)).toEqual([1, 2, 3, 4, 5, 6])
    await expect(doc.openDataset('frame/2')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('skips all samples when opening and requests only the selected spans of the final frame', async () => {
    const data = fixture()
    const reads: number[][] = []
    const scratch = new Uint8Array(512)
    const doc = await open({
      size: data.length,
      async read(start, length) {
        reads.push([start, length])
        scratch.fill(0)
        scratch.set(data.subarray(start, start + length))
        return scratch.subarray(0, length)
      },
    })
    expect(
      reads.every(
        ([start = 0, length = 0]) =>
          start + length <= 512 || (start >= 524 && start + length <= 2048),
      ),
    ).toBe(true)
    reads.length = 0
    const last = await doc.openDataset('frame/1')
    expect(await values(last, 1, 1)).toEqual([4.5, 6.25])
    expect(reads).toEqual([
      [2060, 4],
      [2068, 4],
    ])
    await expect(values(last, 2)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(values(last, 0, 0, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toHaveLength(2)
  })

  it.each([
    ['UnsignedByte', 'uint8', 'ff', 255],
    ['SignedByte', 'int8', 'fe', -2],
    ['UnsignedShort', 'uint16', '3412', 4660],
    ['SignedShort', 'int16', '00c0', -16384],
    ['UnsignedInteger', 'uint32', 'feffffff', 4294967294],
    ['SignedInteger', 'int32', '01000080', -2147483647],
    ['UnsignedLong', 'uint32', 'feffffff', 4294967294],
    ['SignedLong', 'int32', '01000080', -2147483647],
    ['FLOAT', 'float32', '0000c03f', 1.5],
    ['DoubleValue', 'float64', '00000000000004c0', -2.5],
  ] as const)(
    'preserves %s samples across unaligned adjacent headers',
    async (type, expected, hex, value) => {
      const data = Buffer.concat([
        onePixel('UnsignedByte', '00'),
        onePixel(type, hex, `Size=${hex.length / 2};DATE (scan begin)=test;`),
      ])
      const last = await (await read(data)).openDataset('frame/1')
      expect(last.descriptor.sampleType).toBe(expected)
      expect(await values(last)).toEqual([value])
    },
  )

  it('retains indexed CIF fields and detector unit names without accepting multiline fields', async () => {
    const fields = '_array_element_size[2]=5.1679e-05 m;Detector gain (ADU/count)=3.50;'
    const image = await (await read(onePixel('UnsignedShort', '3412', fields))).openDataset(
      'frame/0',
    )
    expect(image.descriptor.metadata?.edf).toMatchObject({
      header: { '_array_element_size[2]': '5.1679e-05 m', 'Detector gain (ADU/count)': '3.50' },
    })
    expect(await values(image)).toEqual([0x1234])
    await expect(read(onePixel('UnsignedShort', '3412', 'Bad[1]=a\nDim_1=2;'))).rejects.toThrow(
      'Invalid detector header field',
    )
  })

  it('accepts stale EDF sizes from a standalone split only when Size and EOF agree', async () => {
    const split = onePixel(
      'FloatValue',
      '0000c03f',
      'Size=4;EDF_DataBlockID=1.Image.Error;EDF_HeaderSize=8192;EDF_BinarySize=512;',
    )
    const image = await (await read(split)).openDataset('frame/0')
    expect(image.descriptor.metadata?.edf).toMatchObject({
      headerBytes: 512,
      binaryBytes: 4,
      header: { EDF_HeaderSize: '8192', EDF_BinarySize: '512' },
    })
    expect(await values(image)).toEqual([1.5])
    await expect(read(Buffer.concat([split, onePixel('SignedByte', 'ff')]))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('rejects malformed sizes, padding and truncated final frames without hiding them', async () => {
    const data = fixture()
    const badPadding = fixture()
    badPadding[1001] = 55
    for (const malformed of [
      data.subarray(0, -1),
      data.subarray(0, 1260),
      badPadding,
      onePixel('SignedShort', '0100', 'Size=1;'),
      onePixel('FloatValue', '00000000', 'EDF_HeaderSize=1024;'),
      onePixel('FloatValue', '00000000', 'EDF_BinarySize=7;'),
      onePixel('FloatValue', '00000000', 'size=4;Size=8;'),
      onePixel('SignedByte', 'ff', 'Dim_2=2;'),
      onePixel('UnsignedByte', '00', 'SaxsDataVersion=2.40;PSize_1=NaN;'),
    ])
      await expect(read(malformed)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('rejects unsupported frame encodings and unrelated files sharing the EDF extension', async () => {
    for (const unsupported of [
      onePixel('Complex', '0102'),
      onePixel('SignedLong', '0000000000000000', 'Size=8;'),
      onePixel('SignedByte', 'ff', 'Compression=ZCompression;'),
      onePixel('SignedByte', 'ff', 'Dim_3=2;'),
      onePixel('SignedByte', 'ff', 'EDF_BinaryFileName=raw.bin;'),
    ])
      await expect(read(unsupported)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    const source = new MemorySource(Buffer.from('0       patient record'))
    await expect(
      registry.open({ primary: { id: 'other', name: 'other.edf', source } }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
  })

  it('bounds header scanning and validates pixel arithmetic before reading data', async () => {
    const hugeHeader = Buffer.from('{\nHeaderID=1;'.padEnd(262656, ' '))
    const overflow = header(
      'ByteOrder=LowByteFirst;DataType=Float;Dim_1=4294967296;Dim_2=4294967296;',
    )
    for (const data of [hugeHeader, overflow])
      await expect(read(data)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})
