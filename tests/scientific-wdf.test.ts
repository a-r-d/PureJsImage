import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { wdfReader } from '../src/scientific/readers/wdf.ts'
import { reduceSpectralRange } from '../src/scientific/spectral.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = () => readFileSync('tests/fixtures/scientific-containers/raman.wdf')
const open = async (source: ImageSource) => {
  const registry = new ScientificReaderRegistry([wdfReader])
  const doc = await registry.open({ primary: { id: 'map', source, name: 'unnamed.bin' } })
  return doc.openDataset('image')
}
const plane = async (
  dataset: ScientificDataset,
  shift: number,
  x = 0,
  y = 0,
  signal?: AbortSignal,
) => {
  const result = new Float32Array((3 - x) * (2 - y))
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [{ axisId: 'shift', index: shift }],
    x,
    y,
    width: 3 - x,
    height: 2 - y,
    ...(signal ? { signal } : {}),
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let j = 0; j < block.height; j++)
      for (let i = 0; i < block.width; i++) {
        result[(block.y + j - y) * (3 - x) + block.x + i - x] = view.getFloat32(
          j * block.stride + i * 4,
        )
      }
    block.release?.()
  }
  return [...result]
}
const spectrum = async (
  dataset: ScientificDataset,
  x: number,
  y: number,
  start = 0,
  length = 4,
) => {
  if (!dataset.readSeries) throw new Error('Missing spectral read')
  const values: number[] = []
  for await (const block of dataset.readSeries({
    axisId: 'shift',
    fixedIndices: [
      { axisId: 'y', index: y },
      { axisId: 'x', index: x },
    ],
    start,
    length,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let i = 0; i < block.length; i++) values[block.start + i - start] = view.getFloat32(i * 4)
    block.release?.()
  }
  return values
}

describe('Renishaw WiRE WDF', () => {
  it('reverses descending time-series spectra together with their Raman shifts', async () => {
    const header = fixture().subarray(0, 512)
    header.writeUInt32LE(2, 132)
    header.writeUInt32LE(3, 60)
    header.writeUInt32LE(3, 88)
    header.writeUInt32LE(1, 92)
    header.writeBigUInt64LE(2n, 64)
    header.writeBigUInt64LE(2n, 72)
    const block = (name: string, size: number) => {
      const buf = Buffer.alloc(size + 16)
      buf.write(name)
      buf.writeBigUInt64LE(BigInt(buf.length), 8)
      return buf
    }
    const origins = block('ORGN', 44)
    origins.writeUInt32LE(1, 16)
    origins.writeUInt32LE(11, 20)
    origins.writeUInt32LE(24, 24)
    origins.writeBigUInt64LE(12500000n, 52)
    const data = block('DATA', 24)
    const list = block('XLST', 20)
    list.writeUInt32LE(1, 16)
    list.writeUInt32LE(1, 20)
    for (let i = 0; i < 3; i++) list.writeFloatLE(300 - 100 * i, 24 + i * 4)
    for (let i = 0; i < 6; i++) data.writeFloatLE(i + 1, 16 + i * 4)
    const source = new MemorySource(Buffer.concat([header, origins, list, data]))
    const doc = await wdfReader.open({ primary: { id: 'trace', source } })
    const ds = await doc.openDataset('spectra')
    expect(ds.descriptor.axes).toMatchObject([
      { id: 'shift', coordinates: { values: [100, 200, 300] } },
      { id: 'time', coordinates: { values: [0, 1.25] } },
    ])
    const values = []
    for await (const b of ds.readPlane({
      displayAxes: ['shift', 'time'],
      fixedIndices: [],
      x: 1,
      width: 2,
    })) {
      const view = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength)
      for (let i = 0; i < b.data.byteLength; i += 4) values.push(view.getFloat32(i))
      b.release?.()
    }
    expect(values).toEqual([2, 1, 5, 4])
  })

  it('uses physical coordinates and native float values for Y-fast maps and point spectra', async () => {
    const data = fixture()
    const dataset = await open(new MemorySource(data))
    expect(dataset.descriptor).toMatchObject({
      sampleType: 'float32',
      components: [{ kind: 'intensity', unit: 'counts' }],
      axes: [
        { id: 'x', length: 3, unit: 'µm', coordinates: { origin: -2, step: 2 } },
        { id: 'y', length: 2, unit: 'µm', coordinates: { origin: 10, step: 3 } },
        {
          id: 'shift',
          length: 4,
          kind: 'spectral',
          unit: 'cm⁻¹',
          coordinates: { type: 'lookup', values: [500, 525, 575, 610] },
          calibration: { kind: 'embedded', locator: 'XLST' },
        },
      ],
    })
    expect(await spectrum(dataset, 0, 0)).toEqual([1, 11, 21, 31])
    expect(await spectrum(dataset, 2, 1)).toEqual([6, 16, 26, 36])
    expect(await plane(dataset, 1)).toEqual([11, 12, 13, 14, 15, 16])
    expect(await plane(dataset, 2, 1, 1)).toEqual([25, 26])
  })
  it.each(['sum', 'mean'] as const)(
    'computes a calibrated, cropped band %s across columns',
    async (reduction) => {
      const source = await open(new MemorySource(fixture()))
      const result = reduceSpectralRange(source, {
        spectralAxis: 'shift',
        from: 520,
        to: 580,
        reduction,
      })
      expect(result.sourceIndices).toEqual([1, 2])
      const values: number[] = []
      for await (const block of result.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [],
        x: 1,
        width: 2,
      })) {
        const data = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        for (let y = 0; y < block.height; y++) {
          for (let x = 0; x < block.width; x++) {
            values[(block.y + y) * 2 + block.x + x - 1] = data.getFloat64(y * block.stride + x * 8)
          }
        }
        block.release?.()
      }
      expect(values).toEqual(reduction === 'sum' ? [34, 36, 40, 42] : [17, 18, 20, 21])
    },
  )
  it('respects X-fast origin records and preserves reversed Raman order', async () => {
    const data = fixture()
    data.writeUInt32LE(0, data.indexOf('WMAP') + 16)
    const origins = data.indexOf('ORGN') + 44
    for (let point = 0; point < 6; point++) {
      data.writeDoubleLE(-2 + 2 * (point % 3), origins + point * 8)
      data.writeDoubleLE(10 + 3 * Math.floor(point / 3), origins + 72 + point * 8)
    }
    const axis = data.indexOf('XLST')
    data.writeUInt32LE(3, axis + 20)
    data.writeFloatLE(20000, 156)
    for (const [i, lambda] of [625, 600, 550, 500].entries())
      data.writeFloatLE(lambda, axis + 24 + i * 4)
    const dataset = await open(new MemorySource(data))
    expect(dataset.descriptor.metadata?.wdf).toMatchObject({
      fastAxis: 'x',
      wavelengthsNm: [625, 600, 550, 500],
      laserWavenumber: 20000,
    })
    expect(dataset.descriptor.axes[2]).toMatchObject({
      coordinates: { type: 'lookup', values: [4000, 20000 - 1e7 / 600, 20000 - 1e7 / 550, 0] },
      calibration: { kind: 'derived' },
    })
    // The stored values are unchanged. The second spectrum is now at (1,0).
    expect(await plane(dataset, 0)).toEqual([1, 4, 2, 5, 3, 6])
    expect(await spectrum(dataset, 1, 0)).toEqual([4, 14, 24, 34])
    expect(await plane(dataset, 3, 1)).toEqual([34, 32, 33, 36])
  })
  it('skips DATA during open and reads only the requested series span from a borrowing source', async () => {
    const data = fixture()
    const reused = new Uint8Array(512)
    const reads: number[][] = []
    const dataset = await open({
      size: data.length,
      async read(offset, length) {
        reads.push([offset, length])
        reused.fill(0)
        reused.set(data.subarray(offset, offset + length))
        return reused.subarray(0, Math.min(length, data.length - offset))
      },
    })
    const first = data.indexOf('DATA') + 16
    expect(
      reads.every(([offset = 0, length = 0]) => offset + length <= first || offset >= first + 96),
    ).toBe(true)
    reads.length = 0
    expect(await spectrum(dataset, 2, 1, 1, 2)).toEqual([16, 26])
    expect(reads).toEqual([[first + 5 * 16 + 4, 8]])
    await expect(plane(dataset, 1, 0, 0, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toHaveLength(1)
  })
  it('rejects serpentine and inconsistent scans and interrupted acquisitions', async () => {
    const serpentine = fixture()
    serpentine.writeUInt32LE(4, serpentine.indexOf('WMAP') + 16)
    const irregular = fixture()
    irregular.writeDoubleLE(-1, irregular.indexOf('ORGN') + 44 + 8)
    const incomplete = fixture()
    incomplete.writeBigUInt64LE(5n, 72)
    const swapped = fixture()
    swapped.writeUInt32LE(0, swapped.indexOf('WMAP') + 16)
    for (const file of [serpentine, irregular, incomplete, swapped]) {
      await expect(open(new MemorySource(file))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    }
  })
  it('rejects duplicate blocks, invalid dimensions and unsafe lengths before reading the samples', async () => {
    const file = fixture()
    const duplicate = Buffer.concat([file, file.subarray(file.indexOf('WMAP'))])
    const shape = fixture()
    shape.writeUInt32LE(4, shape.indexOf('WMAP') + 48)
    const badSize = fixture()
    badSize.writeBigUInt64LE(0n, badSize.indexOf('DATA') + 8)
    const wrongCount = fixture()
    wrongCount.writeUInt32LE(3, 92)
    for (const bytes of [duplicate, shape, badSize, wrongCount, file.subarray(0, -1)]) {
      await expect(open(new MemorySource(bytes))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    const huge = fixture()
    huge.writeBigUInt64LE(2n ** 63n, huge.indexOf('DATA') + 8)
    await expect(open(new MemorySource(huge))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const tooMany = fixture()
    tooMany.writeUInt32LE(65537, 60)
    tooMany.writeUInt32LE(65537, 88)
    await expect(open(new MemorySource(tooMany))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
  it('keeps channel counts accessible without assigning a unit to an uncalibrated map', async () => {
    const bytes = fixture()
    bytes.writeUInt32LE(0, bytes.indexOf('XLST') + 20)
    const raw = await open(new MemorySource(bytes))
    const axis = raw.descriptor.axes.find((a) => a.id === 'shift')
    expect(axis?.unit).toBeUndefined()
    expect(axis?.coordinates).toEqual({ type: 'index' })
    expect(await plane(raw, 1)).toEqual(await plane(await open(new MemorySource(fixture())), 1))
  })
  it('rejects invalid coordinates, missing wavelength calibration and unsupported intensity units', async () => {
    const nan = fixture()
    nan.writeFloatLE(Number.NaN, nan.indexOf('XLST') + 24)
    const missing = fixture()
    missing.writeUInt32LE(3, missing.indexOf('XLST') + 20)
    missing.writeFloatLE(0, 156)
    for (const file of [nan, missing])
      await expect(open(new MemorySource(file))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const unit = fixture()
    unit.writeUInt32LE(3, 152)
    await expect(open(new MemorySource(unit))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })
})
