import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { openHdf5FileLayer } from '../src/scientific/formats/hdf5.ts'
import { readHdf5GlobalHeapCollection } from '../src/scientific/formats/hdf5-global-heap.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { delmicReader } from '../src/scientific/readers/delmic.ts'
import { hdf5Reader } from '../src/scientific/readers/hdf5.ts'
import { hspyReader } from '../src/scientific/readers/hspy.ts'
import { ncemEmdReader } from '../src/scientific/readers/ncem-emd.ts'
import { MemorySource } from '../src/source.ts'

const collect = async <T>(stream: AsyncIterable<T>) => {
  const blocks: T[] = []
  for await (const b of stream) blocks.push(b)
  return blocks
}
const bytes = (name: string) => readFileSync(`tests/fixtures/scientific-containers/${name}`)
const context = (name: string, data = bytes(name)) => ({
  primary: { name, id: 'measurement', source: new MemorySource(data) },
})
const open = () =>
  new ScientificReaderRegistry([hdf5Reader, delmicReader]).open(context('odemis.h5'))

describe('Delmic Odemis HDF5', () => {
  it('selects the measurement ahead of the survey and transposes a calibrated time by wavelength crop', async () => {
    const doc = await open()
    expect(doc.reader.id).toBe('purejsimage/delmic')
    expect(doc.datasets.map((d) => d.id)).toEqual([
      '/Acquisition1',
      '/Acquisition6',
      '/Acquisition2',
    ])
    const d = await doc.openDataset('/Acquisition1')
    expect(d.descriptor.axes).toMatchObject([
      {
        id: 'wavelength',
        unit: 'm',
        coordinates: { type: 'lookup', values: [4e-7, 5e-7, 5.5e-7, 7.5e-7] },
      },
      { id: 'time', unit: 's' },
      { id: 'x' },
      { id: 'y' },
    ])
    const result: number[] = []
    for await (const b of d.readPlane({
      displayAxes: ['wavelength', 'time'],
      fixedIndices: [
        { axisId: 'x', index: 1 },
        { axisId: 'y', index: 0 },
      ],
      x: 1,
      y: 1,
      width: 3,
      height: 2,
    })) {
      const view = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength)
      for (let i = 0; i < view.byteLength; i += 4) result.push(view.getUint32(i))
    }
    expect(result).toEqual([17, 29, 41, 21, 33, 45])
    await doc.close?.()
  })
  it('reads series windows without treating singleton dimensions as frames', async () => {
    const doc = await open()
    const d = await doc.openDataset('/Acquisition6')
    if (!d.readSeries) throw new Error('Expected a time series')
    const blocks = await collect(
      d.readSeries({ axisId: 'time', fixedIndices: [], start: 2, length: 2 }),
    )
    expect(blocks.map((b) => [b.start, ...b.data])).toEqual([[2, 0, 0, 0, 2, 0, 0, 0, 3]])
    await expect(
      collect(
        d.readSeries({
          axisId: 'time',
          fixedIndices: [],
          start: 2,
          length: 2,
          signal: AbortSignal.abort(new Error('cancelled')),
        }),
      ),
    ).rejects.toThrow('cancelled')
    await doc.close?.()
  })
  it('indexes shuffled detector images by X ascending and Y descending', async () => {
    const doc = await open()
    const d = await doc.openDataset('/Acquisition2')
    expect(d.descriptor.axes.map((a) => a.id)).toEqual(['angle-a', 'angle-b', 'x', 'y'])
    const result: number[] = []
    for (let y = 0; y < 2; y++)
      for (let x = 0; x < 2; x++) {
        for await (const b of d.readPlane({
          displayAxes: ['angle-a', 'angle-b'],
          fixedIndices: [
            { axisId: 'x', index: x },
            { axisId: 'y', index: y },
          ],
          x: 1,
          y: 1,
          width: 2,
          height: 1,
        }))
          result.push(...b.data)
      }
    expect(result).toEqual([0, 24, 0, 25, 0, 4, 0, 5, 0, 14, 0, 15, 0, 34, 0, 35])
    await doc.close?.()
  })
  it('rejects missing scale units and duplicate scan positions', async () => {
    const data = bytes('odemis.h5')
    const unit = data.indexOf('UNIT')
    expect(unit).toBeGreaterThan(0)
    data.write('TEST', unit)
    await expect(delmicReader.open(context('odemis.h5', data))).rejects.toThrow(
      'Expected Delmic coordinates',
    )
    const scan = bytes('odemis.h5')
    const x = Buffer.alloc(8)
    x.writeDoubleLE(1.25)
    const offset = scan.indexOf(x)
    expect(offset).toBeGreaterThan(0)
    scan.writeDoubleLE(0, offset)
    await expect(delmicReader.open(context('odemis.h5', scan))).rejects.toThrow(
      'Duplicate position',
    )
  })
  it('leaves unrelated HDF5 documents to the generic reader', async () => {
    const other = context('spectrum.h5', bytes('legacy.hspy'))
    expect(await delmicReader.probe(other)).toMatchObject({ confidence: 0 })
    await expect(delmicReader.open(other)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })
})

describe('HDF5 compatibility', () => {
  it('treats a short aligned tail as implicit free space but rejects an overlong object', async () => {
    const data = bytes('legacy.hspy')
    const offset = data.indexOf('GCOL')
    expect(offset).toBeGreaterThan(0)
    const object = offset + 16
    const size = Number(data.readBigUInt64LE(object + 8))
    const length = 32 + Math.ceil(size / 8) * 8 + 8
    data.writeBigUInt64LE(BigInt(length), offset + 8)
    const layer = await openHdf5FileLayer(new MemorySource(data))
    const heap = await readHdf5GlobalHeapCollection(layer, BigInt(offset))
    expect(heap.objects.size).toBe(1)
    data.writeBigUInt64LE(BigInt(length), object + 8)
    const malformed = await openHdf5FileLayer(new MemorySource(data))
    await expect(readHdf5GlobalHeapCollection(malformed, BigInt(offset))).rejects.toThrow(
      'exceeds its collection',
    )
  })
  it('requires the legacy parameter groups for unversioned HyperSpy', async () => {
    const data = bytes('legacy.hspy')
    const offset = data.indexOf('mapped_parameters')
    expect(offset).toBeGreaterThan(0)
    data.write('missed_parameters', offset)
    await expect(hspyReader.open(context('legacy.hspy', data))).rejects.toThrow('legacy HyperSpy')
  })
  it('recognizes legacy HyperSpy spectrum metadata and permits offset reads', async () => {
    const doc = await hspyReader.open(context('legacy.hspy'))
    const d = await doc.openDataset('edge')
    expect(d.descriptor.axes[0]).toMatchObject({
      unit: 'eV',
      coordinates: { origin: 12, step: 0.125 },
    })
    if (!d.readSeries) throw new Error('Missing legacy series')
    const blocks = await collect(
      d.readSeries({ axisId: 'axis0', fixedIndices: [], start: 1, length: 2 }),
    )
    expect(blocks.map((b) => new DataView(b.data.buffer, b.data.byteOffset).getFloat64(0))).toEqual(
      [4],
    )
    await doc.close?.()
  })
  it('keeps exact signed int64 data with a scalar axis extent under a custom NCEM root', async () => {
    const doc = await new ScientificReaderRegistry([ncemEmdReader, hdf5Reader]).open(
      context('scalar-axis.emd'),
    )
    const d = await doc.openDataset('/experiment/scan')
    expect(d.descriptor.axes[0]).toMatchObject({ coordinates: { type: 'index' }, length: 3 })
    expect(d.descriptor.axes[0]?.calibration).toBeUndefined()
    if (!d.readSeries) throw new Error('Missing NCEM series')
    const blocks = await collect(d.readSeries({ axisId: 'dim1', fixedIndices: [], length: 1 }))
    expect(
      blocks.map((b) => new DataView(b.data.buffer, b.data.byteOffset).getBigInt64(0)),
    ).toEqual([2n ** 60n + 1n])
    await doc.close?.()
  })
})
