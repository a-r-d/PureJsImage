import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { createNetcdf4Reader, netcdf4Reader } from '../src/scientific/readers/netcdf4.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { MemorySource } from '../src/source.ts'

const bytes = (name = 'packed.nc') => readFileSync(`tests/fixtures/scientific-containers/${name}`)
const context = (data = bytes()) => ({
  primary: { id: 'weather', name: 'weather.nc', source: new MemorySource(data) },
})
const decoded = createNetcdf4Reader({ decodeCF: true })
const row = {
  axisId: 'axis2',
  fixedIndices: [
    { axisId: 'axis0', index: 0 },
    { axisId: 'axis1', index: 0 },
  ],
} as const

const values = async (blocks: AsyncIterable<{ data: Uint8Array }>) => {
  const output: number[] = []
  for await (const { data } of blocks) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    for (let i = 0; i < data.length; i += 8) output.push(view.getFloat64(i))
  }
  return output
}

describe('NetCDF-4 CF variables', () => {
  it('keeps packed samples and dimension indices by default', async () => {
    expect(createNetcdf4Reader()).toBe(netcdf4Reader)
    const doc = await netcdf4Reader.open(context())
    const air = await doc.openDataset('/air')
    expect(air.descriptor.sampleType).toBe('int16')
    expect(air.descriptor.axes.map((a) => a.coordinates.type)).toEqual(['index', 'index', 'index'])
    if (!air.readSeries) throw new Error('Expected a series')
    const samples: number[] = []
    for await (const { data } of air.readSeries(row)) {
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
      for (let i = 0; i < data.length; i += 2) samples.push(view.getInt16(i))
    }
    expect(samples).toEqual([-1000, -32768, -999])
    await doc.close?.()
  })
  it('maps equal-length scales by dimension ID in variable order, including descending and irregular scales', async () => {
    const doc = await new ScientificReaderRegistry([decoded]).open(context())
    const air = await doc.openDataset('/air')
    expect(air.descriptor).toMatchObject({
      axes: [
        {
          id: 'axis0',
          name: 'time',
          kind: 'time',
          unit: 'hours since 2000-01-01',
          coordinates: { type: 'linear', origin: 6, step: 6 },
        },
        {
          id: 'axis1',
          name: 'lat',
          kind: 'space',
          unit: 'degrees_north',
          coordinates: { type: 'lookup', values: [55, 45, 23] },
          calibration: { kind: 'embedded', resourceId: 'weather', locator: '/lat' },
        },
        {
          id: 'axis2',
          name: 'lon',
          kind: 'space',
          unit: 'degrees_east',
          coordinates: { type: 'linear', origin: 80, step: 1.25 },
        },
      ],
      sampleType: 'float64',
      noDataValue: NaN,
      components: [{ unit: 'K' }],
      metadata: { cf: { storedSampleType: 'int16', scale_factor: 0.5, add_offset: 273.15 } },
    })
    await doc.close?.()
  })
  it('masks fill and multiple missing values before scaling planes and selected series', async () => {
    const doc = await decoded.open(context())
    const air = await doc.openDataset('/air')
    if (!air.readSeries) throw new Error('Expected a series')
    const samples = await values(air.readSeries(row))
    expect(samples[0]).toBeCloseTo(-226.85)
    expect(samples.slice(1)).toEqual([NaN, NaN])
    expect(
      await values(
        air.readSeries({
          ...row,
          start: 1,
          length: 2,
          fixedIndices: [
            { axisId: 'axis0', index: 1 },
            { axisId: 'axis1', index: 1 },
          ],
        }),
      ),
    ).toEqual([NaN, 278.65])
    const plane = air.readPlane({
      displayAxes: ['axis1', 'axis2'],
      fixedIndices: [{ axisId: 'axis0', index: 0 }],
      x: 1,
      width: 2,
      height: 3,
    })
    const output: number[] = []
    for await (const block of plane) {
      expect(block.stride).toBe(block.width * 8)
      expect(block.format.sampleType).toBe('float64')
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let i = 0; i < block.data.length; i += 8) output.push(view.getFloat64(i))
    }
    expect(output).toEqual([273.15, 274.65, 273.65, 275.15, 274.15, 275.65])
    await doc.close?.()
  })
  it('reads just the selected four packed bytes for two adjacent decoded samples', async () => {
    const data = bytes()
    const input = context(data)
    const doc = await decoded.open(input)
    const air = await doc.openDataset('/air')
    if (!air.readSeries) throw new Error('Expected a series')
    const read = vi.spyOn(input.primary.source, 'read')
    const selected = air.readSeries({
      axisId: 'axis2',
      start: 1,
      length: 2,
      fixedIndices: [
        { axisId: 'axis0', index: 1 },
        { axisId: 'axis1', index: 1 },
      ],
    })
    expect(await values(selected)).toEqual([NaN, 278.65])
    const start = data.indexOf(Buffer.from([24, 252, 0, 128, 25, 252]))
    expect(start).toBeGreaterThan(0)
    expect(read.mock.calls.map(([offset, length]) => [offset, length])).toEqual([
      [start + 13 * 2, 4],
    ])
    await doc.close?.()
  })
  it('keeps both valid_range endpoints and masks out-of-range values', async () => {
    const doc = await decoded.open(context())
    const quality = await doc.openDataset('/quality')
    expect(
      await values(quality.readPlane({ displayAxes: ['axis1', 'axis0'], fixedIndices: [] })),
    ).toEqual([NaN, -100, 0, 1, 2, 3, 4, 100, NaN])
    await doc.close?.()
  })
  it('applies separate validity bounds in the packed domain and unpacks coordinate variables', async () => {
    const doc = await decoded.open(context())
    const quality = await doc.openDataset('/quality_bounds')
    expect(
      await values(quality.readPlane({ displayAxes: ['axis1', 'axis0'], fixedIndices: [] })),
    ).toEqual([NaN, -50, 0, 0.5, 1, 1.5, 2, 50, NaN])
    const longitude = await doc.openDataset('/lon')
    if (!longitude.readSeries) throw new Error('Expected longitude series')
    expect(await values(longitude.readSeries({ axisId: 'axis0', fixedIndices: [] }))).toEqual([
      80, 81.25, 82.5,
    ])
    await doc.close?.()
  })
  it('distinguishes raw and CF tile cache identities for the same source and variable', async () => {
    const input = context()
    const raw = await netcdf4Reader.open(input)
    const cf = await decoded.open(input)
    expect(raw.datasets[0]?.id).toEqual(cf.datasets[0]?.id)
    expect(raw.datasets[0]?.identity).not.toEqual(cf.datasets[0]?.identity)
    await raw.close?.()
    await cf.close?.()
  })
  it('leaves axes as indices for dimension placeholders without coordinate variables', async () => {
    const doc = await decoded.open(context(bytes('climate.nc')))
    expect(doc.datasets.map((entry) => entry.id)).toEqual(['/temp'])
    const temp = await doc.openDataset('/temp')
    expect(temp.descriptor.sampleType).toBe('uint16')
    expect(temp.descriptor.axes.map((axis) => axis.coordinates.type)).toEqual(['index', 'index'])
    await doc.close?.()
  })
  it('bounds coordinate reads and rejects nonmonotonic coordinates', async () => {
    expect(() => createNetcdf4Reader({ decodeCF: true, maxCoordinateValues: 0 })).toThrow()
    await expect(
      createNetcdf4Reader({ decodeCF: true, maxCoordinateValues: 7 }).open(context()),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const sample = bytes()
    const coords = Buffer.alloc(24)
    coords.writeDoubleLE(55, 0)
    coords.writeDoubleLE(45, 8)
    coords.writeDoubleLE(23, 16)
    const offset = sample.indexOf(coords)
    expect(offset).toBeGreaterThan(0)
    sample.writeDoubleLE(52, offset + 16)
    await expect(decoded.open(context(sample))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
})
