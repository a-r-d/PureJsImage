import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { type ScientificReader, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { cziReader } from '../src/scientific/readers/czi.ts'
import {
  hdf5Reader,
  hdf5StringAttributeValue,
  openHdf5File,
} from '../src/scientific/readers/hdf5.ts'
import { imsReader } from '../src/scientific/readers/ims.ts'
import { lifReader } from '../src/scientific/readers/lif.ts'
import { nd2Reader } from '../src/scientific/readers/nd2.ts'
import { ndpiReader } from '../src/scientific/readers/ndpi.ts'
import { netcdf4Reader } from '../src/scientific/readers/netcdf4.ts'
import { nexusReader } from '../src/scientific/readers/nexus.ts'
import { createNpzReader, npzReader } from '../src/scientific/readers/npz.ts'
import { MemorySource } from '../src/source.ts'

const bytes = (name: string) =>
  Uint8Array.from(readFileSync(`tests/fixtures/scientific-containers/${name}`))
const context = (name: string, data = bytes(name)) => ({
  primary: { name, id: name, source: new MemorySource(data) },
})
const read = async (
  reader: ScientificReader,
  name: string,
  id: string,
  axes: readonly [string, string],
  fixed: Record<string, number>,
  resolutionLevel = 0,
) => {
  const doc = await new ScientificReaderRegistry([reader]).open(context(name))
  const dataset = await doc.openDataset(id)
  const values: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: axes,
    fixedIndices: Object.entries(fixed).map(([axisId, index]) => ({ axisId, index })),
    resolutionLevel,
    width: 2,
    height: 1,
  })) {
    const count = block.width * block.format.channels
    const view = new DataView(block.data.buffer, block.data.byteOffset)
    for (let i = 0; i < count; i++)
      values.push(block.format.sampleType === 'uint16' ? view.getUint16(i * 2) : view.getUint8(i))
    block.release?.()
  }
  await doc.close?.()
  return values
}

describe('numeric container readers', () => {
  it('lists HDF5 groups and attributes and reads across Deflate chunks', async () => {
    const file = await openHdf5File(context('signal.nxs').primary.source)
    expect((await file.list('/entry/data')).map((link) => link.name).sort()).toEqual([
      'counts',
      'energy',
    ])
    const signal = (await file.attributes('/entry/data', ['signal']))?.[0]
    if (!signal) throw new Error('Missing signal attribute')
    expect(hdf5StringAttributeValue(signal)).toBe('counts')
    const path = '/entry/data/counts'
    expect(await file.get(path)).toMatchObject({
      metadata: { dataspace: { dimensions: [2, 3, 4] } },
    })
    const values: number[] = []
    for await (const block of file.readDataset(path, { start: [1, 2, 1], shape: [1, 1, 2] })) {
      values.push(...block.data)
    }
    expect(values).toEqual([21, 0, 22, 0])
    file.close()
    await expect(file.get(path)).rejects.toThrow()
    expect(await read(hdf5Reader, 'signal.nxs', path, ['axis2', 'axis1'], { axis0: 1 })).toEqual([
      12, 13,
    ])
    expect(
      await read(nexusReader, 'signal.nxs', '/entry/data', ['axis2', 'axis1'], { axis0: 1 }),
    ).toEqual([12, 13])
    await expect(nexusReader.open(context('pyramid.ims'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })
  it('selects Imaris pyramid levels and crops storage padding', async () => {
    const doc = await imsReader.open(context('pyramid.ims'))
    expect(doc.datasets[0]?.descriptor.axes.map((a) => a.length)).toEqual([2, 3, 3])
    await doc.close?.()
    expect(
      await read(imsReader, 'pyramid.ims', 'TimePoint 0/Channel 0', ['x', 'y'], { z: 0 }, 1),
    ).toEqual([91, 92])
  })
  it('reads unscaled NetCDF-4 variables and skips dimension placeholders', async () => {
    const doc = await netcdf4Reader.open(context('climate.nc'))
    expect(doc.datasets.map((d) => d.id)).toEqual(['/temp'])
    expect(doc.datasets[0]?.descriptor.metadata?.hdf5).toMatchObject({ units: 'K' })
    await doc.close?.()
    expect(await read(netcdf4Reader, 'climate.nc', '/temp', ['axis1', 'axis0'], {})).toEqual([0, 1])
    expect(await read(hdf5Reader, 'climate.nc', '/temp', ['axis0', 'axis1'], {})).toEqual([0, 4])
    await expect(netcdf4Reader.open(context('signal.nxs'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })
  it.each(['numeric.npz', 'compressed.npz'])('reads a named NumPy member from %s', async (name) => {
    expect(await read(npzReader, name, 'stack', ['axis2', 'axis1'], { axis0: 1 })).toEqual([12, 13])
    if (name === 'numeric.npz')
      expect(await read(npzReader, name, 'mask', ['axis1', 'axis0'], {})).toEqual([0, 1])
    await expect(
      createNpzReader({ zip: { maxMemberBytes: 20 } }).open(context(name)),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})

describe('microscope containers', () => {
  it('selects LIF channels and depth by byte stride', async () => {
    expect(
      await read(lifReader, 'stack.lif', 'MemBlock_1', ['x', 'y'], { channel: 1, z: 1 }),
    ).toEqual([31, 32])
  })
  it('uses CZI coordinates even when subblocks are listed out of order', async () => {
    expect(await read(cziReader, 'stack.czi', 'image', ['x', 'y'], { z: 1 })).toEqual([101, 102])
    const compressed = bytes('stack.czi')
    compressed[704 + 18] = 1
    await expect(cziReader.open(context('stack.czi', compressed))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })
  it('checks the ND2 chunk map and skips frame timestamps', async () => {
    expect(await read(nd2Reader, 'frames.nd2', 'image', ['x', 'y'], { frame: 1 })).toEqual([
      101, 102,
    ])
    const invalid = bytes('frames.nd2')
    invalid.fill(255, -8)
    await expect(nd2Reader.open(context('frames.nd2', invalid))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  })
  it('reads NDPI JPEG strips in RGB', async () => {
    const renamed = bytes('imagej.tif')
    expect((await ndpiReader.probe(context('slide.ndpi', renamed))).confidence).toBe(0)
    const missingMarker = bytes('slide.ndpi')
    const view = new DataView(missingMarker.buffer)
    const first = Number(view.getBigUint64(4, true))
    view.setUint32(first + 2 + 8 * 12 + 8, 0, true)
    expect((await ndpiReader.probe(context('slide.ndpi', missingMarker))).confidence).toBe(0)
    expect(await read(ndpiReader, 'slide.ndpi', 'image', ['x', 'y'], {})).toEqual([
      128, 128, 128, 128, 128, 128,
    ])
  })
  it.each([
    [lifReader, 'stack.lif'],
    [nd2Reader, 'frames.nd2'],
    [ndpiReader, 'slide.ndpi'],
    [cziReader, 'stack.czi'],
  ] as const)('fails on truncated microscope input %s', async (reader, name) => {
    await expect(reader.open(context(name, bytes(name).slice(0, 30)))).rejects.toMatchObject({
      name: 'ImageError',
    })
  })
})
