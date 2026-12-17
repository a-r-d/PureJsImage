import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { nanonis3dsReader } from '../src/scientific/readers/nanonis-3ds.ts'
import { nearestSpectralChannel, reduceSpectralRange } from '../src/scientific/spectral.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = () => readFileSync('tests/fixtures/scientific-containers/bias.3ds')
const offset = fixture().length - 6 * 60
const replaceHeader = (key: string, replacement: string) => {
  const data = fixture()
  const header = data.toString('latin1', 0, offset).replace(key, replacement)
  return Buffer.concat([Buffer.from(header, 'latin1'), data.subarray(offset)])
}
const sweep = (data: Buffer, point: number, start: number, end: number) => {
  const record = offset + point * 60
  data.writeFloatBE(start, record)
  data.writeFloatBE(end, record + 4)
  for (let k = 0; k < 5; k++)
    data.writeFloatBE(start + ((end - start) * k) / 4, record + 40 + k * 4)
}

const registry = new ScientificReaderRegistry([nanonis3dsReader])
const open = (source: ImageSource) =>
  registry.open({ primary: { id: 'grid', name: 'unknown.bin', source } })
const read = (data: Uint8Array) => open(new MemorySource(data))

const plane = async (
  dataset: ScientificDataset,
  fixedIndices: ScientificPlaneReadRequest['fixedIndices'] = [],
  x = 0,
  y = 0,
  signal?: AbortSignal,
) => {
  const values: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices,
    x,
    y,
    ...(signal ? { signal } : {}),
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let row = 0; row < block.height; row++)
      for (let column = 0; column < block.width; column++) {
        const base = row * block.stride
        values[(block.y + row - y) * (3 - x) + column + block.x - x] =
          block.format.sampleType === 'float32'
            ? view.getFloat32(base + column * 4)
            : view.getFloat64(base + column * 8)
      }
    block.release?.()
  }
  return values
}

const curve = async (
  dataset: ScientificDataset,
  x: number,
  y: number,
  axisId = 'bias',
  start = 0,
  length = 5,
) => {
  if (!dataset.readSeries) throw new Error('Missing Nanonis series')
  const values: number[] = []
  for await (const block of dataset.readSeries({
    axisId,
    start,
    length,
    fixedIndices: [
      { axisId: 'y', index: y },
      { axisId: 'x', index: x },
    ],
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let i = 0; i < block.length; i++) values[block.start + i - start] = view.getFloat32(i * 4)
    block.release?.()
  }
  return values
}

describe('Nanonis 3DS bias grids', () => {
  it('reads calibrated descending spectra, per-point limits and the map nearest a selected bias', async () => {
    const doc = await read(fixture())
    expect(doc.metadata).toMatchObject({ width: 3, height: 2, points: 5, sharedSweep: true })
    expect(doc.datasets.map(({ id, name }) => [id, name])).toEqual([
      ['channel/0', 'Current (A)'],
      ['channel/1', 'Bias (V)'],
      ['sweep/start', 'Sweep Start (V)'],
      ['sweep/end', 'Sweep End (V)'],
    ])
    const current = await doc.openDataset('channel/0')
    expect(current.descriptor).toMatchObject({
      sampleType: 'float32',
      components: [{ kind: 'scalar', unit: 'A' }],
      axes: [
        {
          id: 'x',
          unit: 'm',
          length: 3,
          coordinates: { type: 'lookup', values: [Math.fround(-2e-9), 0, Math.fround(2e-9)] },
        },
        {
          id: 'y',
          unit: 'm',
          length: 2,
          coordinates: { type: 'lookup', values: [Math.fround(8e-9), Math.fround(12e-9)] },
        },
        {
          id: 'bias',
          unit: 'V',
          kind: 'spectral',
          coordinates: { type: 'lookup', values: [0.5, 0.25, 0, -0.25, -0.5] },
          calibration: { kind: 'embedded', resourceId: 'grid', locator: 'Bias (V)' },
        },
      ],
    })
    expect(await curve(current, 0, 0)).toEqual([1, 11, 21, 31, 41])
    expect(await curve(current, 2, 1)).toEqual([6, 16, 26, 36, 46])
    const bias = nearestSpectralChannel(current, 0.21, 'bias')
    expect(bias).toMatchObject({ channel: 1, selected: 0.25, unit: 'V' })
    expect(await plane(current, [{ axisId: 'bias', index: bias.channel }])).toEqual([
      11, 12, 13, 14, 15, 16,
    ])
    expect(await plane(current, [{ axisId: 'bias', index: 4 }], 1, 1)).toEqual([45, 46])
    const start = await doc.openDataset('sweep/start')
    expect(start.descriptor.components[0]?.unit).toBe('V')
    expect(start.readSeries).toBeUndefined()
    expect(await plane(start)).toEqual([0.5, 0.5, 0.5, 0.5, 0.5, 0.5])
    expect(await plane(await doc.openDataset('sweep/end'), [], 2, 1)).toEqual([-0.5])
  })

  it('preserves ascending order and reduces an inclusive physical window with the selected units', async () => {
    const data = fixture()
    for (let point = 0; point < 6; point++) sweep(data, point, -0.5, 0.5)
    const current = await (await read(data)).openDataset('channel/0')
    expect(nearestSpectralChannel(current, -0.25, 'bias').channel).toBe(1)
    const window = { spectralAxis: 'bias', from: -0.25, to: 0.25 }
    const sum = reduceSpectralRange(current, { ...window, reduction: 'sum' })
    expect(sum.sourceIndices).toEqual([1, 2, 3])
    expect(sum.descriptor.components[0]?.unit).toBe('A')
    expect(await plane(sum)).toEqual([63, 66, 69, 72, 75, 78])
    const mean = reduceSpectralRange(current, { ...window, reduction: 'mean' })
    expect(await plane(mean, [], 1)).toEqual([22, 23, 25, 26])
  })

  it('keeps varying limits and directions local and exposes the corresponding bias series', async () => {
    const data = fixture()
    sweep(data, 4, -0.25, 0.75)
    const doc = await read(data)
    const current = await doc.openDataset('channel/0')
    expect(doc.metadata.sharedSweep).toBe(false)
    expect(current.descriptor.axes[2]).toMatchObject({
      id: 'sample',
      kind: 'index',
      coordinates: { type: 'index' },
    })
    expect(current.descriptor.metadata?.nanonis3ds).toEqual({
      biasDataset: 'channel/1',
      startDataset: 'sweep/start',
      endDataset: 'sweep/end',
    })
    expect(await plane(await doc.openDataset('sweep/start'), [], 0, 1)).toEqual([0.5, -0.25, 0.5])
    expect(await plane(await doc.openDataset('sweep/end'), [], 0, 1)).toEqual([-0.5, 0.75, -0.5])
    expect(await curve(await doc.openDataset('channel/1'), 1, 1, 'sample')).toEqual([
      -0.25, 0, 0.25, 0.5, 0.75,
    ])
    expect(await curve(current, 1, 1, 'sample')).toEqual([5, 15, 25, 35, 45])
    expect(await plane(current, [{ axisId: 'sample', index: 2 }])).toEqual([21, 22, 23, 24, 25, 26])
    expect(() =>
      reduceSpectralRange(current, {
        spectralAxis: 'sample',
        from: -0.25,
        to: 0.25,
        reduction: 'sum',
      }),
    ).toThrow(/calibrated/)
    await expect(plane(current, [{ axisId: 'bias', index: 1 }])).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    const sameEnds = fixture()
    sameEnds.writeFloatBE(1e-8, offset + 5 * 60 + 48)
    expect((await read(sameEnds)).metadata.sharedSweep).toBe(false)
  })

  it('handles a split header marker, skips unrelated vectors on open and reads precise crops from a borrowing source', async () => {
    const marker = ':HEADER_END:'
    const padding = 'Comment='.padEnd(4088 - fixture().indexOf(marker) - 2, 'µ')
    const data = replaceHeader(marker, `${padding}\r\n${marker}`)
    const first = data.length - 360
    const reads: number[][] = []
    const scratch = new Uint8Array(4096)
    const doc = await open({
      size: data.length,
      async read(offset, length) {
        reads.push([offset, length])
        scratch.fill(0)
        scratch.set(data.subarray(offset, offset + length))
        return scratch.subarray(0, length)
      },
    })
    const current = await doc.openDataset('channel/0')
    expect(reads.filter(([start = 0]) => start >= first)).toEqual(
      Array.from({ length: 6 }, (_, i) => [
        [first + i * 60, 16],
        [first + i * 60 + 40, 20],
      ]).flat(),
    )
    reads.length = 0
    expect(await curve(current, 2, 1, 'bias', 1, 2)).toEqual([16, 26])
    expect(await plane(current, [{ axisId: 'bias', index: 4 }], 2, 1)).toEqual([46])
    expect(reads).toEqual([
      [first + 5 * 60 + 24, 8],
      [first + 5 * 60 + 36, 4],
    ])
    await expect(
      plane(current, [{ axisId: 'bias', index: 1 }], 0, 0, AbortSignal.abort()),
    ).rejects.toMatchObject({ name: 'AbortError' })
    await expect(curve(current, 2, 1, 'bias', 4, 2)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    expect(reads).toHaveLength(2)
  })

  it('splits wide row spans and preserves the raw sample bits in each block', async () => {
    const original = fixture()
    const header = Buffer.from(
      original
        .toString('latin1', 0, offset)
        .replace('Points=5', 'Points=65536')
        .replace('size (bytes)=40', 'size (bytes)=524288'),
    )
    const stride = 524288 + 20
    const data = Buffer.alloc(header.length + 6 * stride)
    data.set(header)
    for (let p = 0; p < 6; p++) {
      const start = header.length + p * stride
      data.set(original.subarray(offset + p * 60, offset + p * 60 + 24), start)
      for (let k = 0; k < 65536; k++)
        data.writeFloatBE(0.5 - k / 65535, start + 20 + 262144 + k * 4)
    }
    data.writeUInt32BE(0x7fc00017, header.length + stride + 20)
    data.writeFloatBE(-0, header.length + stride * 5 + 20)
    let largest = 0
    const doc = await open({
      size: data.length,
      async read(start, length) {
        largest = Math.max(largest, length)
        return data.subarray(start, start + length)
      },
    })
    const current = await doc.openDataset('channel/0')
    const raw: number[] = []
    for await (const block of current.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'bias', index: 0 }],
    })) {
      const bytes = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let k = 0; k < block.width; k++) raw.push(bytes.getUint32(k * 4))
      block.release?.()
    }
    expect(raw).toEqual([0x3f800000, 0x7fc00017, 0x40400000, 0x40800000, 0x40a00000, 0x80000000])
    expect(largest).toBeLessThanOrEqual(1_048_576)
  })

  it('stops scanning per-point calibration when opening is cancelled', async () => {
    const data = fixture()
    const controller = new AbortController()
    let reads = 0
    const source: ImageSource = {
      size: data.length,
      async read(start, length) {
        if (start >= offset) {
          reads++
          controller.abort()
        }
        return data.subarray(start, start + length)
      },
    }
    await expect(
      registry.open({ primary: { id: 'grid', source }, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(reads).toBe(1)
  })

  it('does not recognize unrelated 3D Studio data by extension alone', async () => {
    const source = new MemorySource(Uint8Array.of(0x4d, 0x4d, 6, 0, 0, 0))
    await expect(
      registry.open({ primary: { id: 'other', name: 'other.3ds', source } }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
  })

  it('rejects interrupted, ambiguous and inconsistent records', async () => {
    const wrongEnd = fixture()
    wrongEnd.writeFloatBE(-0.25, offset + 4 * 60 + 4)
    const nan = fixture()
    nan.writeFloatBE(Number.NaN, offset)
    for (const invalid of [
      wrongEnd,
      nan,
      fixture().subarray(0, -1),
      replaceHeader('Points=5', 'Points=6'),
      replaceHeader('Points=5', 'Points=5\r\nPoints=5'),
      replaceHeader('size (bytes)=40', 'size (bytes)=60'),
      replaceHeader('4 byte)=5', '4 byte)=4'),
      replaceHeader('X (m);Y (m)', 'X (m);X (m)'),
      replaceHeader(':HEADER_END:', ':END:'),
    ])
      await expect(read(invalid)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('rejects unsupported maps and unverified or non-monotonic sweeps', async () => {
    const irregular = fixture()
    irregular.writeFloatBE(2e-9, offset + 3 * 60 + 8)
    const reversed = fixture()
    reversed.writeFloatBE(0.375, offset + 5 * 60 + 48)
    for (const unsupported of [
      irregular,
      reversed,
      replaceHeader('8.0E-9;0', '8.0E-9;90'),
      replaceHeader('Sweep Signal="Bias (V)"', 'Sweep Signal="Z (m)"'),
      replaceHeader('Current (A);Bias (V)', 'Current (A);Applied Voltage measured (V)'),
      replaceHeader('Sweep mode=Linear', 'Sweep mode=MultiLine'),
      replaceHeader('Current (A)', 'Current [bwd] (A)'),
      replaceHeader('backward sweep=FALSE', 'backward sweep=TRUE'),
    ])
      await expect(read(unsupported)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it('bounds dimensions and unterminated headers before scanning records', async () => {
    for (const huge of [
      replaceHeader('3 x 2', '1024 x 1024'),
      replaceHeader('Points=5', 'Points=65537'),
      replaceHeader(':HEADER_END:', 'x'.repeat(262144)),
    ])
      await expect(read(huge)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})
