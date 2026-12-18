import { describe, expect, it } from 'vitest'
import {
  arinaReader,
  elidReader,
  fit2dMaskReader,
  fit2dReader,
  geDetectorReader,
  grib1Reader,
  hamamatsuImgReader,
  jobinYvonReader,
  kcdReader,
  minc1Reader,
  minc2Reader,
  mpaReader,
  pantaRheiReader,
  semperReader,
  spxReader,
  trivistaReader,
  tvipsReader,
} from '../src/scientific/readers/all.ts'
import {
  fit2dFixture,
  fit2dMaskFixture,
  geDetectorFixture,
  grib1Fixture,
  hamamatsuImgFixture,
  jobinYvonFixture,
  kcdFixture,
  minc1Fixture,
  mpaFixture,
  semperFixture,
  spxFixture,
  trivistaFixture,
  tvipsFixture,
} from './helpers/instrument-arrays.ts'
import { inspect, instrumentFile, planeValues, resource, text } from './instrument-fixtures.ts'

describe('scientific instruments', () => {
  it('reverses descending Jobin Yvon coordinates together with their intensities', async () => {
    const xml = jobinYvonFixture()
    const { axes, values } = await inspect(jobinYvonReader, 'signal.xml', xml)
    expect(axes[0]?.coordinates).toEqual({ type: 'lookup', values: [500, 505, 512] })
    expect(values).toEqual([9, 5, 3])
  })
  it('selects a partial spectrum from the second TriVista frame', async () => {
    const bytes = trivistaFixture()
    const doc = await trivistaReader.open(resource('map.tvf', bytes))
    const ds = await doc.openDataset('image')
    if (!ds.readSeries) throw Error('Missing series')
    const result = []
    for await (const b of ds.readSeries({
      axisId: 'wavelength',
      start: 1,
      length: 2,
      fixedIndices: [{ axisId: 'time', index: 1 }],
    })) {
      const view = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength)
      result.push(view.getFloat64(0), view.getFloat64(8))
    }
    expect(result).toEqual([5, 6])
    await doc.close?.()
  })
  it('checks the TriVista wavelength count against each spectrum', async () => {
    const xml =
      '<XmlMain><Documents><Document DocType="Spectra"><xDim Length="3"><Calibration Unit="Nanometer" ValueArray="3|400|407|410"/></xDim><yDim Length="1"/><zDim Length="1"/><Data><Frame xDim="3" yDim="1">0;12.5;17</Frame></Data></Document></Documents></XmlMain>'
    expect((await inspect(trivistaReader, 'scan.tvf', text(xml))).values).toEqual([0, 12.5, 17])
    await expect(
      inspect(trivistaReader, 'scan.tvf', text(xml.replace('3|400', '1|400'))),
    ).rejects.toThrow('count')
  })
  it('reads SPX counts beyond 32 bits and rejects overflow', async () => {
    const xml = spxFixture()
    const { values, axes } = await inspect(spxReader, 'scan.spx', text(xml))
    expect(values).toEqual([0, 4294967297, 15])
    expect(axes[0]?.coordinates).toMatchObject({ origin: -0.25, step: 0.01 })
    await expect(
      inspect(spxReader, 'scan.spx', text(xml.replace('4294967297', '18446744073709551616'))),
    ).rejects.toThrow('unsigned')
  })
  it('reads a multi-byte EID2 count and converts the energy scale to keV', async () => {
    const { axes, values } = await inspect(elidReader, 'eds.elid', instrumentFile('eds.elid'))
    expect(values).toEqual([1, 130, 0])
    expect(axes[0]?.coordinates).toMatchObject({ origin: -0.025, step: 0.01 })
  })
  it('retains SEMPER signed rows and verifies both Fortran record markers', async () => {
    const bytes = semperFixture()
    const { values, axes } = await inspect(semperReader, 'map.unf', bytes)
    expect(axes.map((a) => [a.id, a.length])).toEqual([
      ['y', 3],
      ['x', 2],
    ])
    expect(values).toEqual([-2, 0, 300, 5, 7, 255])
    bytes[44] = 5
    await expect(inspect(semperReader, 'map.unf', bytes)).rejects.toThrow('record length')
  })
  it('decodes TVIPS frame two without its per-frame header', async () => {
    const bytes = tvipsFixture()
    expect(
      (await inspect(tvipsReader, 'scan.tvips', bytes, [{ axisId: 'time', index: 1 }])).values,
    ).toEqual([0, 0, 0, 0, 0, 1025])
  })
  it('skips GE ADEPT headers and rejects missing samples', async () => {
    const bytes = geDetectorFixture()
    expect((await inspect(geDetectorReader, 'scan.ge', bytes)).values).toEqual([
      0, 0, 0, 65530, 0, 0,
    ])
    await expect(inspect(geDetectorReader, 'scan.ge', bytes.slice(0, -1))).rejects.toThrow()
  })
  it('reads uncalibrated Hamamatsu unsigned 32-bit samples as positive counts', async () => {
    const bytes = hamamatsuImgFixture()
    expect((await inspect(hamamatsuImgReader, 'scan.img', bytes)).values).toEqual([
      0, 0, 0, 0, 0, 4000000000,
    ])
  })
  it('sums KappaCCD readouts without uint16 wrap', async () => {
    const bytes = kcdFixture()
    expect((await inspect(kcdReader, 'scan.kcd', bytes)).values).toEqual([0, 0, 65537, 0, 0, 0])
  })
  it.each([true, false])('honors FIT2D little endian %s', async (little) => {
    const bytes = fit2dFixture(little)
    expect((await inspect(fit2dReader, 'scan.f2d', bytes)).values).toEqual([0, -1.25, 0, 0, 0, 0])
  })
  it('ignores FIT2D mask row padding and reads LSB first', async () => {
    const bytes = fit2dMaskFixture()
    const v = new DataView(bytes.buffer)
    expect((await inspect(fit2dMaskReader, 'scan.msk', bytes)).values).toEqual([1, 0, 1, 0, 1, 0])
    v.setUint32(16, 0xffffffff, true)
    await expect(inspect(fit2dMaskReader, 'scan.msk', bytes)).rejects.toThrow('length')
  })
  it('checks MPA map dimensions and payload length', async () => {
    const header = mpaFixture()
    expect((await inspect(mpaReader, 'a.mpa', text(`${header}4 6 7 9 1 2`))).values).toEqual([
      4, 6, 7, 9, 1, 2,
    ])
    await expect(inspect(mpaReader, 'a.mpa', text(`${header}1 2`))).rejects.toThrow('Truncated')
  })
  it('opens only the numeric Panta Rhei member', async () => {
    expect(
      (await inspect(pantaRheiReader, 'plane.prz', instrumentFile('plane.prz'))).values,
    ).toEqual([0, 1, 2, 3, 4, 5])
  })
  it('reads MINC1 unsigned stored bytes by Z position', async () => {
    const bytes = minc1Fixture()
    expect(
      (await inspect(minc1Reader, 'volume.mnc', bytes, [{ axisId: 'z', index: 1 }])).values,
    ).toEqual([4, 5, 255, 128])
  })
  it('reads MINC2 dimorder from dense HDF5 attributes', async () => {
    const doc = await minc2Reader.open(resource('dense.mnc', instrumentFile('dense.mnc')))
    const dataset = await doc.openDataset('image')
    expect(await planeValues(dataset, ['x', 'y'], [{ axisId: 'z', index: 1 }])).toEqual([
      12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23,
    ])
    await doc.close?.()
  })
  it('resolves an explicit ARINA segment and distinguishes scan and detector order', async () => {
    const master = resource('scan/arina_master.h5', instrumentFile('arina_master.h5'))
    const part = instrumentFile('arina_data.h5')
    const open = () =>
      arinaReader.open({
        ...master,
        companions: {
          async resolve(req) {
            expect(req).toEqual({ kind: 'relative-name', name: 'scan/arina_data.h5' })
            return { ...resource('scan/arina_data.h5', part).primary, id: 'data' }
          },
        },
      })
    const doc = await open()
    const dataset = await doc.openDataset('counts')
    expect(
      await planeValues(
        dataset,
        ['qy', 'qx'],
        [
          { axisId: 'x', index: 1 },
          { axisId: 'y', index: 0 },
        ],
      ),
    ).toEqual([12, 13, 14, 15, 16, 17])
    await doc.close?.()
    await expect(arinaReader.open(master)).rejects.toThrow('Missing ARINA')
    part.writeUInt32LE(65536, part.indexOf(Buffer.from([21, 0, 0, 0, 22, 0, 0, 0, 23, 0, 0, 0])))
    await expect(open()).rejects.toThrow('exceeds uint16')
  })
  it('unpacks GRIB1 bitmap gaps, IBM reference, binary and decimal scales', async () => {
    const bytes = grib1Fixture()
    expect((await inspect(grib1Reader, 'test.grb', bytes)).values).toEqual([
      0.3, 9999, 0.5, 0.7, 0.9, 1.1,
    ])
    bytes[78] = 2
    await expect(inspect(grib1Reader, 'test.grb', bytes)).rejects.toThrow('Short GRIB1')
  })
})
