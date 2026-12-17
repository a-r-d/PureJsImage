import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { eigerReader } from '../src/scientific/readers/eiger.ts'
import { hdf5Reader } from '../src/scientific/readers/hdf5.ts'
import { odimH5Reader } from '../src/scientific/readers/odim-h5.ts'
import { HostileSource } from './hostile-source.ts'

const fixture = readFileSync('tests/fixtures/scientific-containers/radar.pvol.h5')
const registry = new ScientificReaderRegistry([hdf5Reader, eigerReader, odimH5Reader])
const input = (bytes: Uint8Array = fixture) => ({
  primary: { id: 'radar', name: 'radar.pvol.h5', source: new HostileSource(bytes) },
})
const change = (name: string, offset: number, patch: Uint8Array) => {
  const bytes = Buffer.from(fixture)
  const start = bytes.indexOf(name)
  if (start < 0) throw new Error('Missing fixture field')
  bytes.set(patch, start + offset)
  return input(bytes)
}
const patchText = (before: string, after: string) => change(before, 0, Buffer.from(after))
const double = (value: number) => {
  const bytes = Buffer.alloc(8)
  bytes.writeDoubleLE(value)
  return bytes
}

const crop = async (ds: ScientificDataset, x: number, y: number, width: number, height: number) => {
  const out: number[] = []
  for await (const block of ds.readPlane({
    displayAxes: ['range', 'azimuth'],
    fixedIndices: [],
    x,
    y,
    width,
    height,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const word = block.format.sampleType === 'uint16'
    for (let i = 0; i < view.byteLength; i += word ? 2 : 1)
      out.push(word ? view.getUint16(i) : view.getUint8(i))
    block.release?.()
  }
  return out
}

describe('ODIM_H5 polar radar sweeps', () => {
  it('detects an ODIM marker and lists numbered moments in sweep order', async () => {
    await expect(registry.detect(input())).resolves.toMatchObject({
      reader: { id: 'purejsimage/odim-h5' },
    })
    await expect(registry.detect(patchText('ODIM_H5', 'OTHER__'))).resolves.toMatchObject({
      reader: { id: 'purejsimage/hdf5' },
    })
    const doc = await registry.open(input())
    expect(doc.datasets.map((d) => d.id)).toEqual([
      '/dataset1/data1/data',
      '/dataset1/data2/data',
      '/dataset2/data1/data',
    ])
    const dbzh = await doc.openDataset('/dataset1/data1/data')
    expect(dbzh.descriptor).toMatchObject({
      axes: [
        {
          id: 'azimuth',
          kind: 'angle',
          length: 4,
          unit: 'deg',
          coordinates: { type: 'lookup', values: [0, 90, 180, 270] },
        },
        {
          id: 'range',
          kind: 'space',
          length: 5,
          unit: 'm',
          coordinates: { type: 'linear', origin: 625, step: 250 },
        },
      ],
      sampleType: 'uint8',
      noDataValue: 255,
      metadata: {
        odim: {
          object: 'PVOL',
          conventions: 'ODIM_H5/V2_3',
          lat: 35.75,
          lon: -103.25,
          height: 1270,
          elangle: 0.5,
          startazA: [315, 45, 135, 225],
          stopazA: [45, 135, 225, 315],
          a1gate: 2,
          rstart: 0.5,
          rstartUnit: 'km',
          startRangeMetres: 500,
          quantity: 'DBZH',
          gain: 0.5,
          offset: -32,
          nodata: 255,
          undetect: 0,
        },
      },
    })
    expect(await crop(dbzh, 0, 0, 5, 2)).toEqual([0, 2, 4, 6, 255, 10, 12, 14, 16, 18])
    const vradh = await doc.openDataset('/dataset1/data2/data')
    expect(vradh.descriptor).toMatchObject({
      sampleType: 'uint16',
      metadata: {
        odim: { quantity: 'VRADH', gain: 0.125, offset: -5, nodata: 65535, undetect: 1 },
      },
    })
    expect(await crop(vradh, 0, 0, 3, 2)).toEqual([65535, 1, 302, 305, 306, 307])
    await doc.close?.()
  })

  it('keeps the first ray in storage order and derives regular ray centres from astart', async () => {
    const doc = await registry.open(input())
    const data = await doc.openDataset('/dataset2/data1/data')
    expect(data.descriptor.axes[0]).toMatchObject({
      length: 3,
      coordinates: { type: 'linear', origin: 0, step: 120 },
      calibration: { resourceId: 'radar', locator: '/dataset2/how@astart' },
    })
    expect(await crop(data, 0, 0, 2, 1)).toEqual([100, 102])
    expect(await crop(data, 3, 2, 2, 1)).toEqual([126, 128])
    await expect(crop(data, 0, 3, 1, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await doc.close?.()
  })

  it('interprets rstart in metres for version 2.4, allowing identical sentinel codes', async () => {
    const doc = await registry.open(patchText('ODIM_H5/V2_3', 'ODIM_H5/V2_4'))
    expect(doc.datasets[0]?.descriptor.axes[1]?.coordinates).toEqual({
      type: 'linear',
      origin: 125.5,
      step: 250,
    })
    await doc.close?.()
    // The first nodata field in this libhdf5 file belongs to the second sweep.
    const shared = await registry.open(change('nodata', 40, double(0)))
    expect(shared.datasets[2]?.descriptor.metadata).toMatchObject({
      odim: { nodata: 0, undetect: 0 },
    })
    await shared.close?.()
  })

  it('rejects malformed geometry, unsupported products, missing angle pairs and invalid packing', async () => {
    await expect(registry.open(change('nrays', 32, Uint8Array.of(4)))).rejects.toThrow('dimensions')
    await expect(registry.open(change('a1gate', 32, Uint8Array.of(3)))).rejects.toThrow('geometry')
    await expect(registry.open(change('rstart', 40, double(-1)))).rejects.toThrow('geometry')
    await expect(registry.open(patchText('stopazA', 'unusedA'))).rejects.toThrow('paired')
    await expect(registry.open(patchText('PVOL', 'COMP'))).rejects.toThrow('PVOL or SCAN')
    await expect(registry.open(patchText('PVOL', 'SCAN'))).rejects.toThrow('exactly one')
    await expect(registry.open(change('nodata', 40, double(256)))).rejects.toThrow('packing')
    await expect(registry.open(change('gain', 40, double(0)))).rejects.toThrow('packing')
  })
})
