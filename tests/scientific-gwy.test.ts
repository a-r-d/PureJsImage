import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { rasterBlockToNumericTile } from '../src/scientific/numeric-tile.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { gwyReader } from '../src/scientific/readers/gwy.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const bytes = readFileSync('tests/fixtures/scientific-containers/session.gwy')
const sizeOffset = 17
const firstObjectSize = bytes.indexOf('GwyDataField\0') + 13
const xSize = bytes.indexOf('xres\0i') + 6
const countOffset = bytes.indexOf('data\0D') + 6
const dataOffset = countOffset + 4
const open = (source: ImageSource) =>
  new ScientificReaderRegistry([gwyReader]).open({
    primary: { id: 'session', name: 'test.gwy', source },
  })
const read = (data: Uint8Array) => open(new MemorySource(data))
const xy: ScientificPlaneReadRequest = { displayAxes: ['x', 'y'], fixedIndices: [] }
const plane = async (data: ScientificDataset, request = xy) => {
  const values: number[] = []
  for await (const block of data.readPlane(request)) {
    const tile = rasterBlockToNumericTile(block)
    for (const value of tile.data) values.push(Number(value))
    tile.release()
  }
  return values
}
const change = (offset: number, value: number | string) => {
  const copy = Buffer.from(bytes)
  if (typeof value === 'number') copy.writeUInt32LE(value, offset)
  else copy.write(value, offset, 'latin1')
  return copy
}
const append = (...values: Buffer[]) => {
  const result = Buffer.concat([bytes, ...values])
  result.writeUInt32LE(result.length - sizeOffset - 4, sizeOffset)
  return result
}

describe('Gwyddion GWY', () => {
  it('orders non-contiguous image keys and pairs a leading mask without applying the presentation', async () => {
    const doc = await read(bytes)
    expect(doc.metadata).toEqual({ fields: 2, masks: 1 })
    expect(doc.datasets.map(({ id, name }) => [id, name])).toEqual([
      ['field/2', 'Surface µ'],
      ['mask/2', 'Surface µ mask'],
      ['field/7', 'Bias'],
    ])
    const field = await doc.openDataset('field/2')
    const mask = await doc.openDataset('mask/2')
    const other = await doc.openDataset('field/7')
    expect(field.descriptor).toMatchObject({
      sampleType: 'float64',
      axes: [
        {
          id: 'x',
          length: 3,
          unit: 'm',
          coordinates: { type: 'linear', origin: 0, step: 2e-6 },
          calibration: { kind: 'derived', resourceId: 'session' },
        },
        {
          id: 'y',
          length: 2,
          unit: 'm',
          coordinates: { type: 'linear', origin: 3.5e-6, step: 3e-6 },
        },
      ],
      components: [{ id: 'value', unit: 'm' }],
      metadata: { gwy: { maskDataset: 'mask/2', isMask: false, xoff: -1e-6, yoff: 2e-6 } },
    })
    expect(mask.descriptor.axes).toEqual(field.descriptor.axes)
    expect(mask.descriptor.components[0]?.unit).toBeUndefined()
    expect(mask.descriptor.metadata?.gwy).toMatchObject({ fieldDataset: 'field/2', isMask: true })
    expect(other.descriptor.components[0]?.unit).toBe('V')
    expect(await plane(field)).toEqual([1, -2, 3.5, 4, 5.25, -6.75])
    expect(await plane(mask)).toEqual([0, 1, 0, 1, 1, 0])
    expect(await plane(other)).toEqual([1.125, 2.25, -3.5, 4.625])
  })

  it('keeps mask values unscaled even when their source declares a physical unit', async () => {
    const extra = Buffer.from(
      bytes.subarray(bytes.indexOf('/7/data\0'), bytes.indexOf('/2/mask\0')),
    )
    extra.write('/7/mask\0')
    const mask = await (await read(append(extra))).openDataset('mask/7')
    expect(mask.descriptor.components[0]?.unit).toBeUndefined()
    expect(mask.descriptor.metadata?.gwy).toMatchObject({ zUnit: 'V', fieldDataset: 'field/7' })
    expect(await plane(mask)).toEqual([1.125, 2.25, -3.5, 4.625])
  })

  it('skips unrequested fields and reads a bounded crop using borrowed ranges', async () => {
    const extra = 1024 * 1024
    const width = 2 + extra / 16
    const large = Buffer.concat([
      bytes.subarray(0, dataOffset),
      Buffer.alloc(extra),
      bytes.subarray(dataOffset),
    ])
    for (const offset of [sizeOffset, firstObjectSize])
      large.writeUInt32LE(bytes.readUInt32LE(offset) + extra, offset)
    large.writeUInt32LE(width, xSize)
    large.writeUInt32LE(width * 2, countOffset)
    const reads: number[][] = []
    const scratch = new Uint8Array(512)
    const doc = await open({
      size: large.length,
      async read(start, length) {
        reads.push([start, length])
        scratch.fill(0)
        scratch.set(large.subarray(start, start + length))
        return scratch.subarray(0, length)
      },
    })
    const image = await doc.openDataset('field/7')
    expect(
      reads.every(
        ([start = 0, length = 0]) => start + length <= 512 || start >= dataOffset + extra + 32,
      ),
    ).toBe(true)
    reads.length = 0
    expect(await plane(image, { ...xy, x: width - 2, y: 1, width: 2, height: 1 })).toEqual([
      -3.5, 4.625,
    ])
    expect(reads).toEqual([[dataOffset + extra + 16, 16]])
    await expect(plane(image, { ...xy, signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toHaveLength(1)
  })

  it('skips arrays of strings, typed values and uninterpreted objects', async () => {
    const root = append(
      Buffer.from(
        '/names\0S\x02\0\0\0a\0b\0/numbers\0I\x01\0\0\0\x10\x20\x30\x40/charts\0O\x01\0\0\0Graph\0\x04\0\0\0abcd',
      ),
    )
    const doc = await read(root)
    expect(doc.datasets).toHaveLength(3)
    expect(await plane(await doc.openDataset('field/7'))).toEqual([1.125, 2.25, -3.5, 4.625])
  })

  it('distinguishes GWYP from GWYO and GSF and rejects unsupported types', async () => {
    for (const input of [change(3, 'O'), Buffer.from('Gwyddion Simple Field 1.0\n')])
      await expect(read(input)).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
    await expect(read(append(Buffer.from('/unknown\0Z')))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })

  it('rejects duplicate fields, malformed UTF-8, orphan masks and inconsistent image extents', async () => {
    const nan = Buffer.from(bytes)
    nan.writeDoubleLE(Number.NaN, nan.indexOf('xreal\0d') + 7)
    for (const input of [
      bytes.subarray(0, bytes.length - 1),
      change(sizeOffset, 0xffffffff),
      change(firstObjectSize, 0xffffffff),
      change(firstObjectSize, bytes.readUInt32LE(firstObjectSize) - 1),
      change(countOffset, 0xffffffff),
      change(xSize, 3),
      change(xSize, 0xffffffff),
      change(countOffset - 1, 'I'),
      change(bytes.indexOf('yres\0i'), 'xres'),
      change(bytes.indexOf('/2/mask\0'), '/8/mask\0'),
      change(bytes.indexOf('/2/show\0'), '/7/mask\0'),
      change(bytes.indexOf('/2/data\0'), '/7/data\0'),
      change(bytes.indexOf('Surface'), '\xff'),
      change(bytes.indexOf('GwySIUnit\0'), 'BadSIUnit'),
      nan,
      append(Buffer.from('/test\0C\0\0\0\0')),
      append(Buffer.from('/test\0sunterminated')),
    ])
      await expect(read(input)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('limits metadata strings and object list counts', async () => {
    for (const input of [
      append(Buffer.from(`${'a'.repeat(1024)}\0b\0`)),
      append(Buffer.from('/charts\0O\xff\xff\xff\xff', 'latin1')),
    ])
      await expect(read(input)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})
