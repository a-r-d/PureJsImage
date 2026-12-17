import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { lifReader } from '../src/scientific/readers/lif.ts'
import { MemorySource } from '../src/source.ts'

const open = (bytes: Uint8Array) =>
  lifReader.open({ primary: { id: 'data', name: 'image.lif', source: new MemorySource(bytes) } })

const planes = async (
  dataset: ScientificDataset,
  fixed: Record<string, number> = {},
  region: Partial<ScientificPlaneReadRequest> = {},
) => {
  const values: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: Object.entries(fixed).map(([axisId, index]) => ({ axisId, index })),
    ...region,
  })) {
    values.push(...block.data)
    block.release?.()
  }
  return new DataView(Uint8Array.from(values).buffer)
}

// A two-by-two v1 file. Its 32-bit memory size and unaligned channel starts
// exercise a different container path from the independent v2 fixture.
const lif = (channels: string, dx: number, dy: number, data: Uint8Array) => {
  const xml = Buffer.from(
    `<LMSDataContainerHeader Version="1"><Element Name="Scan"><Data><Image>
     <ImageDescription><Channels>${channels}</Channels><Dimensions>
      <DimensionDescription DimID="1" NumberOfElements="2" BytesInc="${dx}"/>
      <DimensionDescription DimID="2" NumberOfElements="2" BytesInc="${dy}"/>
     </Dimensions></ImageDescription></Image></Data><Memory MemoryBlockID="M" Size="${data.length}"/>
     </Element></LMSDataContainerHeader>`,
    'utf16le',
  )
  const header = Buffer.alloc(13)
  header.writeUInt32LE(112, 0)
  header.writeUInt32LE(xml.length + 5, 4)
  header[8] = 42
  header.writeUInt32LE(xml.length / 2, 9)
  const memory = Buffer.alloc(20)
  memory.writeUInt32LE(112, 0)
  memory.writeUInt32LE(12, 4)
  memory[8] = 42
  memory.writeUInt32LE(data.length, 9)
  memory[13] = 42
  memory.writeUInt32LE(1, 14)
  memory.write('M', 18, 'utf16le')
  return Buffer.concat([header, xml, memory, data])
}
const channel = (offset: number, bits = 8, type = 0, extra = '') =>
  `<ChannelDescription DataType="${type}" Resolution="${bits}" BytesInc="${offset}" ${extra}/>`

describe('Leica LIF channel storage', () => {
  it('selects XML-ordered detectors from padded float32 pixels without reading other rows', async () => {
    const bytes = readFileSync('tests/fixtures/scientific-containers/channels.lif')
    const source = new MemorySource(bytes)
    const reads: number[][] = []
    const doc = await lifReader.open({
      primary: {
        id: 'scan',
        source: {
          size: source.size,
          async read(offset, length, options) {
            reads.push([offset, length])
            return source.read(offset, length, options)
          },
        },
      },
    })
    const data = await doc.openDataset('Scan')
    expect(data.descriptor.sampleType).toBe('float32')
    expect(data.descriptor.axes[2]).toMatchObject({
      id: 'z',
      coordinates: { type: 'linear', origin: 2, step: -4 },
    })
    expect(data.descriptor.axes[3]?.entries?.map((c) => [c.name, c.unit])).toEqual([
      ['A', 'V'],
      ['B', 'V'],
      ['C', 'V'],
    ])
    reads.length = 0
    const cropped = await planes(data, { z: 1, channel: 2 }, { x: 1, y: 1, width: 2, height: 1 })
    expect([cropped.getFloat32(0), cropped.getFloat32(4)]).toEqual([111.25, 112.25])
    expect(reads).toEqual([[bytes.length - 212 + 106 + 50 + 16 + 12, 20]])
    expect((await planes(data, { z: 0, channel: 0 })).getFloat32(0)).toBe(-0.5)
    expect((await planes(data, { z: 0, channel: 1 })).getFloat32(12)).toBe(10.125)
    await expect(planes(data, { z: 1, channel: 3 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    const signal = AbortSignal.abort(new Error('stopped'))
    await expect(planes(data, { z: 1, channel: 1 }, { signal })).rejects.toThrow('stopped')
  })
  it('returns each mixed detector in native precision from a 15-byte interleaved pixel', async () => {
    const channels =
      channel(0) +
      channel(1, 12) +
      channel(3, 32) +
      channel(7, 64, 1, 'NameOfMeasuredQuantity="Lifetime" Unit="ns"')
    const values = Buffer.alloc(60)
    for (let i = 0; i < 4; i++) {
      const start = i * 15
      values[start] = i
      values.writeUInt16LE(3500 + i, start + 1)
      values.writeUInt32LE(0x80000001 + i, start + 3)
      values.writeDoubleLE(1 + Number.EPSILON * (i + 1), start + 7)
    }
    const doc = await open(lif(channels, 15, 30, values))
    expect(doc.datasets.map((d) => [d.id, d.descriptor.sampleType])).toEqual([
      ['M/channel/0', 'uint8'],
      ['M/channel/1', 'uint16'],
      ['M/channel/2', 'uint32'],
      ['M/channel/3', 'float64'],
    ])
    const pixel = async (index: number) =>
      planes(await doc.openDataset(`M/channel/${index}`), {}, { x: 1, y: 1, width: 1, height: 1 })
    expect((await pixel(0)).getUint8(0)).toBe(3)
    expect((await pixel(1)).getUint16(0)).toBe(3503)
    expect((await pixel(2)).getUint32(0)).toBe(0x80000004)
    expect((await pixel(3)).getFloat64(0)).toBe(1 + 4 * Number.EPSILON)
    expect(doc.datasets[3]?.descriptor.metadata?.channels).toMatchObject([
      { name: 'Lifetime', unit: 'ns', index: 3 },
    ])
  })
  it('keeps planar detectors with unequal significant bits on the same channel axis', async () => {
    const values = Buffer.alloc(32)
    for (const offset of [0, 10, 24])
      for (let i = 0; i < 4; i++) values.writeUInt16LE(100 * offset + i, offset + i * 2)
    const doc = await open(lif(channel(24, 16) + channel(0, 10) + channel(10, 12), 2, 4, values))
    const data = await doc.openDataset('M')
    expect(data.descriptor.metadata?.channels).toMatchObject([
      { bits: 16 },
      { bits: 10 },
      { bits: 12 },
    ])
    expect((await planes(data, { channel: 0 })).getUint16(6)).toBe(2403)
    expect((await planes(data, { channel: 2 })).getUint16(4)).toBe(1002)
  })
  it('separates an interleaved triplet and a fourth planar channel', async () => {
    const channels = channel(2) + channel(0) + channel(1) + channel(12)
    const values = Uint8Array.of(
      1,
      5,
      9,
      2,
      6,
      10,
      3,
      7,
      11,
      4,
      8,
      12,
      13,
      0,
      0,
      14,
      0,
      0,
      15,
      0,
      0,
      16,
    )
    const doc = await open(lif(channels, 3, 6, values))
    const data = await doc.openDataset('M')
    expect((await planes(data, { channel: 0 })).getUint32(0)).toBe(0x090a0b0c)
    expect((await planes(data, { channel: 3 })).getUint32(0)).toBe(0x0d0e0f10)
  })
  it('reads reverse-order row channels and skips padding', async () => {
    const doc = await open(
      lif(channel(2) + channel(0), 1, 5, Uint8Array.of(7, 8, 1, 2, 255, 9, 10, 3, 4)),
    )
    const data = await doc.openDataset('M')
    expect((await planes(data, { channel: 0 })).getUint32(0)).toBe(0x01020304)
    expect((await planes(data, { channel: 1 })).getUint32(0)).toBe(0x0708090a)
  })
  it.each([channel(0, 16, 1), channel(0, 24), channel(0, 8, 2), channel(0, 8, 0, 'BitInc="1"')])(
    'rejects unsupported storage %s',
    async (channels) => {
      await expect(open(lif(channels, 2, 4, new Uint8Array(8)))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    },
  )
  it.each([
    [channel(0, 16) + channel(1), 3, 6, 12],
    [channel(0) + channel(1) + channel(3), 3, 6, 13],
    [channel(0) + channel(4) + channel(9), 1, 2, 12],
    [channel(0) + channel(1), 2, 3, 8],
  ] as const)(
    'rejects overlapping channels, rows or truncated data %s',
    async (channels, dx, dy, size) => {
      await expect(open(lif(channels, dx, dy, new Uint8Array(size)))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    },
  )
})
