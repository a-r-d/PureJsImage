import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { nd2Reader } from '../src/scientific/readers/nd2.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = (name = 'lossless') =>
  readFileSync(`tests/fixtures/scientific-containers/${name}.nd2`)
const open = (source: ImageSource) => nd2Reader.open({ primary: { id: 'nd2', source } })
const read = async (
  dataset: ScientificDataset,
  fixed: Record<string, number>,
  signal?: AbortSignal,
) => {
  const result: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: Object.entries(fixed).map(([axisId, index]) => ({ axisId, index })),
    x: 1,
    width: 2,
    height: 2,
    ...(signal ? { signal } : {}),
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let i = 0; i < block.width * block.height; i++)
      result.push(block.format.sampleType === 'uint16' ? view.getUint16(i * 2) : view.getUint8(i))
    block.release?.()
  }
  return result
}
const setField = (data: Buffer, key: string, value: number) => {
  const name = Buffer.from(`${key}\0`, 'utf16le')
  const pos = data.indexOf(name)
  expect(pos).toBeGreaterThan(0)
  data.writeUInt32LE(value, pos + name.length)
}

describe('Nikon ND2', () => {
  it('uses the selected zlib stream for padded rows and preserves measured acquisition starts', async () => {
    const file = fixture()
    const reads: number[] = []
    const doc = await open({
      size: file.length,
      async read(offset, length) {
        reads.push(offset)
        return file.subarray(offset, offset + length)
      },
    })
    const dataset = await doc.openDataset('image')
    expect(dataset.descriptor.axes).toMatchObject([
      { id: 'x', unit: 'µm', coordinates: { step: 0.125 } },
      { id: 'y', unit: 'µm', coordinates: { step: 0.125 } },
      { id: 'z', length: 2, kind: 'space', unit: 'µm', coordinates: { origin: 0, step: -0.5 } },
      {
        id: 'time',
        length: 2,
        kind: 'time',
        unit: 'ms',
        coordinates: { type: 'lookup', values: [1.5, 22.75] },
      },
    ])
    const payload = (n: number) => {
      const key = `ImageDataSeq|${n}!`
      return file.indexOf(key) + key.length + 8
    }
    const offsets = [0, 1, 2, 3].map(payload)
    const streams = () => reads.filter((offset) => offsets.includes(offset))
    expect(streams()).toEqual([])
    expect(await read(dataset, { time: 1, z: 0 })).toEqual([201, 202, 204, 205])
    expect(await read(dataset, { time: 1, z: 0 })).toEqual([201, 202, 204, 205])
    expect(streams()).toEqual([payload(2)])
    expect(await read(dataset, { time: 0, z: 1 })).toEqual([101, 102, 104, 105])
    expect(streams()).toEqual([payload(2), payload(1)])
    await doc.close?.()
    await expect(read(dataset, { time: 0, z: 1 })).rejects.toThrow(/closed/)
  })

  it('reads enabled 2.1 XML acquisition periods and interleaved channels at each position', async () => {
    const doc = await open(new MemorySource(fixture('positions')))
    const dataset = await doc.openDataset('image')
    expect(dataset.descriptor.axes).toMatchObject([
      { id: 'x', unit: 'µm', coordinates: { step: 0.3 } },
      { id: 'y', unit: 'µm', coordinates: { step: 0.3 } },
      { id: 'channel', length: 2 },
      { id: 'position', length: 2 },
      { id: 'time', length: 2, coordinates: { type: 'index' } },
    ])
    expect(await read(dataset, { time: 1, position: 0, channel: 1 })).toEqual([43, 45, 49, 51])
    expect(await read(dataset, { time: 0, position: 1, channel: 0 })).toEqual([22, 24, 28, 30])
  })

  it('uses frame indices when acquisition loops disagree with the stored count', async () => {
    const data = fixture()
    setField(data, 'uiCount', 3)
    const doc = await open(new MemorySource(data))
    const dataset = await doc.openDataset('image')
    expect(dataset.descriptor.axes[2]).toMatchObject({ id: 'frame', length: 4 })
    expect(await read(dataset, { frame: 3 })).toEqual([301, 302, 304, 305])
    await doc.close?.()
  })

  it('uses a nominal period when the cached timestamps are incomplete or not monotonic', async () => {
    const data = fixture()
    const key = 'CustomData|AcqTimesCache!'
    data.writeDoubleLE(0, data.indexOf(key) + key.length + 16)
    const doc = await open(new MemorySource(data))
    expect(doc.datasets[0]?.descriptor.axes[3]).toMatchObject({
      id: 'time',
      unit: 'ms',
      coordinates: { type: 'linear', origin: 0, step: 20 },
    })
    await doc.close?.()
  })

  it('checks uncompressed frame sizes against the chunk when a map repeats its position', async () => {
    const data = fixture('positions')
    for (const key of ['ImageDataSeq|1!', 'ImageCalibration|0!']) {
      const record = data.lastIndexOf(key) + key.length
      data.writeBigUInt64LE(data.readBigUInt64LE(record), record + 8)
    }
    const doc = await open(new MemorySource(data))
    const dataset = await doc.openDataset('image')
    expect(await read(dataset, { time: 0, position: 1, channel: 0 })).toEqual([22, 24, 28, 30])
    data.writeBigUInt64LE(19n, data.indexOf('ImageDataSeq|1!') - 8)
    const malformed = await open(new MemorySource(data))
    await expect(
      read(await malformed.openDataset('image'), { time: 0, position: 1, channel: 0 }),
    ).rejects.toThrow(/size mismatch/)
  })

  it('rejects lossy compression and limits decoded frame storage before reading pixels', async () => {
    const lossy = fixture()
    setField(lossy, 'eCompression', 1)
    await expect(open(new MemorySource(lossy))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    const huge = fixture()
    setField(huge, 'uiWidthBytes', 64 * 1024 * 1024)
    await expect(open(new MemorySource(huge))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it('validates CLx list boundaries and zlib output lengths', async () => {
    const badList = fixture()
    const tag = Buffer.from('SLxExperiment\0', 'utf16le')
    badList.writeBigUInt64LE(4000000n, badList.indexOf(tag) + tag.length + 4)
    await expect(open(new MemorySource(badList))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const wrongShape = fixture()
    setField(wrongShape, 'uiWidthBytes', 10)
    const doc = await open(new MemorySource(wrongShape))
    await expect(read(await doc.openDataset('image'), { z: 0, time: 0 })).rejects.toThrow(/shorter/)
    await doc.close?.()
  })

  it('rejects corrupt compression only when reading the affected frame', async () => {
    const data = fixture()
    const key = 'ImageDataSeq|1!'
    data[data.indexOf(key) + key.length + 8] = 0
    const doc = await open(new MemorySource(data))
    const dataset = await doc.openDataset('image')
    expect(await read(dataset, { time: 0, z: 0 })).toEqual([1, 2, 4, 5])
    await expect(read(dataset, { time: 0, z: 1 })).rejects.toThrow(/zlib/)
    await expect(read(dataset, { time: 0, z: 0 }, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    await doc.close?.()
  })
})
