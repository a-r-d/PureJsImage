import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MemorySource } from '../src/source.ts'
import {
  normalizeScientificDatasetDescriptor,
  readRegionSpectrum,
  type ScientificDataset,
  type ScientificSeriesBlock,
} from '../src/scientific/index.ts'
import { wdfReader } from '../src/scientific/readers/wdf.ts'
import { enviReader } from '../src/scientific/readers/envi.ts'
import { bcfReader } from '../src/scientific/readers/bcf.ts'

const resource = (file: string) => ({
  name: file,
  id: file,
  source: new MemorySource(readFileSync(file)),
})
const fixture = 'tests/fixtures/scientific-containers/'
const region = {
  displayAxes: ['x', 'y'],
  fixedIndices: [],
  x: 1,
  y: 0,
  width: 2,
  height: 2,
  spectralAxis: 'shift',
  reduction: 'mean',
} as const

describe('region spectra', () => {
  it('compares a rectangle with a single point on a Y-fast Raman map', async () => {
    const doc = await wdfReader.open({ primary: resource(`${fixture}raman.wdf`) })
    const image = await doc.openDataset('image')
    const mean = await readRegionSpectrum(image, region)
    expect(mean).toMatchObject({
      pixels: 4,
      coordinateUnit: 'cm⁻¹',
      valueUnit: 'counts',
      reduction: 'mean',
    })
    expect([...mean.coordinates]).toEqual([500, 525, 575, 610])
    expect([...mean.values]).toEqual([4, 14, 24, 34])
    const single = await readRegionSpectrum(image, {
      ...region,
      x: 2,
      y: 1,
      width: 1,
      height: 1,
      reduction: 'sum',
    })
    expect([...single.values]).toEqual([6, 16, 26, 36])
    await expect(readRegionSpectrum(image, { ...region, x: 2 })).rejects.toThrow(
      /outside|width|region/,
    )
    await expect(
      readRegionSpectrum(image, { ...region, signal: AbortSignal.abort() }),
    ).rejects.toThrow()
    await doc.close?.()
  })

  it('preserves high EDS counts and channel calibration', async () => {
    const doc = await bcfReader.open({ primary: resource(`${fixture}bcf-map.bcf`) })
    const image = await doc.openDataset('map/0')
    const point = await readRegionSpectrum(image, {
      ...region,
      x: 2,
      y: 1,
      width: 1,
      height: 1,
      spectralAxis: 'energy',
    })
    expect([...point.coordinates]).toEqual([0.25, 0.375, 0.5, 0.625])
    expect([...point.values]).toEqual([3, 6, 60, 70000])
    await doc.close?.()
  })

  it('falls back to calibrated band crops and propagates missing samples in a plane-only ENVI reader', async () => {
    const prefix = 'docs-astro/public/demo-data/scientific/synthetic-hyperspectral'
    const raw = readFileSync(`${prefix}.bin`)
    raw.writeUInt16LE(0, 2)
    const doc = await enviReader.open({
      primary: resource(`${prefix}.hdr`),
      companions: {
        async resolve() {
          return { id: 'data', source: new MemorySource(raw) }
        },
      },
    })
    const image = await doc.openDataset('raster')
    const result = await readRegionSpectrum(image, {
      ...region,
      spectralAxis: 'channel',
      reduction: 'sum',
    })
    expect(result.coordinateUnit).toBe('Nanometers')
    expect([...result.coordinates.slice(0, 3)]).toEqual([450, 472, 501])
    expect(result.values[0]).toBeNaN()
    for (let i = 1; i < 16; i++) {
      let expected = 0
      for (const y of [0, 1])
        for (const x of [1, 2]) expected += raw.readUInt16LE(((16 * y + i) * 96 + x) * 2)
      expect(result.values[i]).toBe(expected)
    }
    await doc.close?.()
  })

  it('validates and releases series segments and keeps a missing contribution missing', async () => {
    const doc = await wdfReader.open({ primary: resource(`${fixture}raman.wdf`) })
    const base = await doc.openDataset('image')
    let releases = 0
    const dataset = (bad: 'gap' | 'short' | 'valid'): ScientificDataset => ({
      descriptor: normalizeScientificDatasetDescriptor({
        ...base.descriptor,
        noDataValue: -1,
        axes: base.descriptor.axes.map((axis) =>
          axis.id === 'shift'
            ? { ...axis, coordinates: { type: 'linear', origin: 6, step: -2 } }
            : axis,
        ),
      }),
      readPlane: () => {
        throw new Error('Unexpected plane fallback')
      },
      async *readSeries(): AsyncGenerator<ScientificSeriesBlock> {
        for (const start of [0, 2]) {
          if (start && bad === 'short') return
          const data = new Uint8Array(8)
          const view = new DataView(data.buffer)
          view.setFloat32(0, start + 1)
          view.setFloat32(4, start ? 4 : -1)
          yield {
            start: start && bad === 'gap' ? 3 : start,
            length: 2,
            format: { sampleType: 'float32', channels: 1, planar: false },
            data,
            release() {
              releases++
            },
          }
        }
      },
    })
    const result = await readRegionSpectrum(dataset('valid'), { ...region, reduction: 'sum' })
    expect([...result.values]).toEqual([4, NaN, 12, 16])
    expect([...result.coordinates]).toEqual([6, 4, 2, 0])
    expect(releases).toBe(8)
    await expect(readRegionSpectrum(dataset('short'), region)).rejects.toThrow(/Incomplete/)
    await expect(readRegionSpectrum(dataset('gap'), region)).rejects.toThrow(/out-of-order/)
    expect(releases).toBe(11)
    await doc.close?.()
  })
})
