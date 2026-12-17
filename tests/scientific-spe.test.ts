import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { rasterBlockToNumericTile } from '../src/scientific/numeric-tile.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { speReader } from '../src/scientific/readers/spe.ts'
import { readRegionSpectrum } from '../src/scientific/region-spectrum.ts'
import { reduceSpectralRange } from '../src/scientific/spectral.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = () => readFileSync('tests/fixtures/scientific-containers/regions.spe')
const footerOffset = 4100 + 3 * 28
const bytes = fixture()
const footer = bytes.toString('utf8', footerOffset)
const replaceXml = (search: string, replacement: string) =>
  Buffer.concat([bytes.subarray(0, footerOffset), Buffer.from(footer.replace(search, replacement))])
const open = (source: ImageSource) =>
  new ScientificReaderRegistry([speReader]).open({ primary: { id: 'camera', source } })
const read = (data: Uint8Array) => open(new MemorySource(data))

const plane = async (dataset: ScientificDataset, request: ScientificPlaneReadRequest) => {
  const values: number[] = []
  for await (const block of dataset.readPlane(request)) {
    const tile = rasterBlockToNumericTile(block)
    for (const value of tile.data) values.push(Number(value))
    tile.release()
  }
  return values
}
const frame = (index: number): ScientificPlaneReadRequest => ({
  displayAxes: ['x', 'y'],
  fixedIndices: [{ axisId: 'frame', index }],
})
const rows: ScientificPlaneReadRequest = { displayAxes: ['y', 'frame'], fixedIndices: [] }

describe('Princeton Instruments SPE 3', () => {
  it('resolves calibration ids for two non-square ROIs and skips frame tracking numbers', async () => {
    const doc = await read(bytes)
    expect(doc.metadata).toMatchObject({ frames: 3, frameStride: 28, frameSize: 20, footerOffset })
    expect(doc.datasets.map(({ id }) => id)).toEqual(['roi/0', 'roi/1'])
    const a = await doc.openDataset('roi/0')
    const b = await doc.openDataset('roi/1')
    expect(a.descriptor.axes[0]).toMatchObject({
      kind: 'spectral',
      unit: 'nm',
      length: 4,
      coordinates: { type: 'lookup', values: [502, 504, 506, 508] },
      calibration: { kind: 'embedded' },
    })
    expect(b.descriptor).toMatchObject({
      sampleType: 'uint16',
      axes: [
        {
          id: 'x',
          kind: 'spectral',
          unit: 'nm',
          coordinates: { type: 'lookup', values: [501, 505, 509] },
          calibration: { kind: 'derived', resourceId: 'camera' },
        },
        { id: 'y', unit: 'pixel', coordinates: { type: 'linear', origin: 2, step: 3 } },
        { id: 'frame', length: 3, kind: 'index' },
      ],
      metadata: {
        spe: {
          regionOffset: 8,
          sensor: { x: 1, y: 1, width: 6, height: 6, xBinning: 2, yBinning: 3 },
        },
      },
    })
    expect(await plane(a, frame(2))).toEqual([121, 122, 123, 124])
    expect(await plane(b, frame(0))).toEqual([1, 2, 3, 4, 5, 6])
    expect(await plane(b, frame(2))).toEqual([21, 22, 23, 24, 25, 26])
    expect(
      await plane(b, { displayAxes: ['x', 'frame'], fixedIndices: [{ axisId: 'y', index: 1 }] }),
    ).toEqual([4, 5, 6, 14, 15, 16, 24, 25, 26])
  })

  it('extracts calibrated spectra over detector rows and frames and sums a wavelength window', async () => {
    const b = await (await read(bytes)).openDataset('roi/1')
    const trace = await readRegionSpectrum(b, { ...rows, spectralAxis: 'x', reduction: 'mean' })
    expect(trace.coordinateUnit).toBe('nm')
    expect([...trace.coordinates]).toEqual([501, 505, 509])
    expect([...trace.values]).toEqual([12.5, 13.5, 14.5])
    const map = reduceSpectralRange(b, { spectralAxis: 'x', from: 501, to: 505, reduction: 'sum' })
    expect(await plane(map, rows)).toEqual([3, 9, 23, 29, 43, 49])
  })

  it('reads only the requested samples within the final region on a borrowing source', async () => {
    const scratch = new Uint8Array(4100)
    const reads: number[][] = []
    const doc = await open({
      size: bytes.length,
      async read(start, length) {
        reads.push([start, length])
        scratch.fill(0)
        scratch.set(bytes.subarray(start, start + length))
        return scratch.subarray(0, length)
      },
    })
    const b = await doc.openDataset('roi/1')
    expect(
      reads.every(([start = 0, length = 0]) => start + length <= 4100 || start >= footerOffset),
    ).toBe(true)
    reads.length = 0
    expect(await plane(b, { ...frame(2), x: 1, y: 1, width: 2, height: 1 })).toEqual([25, 26])
    expect(reads).toEqual([[4172, 4]])
    await expect(plane(b, frame(3))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(plane(b, { ...frame(0), signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toHaveLength(1)
  })

  it('reads native float32 stitched spectra with a direct descending XML calibration', async () => {
    const data = Buffer.from(bytes.subarray(0, 4112))
    data.writeBigUInt64LE(4112n, 678)
    data.writeUInt16LE(0, 108)
    data.writeFloatLE(2.5, 4100)
    data.writeFloatLE(-1.25, 4104)
    data.writeFloatLE(31.125, 4108)
    const xml =
      '<SpeFormat version="3.0"><DataFormat><DataBlock type="Frame" count="1" size="12" stride="12" pixelFormat="MonochromeFloating32" calibrations="1">' +
      '<DataBlock type="Region" count="1" width="3" height="1" size="12" stride="12"/></DataBlock></DataFormat>' +
      '<Calibrations><WavelengthMapping id="1"><Wavelength>550.5,515,490</Wavelength></WavelengthMapping></Calibrations></SpeFormat>'
    const image = await (await read(Buffer.concat([data, Buffer.from(xml)]))).openDataset('roi/0')
    expect(image.descriptor.sampleType).toBe('float32')
    expect(image.descriptor.axes[0]?.coordinates).toEqual({
      type: 'lookup',
      values: [550.5, 515, 490],
    })
    expect(await plane(image, frame(0))).toEqual([2.5, -1.25, 31.125])
  })

  it('keeps missing or nonphysical wavelength maps separate from sensor coordinates', async () => {
    for (const data of [
      replaceXml(' calibrations="1"', ''),
      replaceXml('498,500', '-12,500'),
      replaceXml('498,500', '502,500'),
    ]) {
      const b = await (await read(data)).openDataset('roi/1')
      expect(b.descriptor.axes[0]).toMatchObject({
        kind: 'space',
        unit: 'pixel',
        coordinates: { origin: 1.5, step: 2 },
      })
      expect(() =>
        reduceSpectralRange(b, { spectralAxis: 'x', from: 501, to: 505, reduction: 'sum' }),
      ).toThrow(/calibrated/)
    }
    const untrusted = await (await read(replaceXml('498,500', '-12,-10'))).openDataset('roi/1')
    expect(untrusted.descriptor.metadata?.spe).toMatchObject({
      unverifiedWavelengths: [246, 505, 509],
    })
  })

  it('rejects inconsistent frame extents, incorrect binning and broken calibration references', async () => {
    for (const data of [
      replaceXml('stride="28"', 'stride="26"'),
      replaceXml('size="20"', 'size="22"'),
      replaceXml('width="4"', 'width="5"'),
      replaceXml('xBinning="2"', 'xBinning="1"'),
      replaceXml('id="4"', 'id="3"'),
      replaceXml('2,4', '2,5'),
      replaceXml('510,512', '510'),
      replaceXml('510,512', '510,NaN'),
      replaceXml('<SpeFormat', '<!DOCTYPE a SYSTEM "bad"><SpeFormat'),
    ])
      await expect(read(data)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('bounds footer offsets and rejects unsupported formats and orientations', async () => {
    const bad = fixture()
    bad.writeBigUInt64LE(2n ** 63n, 678)
    await expect(read(bad)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const legacy = fixture()
    legacy.writeFloatLE(2.5, 1992)
    await expect(read(legacy)).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
    await expect(
      speReader.open({ primary: { id: 'v2', source: new MemorySource(legacy) } }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    for (const data of [
      replaceXml('MonochromeUnsigned16', 'RGB24'),
      replaceXml('orientation="Normal"', 'orientation="FlippedHorizontally"'),
      replaceXml('<Wavelength>', '<Wavelength unit="eV">'),
    ])
      await expect(read(data)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    await expect(
      open({
        size: footerOffset + 4194305,
        async read(start, length) {
          return bytes.subarray(start, start + length)
        },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})
