import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { rasterBlockToNumericTile } from '../src/scientific/numeric-tile.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { sifReader } from '../src/scientific/readers/sif.ts'
import { readRegionSpectrum } from '../src/scientific/region-spectrum.ts'
import { reduceSpectralRange } from '../src/scientific/spectral.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const bytes = readFileSync('tests/fixtures/scientific-containers/sequence.sif')
const dataOffset = 2721
const header = bytes.toString('latin1', 0, dataOffset)
const edit = (modified: string) =>
  Buffer.concat([Buffer.from(modified, 'latin1'), bytes.subarray(dataOffset)])
const open = (source: ImageSource) =>
  new ScientificReaderRegistry([sifReader]).open({ primary: { id: 'camera', source } })
const read = (data: Uint8Array) => open(new MemorySource(data))
const frame = (index: number): ScientificPlaneReadRequest => ({
  displayAxes: ['x', 'y'],
  fixedIndices: [{ axisId: 'frame', index }],
})
const rows: ScientificPlaneReadRequest = { displayAxes: ['y', 'frame'], fixedIndices: [] }

const plane = async (dataset: ScientificDataset, request: ScientificPlaneReadRequest) => {
  const values: number[] = []
  for await (const block of dataset.readPlane(request)) {
    const tile = rasterBlockToNumericTile(block)
    for (const value of tile.data) values.push(Number(value))
    tile.release()
  }
  return values
}

describe('Andor SIF', () => {
  it('keeps acquisition metadata and float32 frames in stored order', async () => {
    const doc = await read(bytes)
    expect(doc.metadata).toMatchObject({
      version: 65567,
      model: 'TestCam',
      softwareVersion: '4.30.30013.0',
      serialNumber: 1234,
      temperatureCelsius: -62.5,
      exposureSeconds: 0.125,
      accumulations: 1,
      frames: 3,
      timestamps: [0, 200000, 400000],
      dataOffset,
      trailingBytes: 8,
    })
    const data = await doc.openDataset('image')
    expect(data.descriptor).toMatchObject({
      sampleType: 'float32',
      components: [{ unit: 'counts' }],
      axes: [
        {
          id: 'x',
          length: 4,
          kind: 'spectral',
          unit: 'nm',
          coordinates: { type: 'lookup', values: [500, 501, 502, 503] },
          calibration: { kind: 'derived', resourceId: 'camera' },
        },
        { id: 'y', length: 2, kind: 'space' },
        { id: 'frame', length: 3, kind: 'index' },
      ],
    })
    expect(await plane(data, frame(0))).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(await plane(data, frame(2))).toEqual([21, 22, 23, 24, 25, 26, 27, 28])
    const extra = edit(header.replace('400000\n0\n', '400000\n1\n0\n20\n40\n'))
    extra.writeFloatLE(-0.125, extra.length - 12)
    const revised = await read(extra)
    expect(revised.metadata).toMatchObject({ extended: [0, 20, 40] })
    expect(await plane(await revised.openDataset('image'), frame(2))).toEqual([
      21, 22, 23, 24, 25, 26, 27, -0.125,
    ])
  })

  it('resolves one-based wavelengths for row spectra and frame-by-frame band sums', async () => {
    const data = await (await read(bytes)).openDataset('image')
    const trace = await readRegionSpectrum(data, { ...rows, spectralAxis: 'x', reduction: 'mean' })
    expect(trace.coordinateUnit).toBe('nm')
    expect([...trace.coordinates]).toEqual([500, 501, 502, 503])
    expect([...trace.values]).toEqual([13, 14, 15, 16])
    const map = reduceSpectralRange(data, {
      spectralAxis: 'x',
      from: 501,
      to: 502,
      reduction: 'sum',
    })
    expect(await plane(map, rows)).toEqual([5, 13, 25, 33, 45, 53])
    const descending = await read(edit(header.replace('499 1 0 0', '520 -2 0.125 0')))
    expect((await descending.openDataset('image')).descriptor.axes[0]?.coordinates).toEqual({
      type: 'lookup',
      values: [518.125, 516.5, 515.125, 514],
    })
  })

  it('keeps individual frame coefficients separate from shared spectral axes', async () => {
    const records = [410, 510, 610]
      .map((origin, index) => `Calibration data for frame ${index + 1} : ${origin}, 0.5, 0, 0\r\n`)
      .join('')
    const raw = edit(header.replace('\0'.repeat(2048), records.padEnd(2048, '\0')))
    const doc = await read(raw)
    expect(doc.metadata).toMatchObject({
      frameCoefficients: [
        [410, 0.5, 0, 0],
        [510, 0.5, 0, 0],
        [610, 0.5, 0, 0],
      ],
    })
    const image = await doc.openDataset('image')
    expect(image.descriptor.axes[0]).toMatchObject({
      kind: 'space',
      coordinates: { type: 'index' },
    })
    expect(() =>
      reduceSpectralRange(image, { spectralAxis: 'x', from: 501, to: 502, reduction: 'sum' }),
    ).toThrow(/calibrated/)
    expect(await plane(image, frame(2))).toEqual([21, 22, 23, 24, 25, 26, 27, 28])
    await expect(
      read(
        edit(header.replace('\0'.repeat(2048), records.split('\r\n')[0]?.padEnd(2048, '\0') ?? '')),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('allows binned pixel images without assigning the spectral calibration', async () => {
    const binned = header
      .replace(' 4 2 12', ' 8 4 12')
      .replace('65541 1 2 4 1', '65541 1 4 8 1')
      .replace('65538 1 2 4 1 1 1 0', '65538 1 4 8 1 2 2 0')
    await expect(read(edit(binned))).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    const pixels = binned
      .replace('65540 \x02', '65540 \x01')
      .replace('10\nWavelength6', '12\nPixel number6')
    const doc = await read(edit(pixels))
    expect(doc.metadata).toMatchObject({ region: { xBinning: 2, yBinning: 2 } })
    const image = await doc.openDataset('image')
    expect(image.descriptor.axes[0]).toMatchObject({ kind: 'space', length: 4 })
    expect(await plane(image, frame(1))).toEqual([11, 12, 13, 14, 15, 16, 17, 18])
  })

  it('reads only the selected detector row segment after opening a borrowing source', async () => {
    const scratch = new Uint8Array(2048)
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
    const data = await doc.openDataset('image')
    reads.length = 0
    expect(await plane(data, { ...frame(2), x: 1, y: 1, width: 2, height: 1 })).toEqual([26, 27])
    expect(reads).toEqual([[dataOffset + 84, 8]])
    await expect(plane(data, frame(3))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(plane(data, { ...frame(1), signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toHaveLength(1)
  })

  it('rejects inconsistent regions, truncation, bad calibration and incorrect frame boundaries', async () => {
    const shifted = Buffer.from(bytes)
    shifted[bytes.length - 8] = 65
    for (const data of [
      shifted,
      bytes.subarray(0, bytes.length - 15),
      edit(header.replace(' 4 2 12', ' 4 2 22')),
      edit(header.replace('65538 2048', '65538 2047')),
      edit(header.replace('3 1 24 8', '3 1 16 8')),
      edit(header.replace('4 1 1 1 0', '4 1 1 3 0')),
      edit(header.replace('4 1 1 1 0', '4 1 1 0 0')),
      edit(header.replace('499 1 0 0', '0 NaN 0 0')),
      edit(header.replace('499 1 0 0', '499 0 0 0')),
      edit(header.replace('499 1 0 0', '499 -4 1 0')),
      edit(header.replace('499 1 0 0', '0 -1 0 0')),
    ])
      await expect(read(data)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('bounds metadata and rejects ambiguous versions, timestamp records and units', async () => {
    for (const value of [
      header.replace('65567', '65599'),
      header.replace('65538 1\n', '65538 2\n'),
      header.replace('3 1 24 8', '3 2 24 8'),
      header.replace('Wavelength', 'RamanShift'),
      header.replace('400000\n0\n', '400000\n2\n'),
    ])
      await expect(read(edit(value))).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    for (const value of [
      header.replace('65538 2048', '65538 65537'),
      header.replace('TestCam', 'A'.repeat(8192)),
      header.replace('3 1 24 8', '65537 1 524296 8'),
    ])
      await expect(read(edit(value))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})
