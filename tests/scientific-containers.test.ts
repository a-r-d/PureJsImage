import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { openZipArchive } from '../src/archive/zip.ts'
import {
  type ScientificOpenContext,
  type ScientificReader,
  ScientificReaderRegistry,
} from '../src/scientific/reader.ts'
import { bdvReader } from '../src/scientific/readers/bdv.ts'
import { cziReader } from '../src/scientific/readers/czi.ts'
import {
  hdf5Reader,
  hdf5StringAttributeValue,
  openHdf5File,
} from '../src/scientific/readers/hdf5.ts'
import { hspyReader } from '../src/scientific/readers/hspy.ts'
import { imsReader } from '../src/scientific/readers/ims.ts'
import { lifReader } from '../src/scientific/readers/lif.ts'
import { matReader } from '../src/scientific/readers/mat.ts'
import { ncemEmdReader } from '../src/scientific/readers/ncem-emd.ts'
import { nd2Reader } from '../src/scientific/readers/nd2.ts'
import { ndpiReader } from '../src/scientific/readers/ndpi.ts'
import { netcdf4Reader } from '../src/scientific/readers/netcdf4.ts'
import { nexusReader } from '../src/scientific/readers/nexus.ts'
import { createNpzReader, npzReader } from '../src/scientific/readers/npz.ts'
import { createZspyReader, zspyReader } from '../src/scientific/readers/zspy.ts'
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
      values.push(
        block.format.sampleType === 'float32'
          ? view.getFloat32(i * 4)
          : block.format.sampleType === 'uint16'
            ? view.getUint16(i * 2)
            : view.getUint8(i),
      )
    block.release?.()
  }
  await doc.close?.()
  return values
}

describe('numeric container readers', () => {
  it('transposes complete complex and RGBA samples, including legacy HyperSpy color axes', async () => {
    expect(await read(hdf5Reader, 'packed.hspy', '/complex', ['axis0', 'axis1'], {})).toEqual([
      1, 2, 5, -6,
    ])
    expect(await read(hspyReader, 'packed.hspy', 'Color', ['axis0', 'axis1'], {})).toEqual([
      1, 2, 3, 4, 13, 14, 15, 16,
    ])
  })

  it('requires a matching legacy NeXus coordinate extent', async () => {
    const data = bytes('packed.hspy')
    const file = await nexusReader.open(context('legacy.nxs', data))
    const dataset = await file.openDataset('/legacy')
    expect(dataset.descriptor.axes.map((a) => a.length)).toEqual([2, 3])
    await file.close?.()
    const start = Buffer.from(data).indexOf('energy,.')
    expect(start).toBeGreaterThan(0)
    data.set(new TextEncoder().encode('.,energy'), start)
    await expect(nexusReader.open(context('legacy.nxs', data))).rejects.toThrow(/legacy NeXus axis/)
  })

  it('reads 4DSTEM 0.5 simulation slices with a label axis', async () => {
    expect(
      await read(
        ncemEmdReader,
        'simulation.emd',
        '/4DSTEM_simulation/data/realslices/test',
        ['dim1', 'dim2'],
        {},
      ),
    ).toEqual([0, 3])
  })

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
describe('HyperSpy experiments', () => {
  it.each([
    [hspyReader, 'spectra.hspy'],
    [zspyReader, 'spectra.zspy'],
  ] as const)('reads calibrated series and transposed planes in $1', async (reader, name) => {
    const doc = await new ScientificReaderRegistry([reader, hdf5Reader]).open(context(name))
    expect(doc.reader.id).toBe(reader.descriptor.id)
    const data = await doc.openDataset('Scan')
    expect(data.descriptor.axes[2]).toMatchObject({
      kind: 'spectral',
      name: 'Energy',
      unit: 'eV',
      length: 4,
      coordinates: { type: 'linear', origin: 10, step: 0.25 },
    })
    expect(data.descriptor.metadata?.hyperSpy).toMatchObject({
      navigationAxes: ['axis0', 'axis1'],
      signalAxes: ['axis2'],
    })
    if (!data.readSeries) throw new Error('Missing series reader')
    const values: number[] = []
    for await (const block of data.readSeries({
      axisId: 'axis2',
      fixedIndices: [
        { axisId: 'axis0', index: 1 },
        { axisId: 'axis1', index: 2 },
      ],
      start: 1,
      length: 3,
    })) {
      values.push(...block.data)
      block.release?.()
    }
    expect(values).toEqual([0, 21, 0, 22, 0, 23])
    const plane = new Uint16Array(6)
    for await (const block of data.readPlane({
      displayAxes: ['axis0', 'axis1'],
      fixedIndices: [{ axisId: 'axis2', index: 2 }],
    })) {
      const view = new DataView(block.data.buffer, block.data.byteOffset)
      for (let y = 0; y < block.height; y++)
        for (let x = 0; x < block.width; x++)
          plane[(block.y + y) * 2 + block.x + x] = view.getUint16(block.stride * y + 2 * x)
      block.release?.()
    }
    expect([...plane]).toEqual([2, 14, 6, 18, 10, 22])
    await doc.close?.()
  })
  it('limits appended metadata to ZSpy attributes and rejects duplicate chunks', async () => {
    const source = context('spectra.zspy').primary.source
    await expect(openZipArchive(source)).rejects.toThrow(/duplicate member/)
    const duplicate = bytes('spectra.zspy')
    const tag = new TextEncoder().encode('data/1.0.0')
    let changes = 0
    for (let i = 0; i < duplicate.length; i++) {
      if (!tag.every((v, j) => v === duplicate[i + j])) continue
      duplicate[i + 5] = 48
      changes++
    }
    expect(changes).toBe(2)
    await expect(zspyReader.open(context('spectra.zspy', duplicate))).rejects.toThrow(
      /duplicate member/,
    )
    await expect(
      createZspyReader({ experiment: 'Missing' }).open(context('spectra.zspy')),
    ).rejects.toThrow(/No matching/)
    expect(() => createZspyReader({ experiment: '../Scan' })).toThrow()
  })
  it('resolves a named directory experiment and rejects incompatible axis metadata', async () => {
    const archive = await openZipArchive(
      context('spectra.zspy').primary.source,
      {},
      undefined,
      'zspy',
    )
    const reader = createZspyReader({ experiment: 'Scan' })
    let override: string | undefined
    const input: ScientificOpenContext = {
      ...context('test.zspy/.zgroup', await archive.read('.zgroup')),
      companions: {
        async resolve(request) {
          if (request.kind !== 'relative-name') return undefined
          const path = request.name.slice('test.zspy/'.length)
          if (!archive.get(path)) return undefined
          const data =
            override && path.endsWith('axis-2/.zattrs')
              ? new TextEncoder().encode(override)
              : await archive.read(path)
          return context(request.name, data).primary
        },
      },
    }
    const doc = await new ScientificReaderRegistry([reader]).open(input)
    expect(doc.datasets[0]?.identity.resources.length).toBeGreaterThan(1)
    const dataset = await doc.openDataset('Scan')
    const blocks = dataset.readPlane({
      displayAxes: ['axis2', 'axis1'],
      fixedIndices: [{ axisId: 'axis0', index: 1 }],
      width: 2,
      height: 1,
    })
    const values: number[] = []
    for await (const block of blocks) {
      values.push(...block.data)
      block.release?.()
    }
    expect(values).toEqual([0, 12, 0, 13])
    await doc.close?.()
    override = '{"_type":"DataAxis"}'
    await expect(reader.open(input)).rejects.toThrow(/uniform axes/)
    override = '{"size":3,"navigate":false,"offset":0,"scale":0.25}'
    await expect(reader.open(input)).rejects.toThrow(/Invalid HyperSpy axis/)
    await expect(hspyReader.open(context('signal.nxs'))).rejects.toThrow(/file_format/)
  })
})

describe('MATLAB v7.3 and BigDataViewer', () => {
  it('preserves MATLAB rows, columns and higher dimensions and skips text', async () => {
    const doc = await matReader.open(context('matrix.mat'))
    expect(doc.datasets.map((d) => d.id)).toEqual(['A', 'B'])
    const data = await doc.openDataset('B')
    expect(data.descriptor.axes.map((a) => [a.id, a.length])).toEqual([
      ['row', 2],
      ['column', 3],
      ['dim3', 2],
    ])
    if (!data.readSeries) throw new Error('Missing series reader')
    const values: number[] = []
    for await (const block of data.readSeries({
      axisId: 'dim3',
      fixedIndices: [
        { axisId: 'row', index: 1 },
        { axisId: 'column', index: 2 },
      ],
    })) {
      values.push(...block.data)
    }
    expect(values).toEqual([0, 6, 0, 16])
    await doc.close?.()
    expect(await read(matReader, 'matrix.mat', 'A', ['column', 'row'], {})).toEqual([1, 2])
    expect(await read(matReader, 'matrix.mat', 'B', ['row', 'column'], { dim3: 1 })).toEqual([
      11, 14,
    ])
    await expect(matReader.open(context('fake.mat', bytes('signal.nxs')))).rejects.toThrow(/MATLAB/)
  })
  it('keeps BDV time points separate and uses the requested level', async () => {
    expect(await read(bdvReader, 'volume.bdv.h5', 't00001/s00', ['x', 'y'], { z: 1 })).toEqual([
      112, 113,
    ])
    expect(await read(bdvReader, 'volume.bdv.h5', 't00000/s00', ['x', 'y'], { z: 0 }, 1)).toEqual([
      91, 92,
    ])
    const registry = new ScientificReaderRegistry([hdf5Reader, bdvReader])
    expect((await registry.detect(context('volume.bdv.h5'))).reader.id).toBe('purejsimage/bdv')
    expect((await registry.detect(context('volume.h5', bytes('volume.bdv.h5')))).reader.id).toBe(
      'purejsimage/hdf5',
    )
    await expect(bdvReader.open(context('signal.nxs'))).rejects.toThrow(/No supported/)
  })
  it('resolves a relative SpimData file and binds both resources to each view', async () => {
    const input = (path: string): ScientificOpenContext => ({
      ...context(
        'scan/stack.xml',
        new TextEncoder().encode(
          `<SpimData version="0.2"><BasePath type="relative">.</BasePath><SequenceDescription><ImageLoader format="bdv.hdf5"><hdf5 type="relative">${path}</hdf5></ImageLoader></SequenceDescription></SpimData>`,
        ),
      ),
      companions: {
        async resolve(request) {
          if (request.kind === 'relative-name' && request.name === 'scan/stack.h5')
            return context(request.name, bytes('volume.bdv.h5')).primary
          return undefined
        },
      },
    })
    const doc = await new ScientificReaderRegistry([bdvReader]).open(input('stack.h5'))
    expect(doc.datasets.map((d) => d.id)).toEqual(['t00000/s00', 't00001/s00'])
    expect(doc.datasets[0]?.identity.resources.map((r) => r.id)).toEqual([
      'scan/stack.h5',
      'scan/stack.xml',
    ])
    await doc.close?.()
    await expect(bdvReader.open(input('../stack.h5'))).rejects.toThrow(/traversal/)
    await expect(bdvReader.open(input('other.h5'))).rejects.toThrow(/Missing/)
    await expect(bdvReader.open(input('https://example.org/data.h5'))).rejects.toThrow(/relative/)
  })
})

describe('BigDataViewer integer storage', () => {
  it('reads little-endian lossless Scale-Offset with Deflate, including fill and raw chunks', async () => {
    const input = context('scaled.bdv.h5')
    const file = await openHdf5File(input.primary.source)
    for (const [path, expected] of [
      ['/signed', [-5, 4, -3, -2, -1, 0, 1, 2]],
      ['/custom-fill', [0, 1, 2, 3, 999, 5, 6, 7]],
      ['/unsigned32', [1, 2, 35, 54, 0, 5, 6, 7]],
      ['/unsigned8', [3, 4, 5, 8, 0, 5, 6, 7]],
    ] as const) {
      const values: number[] = []
      for await (const block of file.readDataset(path, { start: [0, 0, 0], shape: [1, 1, 8] })) {
        const view = new DataView(block.data.buffer, block.data.byteOffset)
        for (let i = 0; i < 8; i++)
          values.push(
            path === '/unsigned8'
              ? view.getUint8(i)
              : path === '/unsigned32'
                ? view.getUint32(4 * i, true)
                : view.getInt16(2 * i, true),
          )
      }
      expect(values).toEqual(expected)
    }
    file.close()
    const doc = await bdvReader.open(input)
    const data = await doc.openDataset('t00000/s00')
    const result = new Uint16Array(40)
    for await (const block of data.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'z', index: 0 }],
    })) {
      const view = new DataView(block.data.buffer, block.data.byteOffset)
      for (let y = 0; y < block.height; y++)
        for (let x = 0; x < block.width; x++)
          result[(block.y + y) * 8 + block.x + x] = view.getUint16(y * block.stride + x * 2)
    }
    expect([...result]).toEqual([
      500,
      502,
      501,
      509,
      510,
      0,
      502,
      504,
      ...Array(8).fill(42),
      ...Array(8).fill(0),
      65535,
      1,
      0,
      1,
      0,
      33333,
      65534,
      12,
      120,
      120,
      121,
      121,
      121,
      122,
      0,
      122,
    ])
    await doc.close?.()
  })
  it('preserves uint64 labels above the JS exact integer range through the ulong loader', async () => {
    const input = (name: string): ScientificOpenContext => ({
      ...context(
        'volume.xml',
        new TextEncoder().encode(
          '<SpimData><SequenceDescription><ImageLoader format="bdv.hdf5.ulong"><hdf5 type="relative">labels.h5</hdf5></ImageLoader></SequenceDescription></SpimData>',
        ),
      ),
      companions: {
        async resolve() {
          return context('labels.h5', bytes(name)).primary
        },
      },
    })
    const registry = new ScientificReaderRegistry([bdvReader])
    const doc = await registry.open(input('labels.bdv.h5'))
    const dataset = await doc.openDataset('t00000/s00')
    const values: bigint[] = []
    for await (const block of dataset.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'z', index: 0 }],
      x: 1,
      y: 1,
      width: 1,
      height: 1,
    })) {
      values.push(new DataView(block.data.buffer, block.data.byteOffset).getBigUint64(0))
    }
    expect(values).toEqual([9007199254740993n])
    await doc.close?.()
    await expect(registry.open(input('volume.bdv.h5'))).rejects.toThrow(/uint64/)
  })
})
