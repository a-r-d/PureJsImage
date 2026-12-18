import { describe, expect, it } from 'vitest'
import {
  al3dReader,
  bcrfReader,
  datxReader,
  frtReader,
  lextReader,
  mdtReader,
  miReader,
  opdReader,
  opdxReader,
  pluReader,
  pluxReader,
  sdfReader,
  vkReader,
} from '../src/scientific/readers/all.ts'
import {
  al3dFixture,
  bcrfFixture,
  frtFixture,
  mdtFixture,
  miFixture,
  opdFixture,
  opdxFixture,
  pluFixture,
  sdfFixture,
  vkFixture,
} from './helpers/instrument-arrays.ts'
import { inspect, instrumentFile, planeValues, resource, text } from './instrument-fixtures.ts'

describe('scientific height fields', () => {
  it('uses the Alicona depth offset and distinct X and Y pitch', async () => {
    const bytes = al3dFixture()
    const { values, axes } = await inspect(al3dReader, 'scan.al3d', bytes)
    expect(values).toEqual([0, 0, 0, -0.25, 0, 0])
    expect(axes[1]?.coordinates).toMatchObject({ step: 0.00002 })
    await expect(inspect(al3dReader, 'scan.al3d', bytes.slice(0, -1))).rejects.toThrow()
  })
  it('converts BCRF heights to nanometres', async () => {
    const bytes = bcrfFixture()
    expect((await inspect(bcrfReader, 'height.bcrf', bytes)).values).toEqual([0, 1250, 0, 0, 0, 0])
  })
  it('applies FRT vertical scale and reverses row order', async () => {
    const bytes = frtFixture()
    expect((await inspect(frtReader, 'x.frt', bytes)).values).toEqual([0, 5, 0, 0, 0, 2.5])
    await expect(inspect(frtReader, 'x.frt', bytes.slice(0, -1))).rejects.toThrow('Truncated')
  })
  it('reads signed MDT heights with nonzero origin', async () => {
    const bytes = mdtFixture()
    expect((await inspect(mdtReader, 'x.mdt', bytes)).values).toEqual([
      -0.25, 0.5, 0.5, 0.5, 0.5, 0.5,
    ])
  })
  it('orients an MI scan-up buffer before reporting calibrated heights', async () => {
    const bytes = miFixture()
    expect((await inspect(miReader, 'x.mi', bytes)).values).toEqual([0, -10, 0, 0, 0, 0])
  })
  it('reorders column-major OPD data with decreasing Y', async () => {
    const bytes = opdFixture()
    expect((await inspect(opdReader, 'x.opd', bytes)).values).toEqual([0.5, 1.5, 2.5, 0, 1, 2])
  })
  it('reads an OPDx raw height profile and validates nested lengths', async () => {
    const bytes = opdxFixture()
    expect((await inspect(opdxReader, 'x.opdx', bytes)).values).toEqual([-0.5, 0, 2.5])
    await expect(inspect(opdxReader, 'x.opdx', bytes.slice(0, -2))).rejects.toThrow()
  })
  it('requires PLU plane and header geometry to agree', async () => {
    const bytes = pluFixture()
    const v = new DataView(bytes.buffer)
    expect((await inspect(pluReader, 'x.plu', bytes)).values).toEqual([0, 0, 0, 0, -7.25, 0])
    v.setUint32(504, 1, true)
    await expect(inspect(pluReader, 'x.plu', bytes)).rejects.toThrow('PLU')
  })
  it('reads a PLU-X layer only when the dimensions match its byte length', async () => {
    const bytes = instrumentFile('layer.plux')
    expect((await inspect(pluxReader, 'layer.plux', bytes)).values).toEqual([0, 1, 2, 3, 4, 5])
    await expect(inspect(pluxReader, 'layer.plux', bytes.subarray(0, -10))).rejects.toThrow()
  })
  it('uses Keyence 32-bit counts and checks plane extents', async () => {
    const bytes = vkFixture()
    const v = new DataView(bytes.buffer)
    expect((await inspect(vkReader, 'x.vk4', bytes)).values[0]).toBe(8589934592)
    v.setUint32(36, 0xffffffff, true)
    await expect(inspect(vkReader, 'x.vk4', bytes)).rejects.toThrow('height plane')
  })
  it('keeps binary and ASCII SDF scales consistent', async () => {
    const xml =
      'aISO-1.0\nNumPoints=3\nNumProfiles=2\nCompression=0\nCheckType=0\nDataType=7\nXscale=1e-6\nYscale=2e-6\nZscale=0.5e-6\n*\n-1 1 3 5 7 9'
    const bytes = sdfFixture()
    for (const data of [text(xml), bytes])
      expect((await inspect(sdfReader, 'x.sdf', data)).values).toEqual([
        -0.5, 0.5, 1.5, 2.5, 3.5, 4.5,
      ])
  })
  it('selects the Olympus HEIGHT strip and applies its own Z scale', async () => {
    expect(
      (await inspect(lextReader, 'height.lext', instrumentFile('height.lext'))).values,
    ).toEqual([0, 0.5, 1, 1.5, 2, 2.5])
  })
  it('reads stored DATX heights with X horizontal', async () => {
    const doc = await datxReader.open(resource('surface.datx', instrumentFile('surface.datx')))
    const ds = await doc.openDataset('height')
    expect(await planeValues(ds, ['x', 'y'])).toEqual([-1, 2, 4, 8, 13, 33])
    await doc.close?.()
  })
})
