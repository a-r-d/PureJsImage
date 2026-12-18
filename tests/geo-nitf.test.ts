import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { nitfReader } from '../src/geo/readers/nitf.ts'
import { MemorySource } from '../src/source.ts'
import { c1Bits, c1Start, nitfC1 } from './helpers/nitf-c1.ts'

const bytes = readFileSync('tests/fixtures/geo/synthetic-NC.ntf')
const multiple = readFileSync('tests/fixtures/geo/synthetic-images.ntf')
const open = (data: Uint8Array) =>
  nitfReader.open({ primary: { id: 'input', source: new MemorySource(data) } })
function change(at: number, s: string) {
  const data = Buffer.from(bytes)
  data.write(s, at)
  return data
}

describe('NITF 2.0 C1 2DH', () => {
  const plane = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
  async function readFirst(input: Uint8Array) {
    const doc = await open(input)
    try {
      const ds = await doc.pixelSpace?.openDataset('image-1')
      if (!ds) throw Error('Missing C1 pixels')
      for await (const block of ds.readPlane({ ...plane, width: 1, height: 1 }))
        return block.data[0]
      throw Error('Missing pixel')
    } finally {
      await doc.close?.()
    }
  }

  it('checks MSB-first pixels, changing rows, a 1D restart and full-block input bounds', async () => {
    const data = nitfC1()
    const ranges: [number, number][] = []
    const primary = {
      id: 'c1',
      source: {
        size: data.length,
        async read(p: number, n: number) {
          ranges.push([p, n])
          return data.subarray(p, p + n)
        },
      },
    }
    expect((await nitfReader.probe({ primary })).confidence).toBeGreaterThan(0)
    const doc = await nitfReader.open({ primary })
    try {
      expect(doc.datasets).toHaveLength(0)
      const ds = await doc.pixelSpace?.openDataset('image-1')
      if (!ds) throw Error('Missing C1 array')
      expect(ds.descriptor).toMatchObject({
        sampleType: 'uint8',
        metadata: { compression: 'C1', coding: '2DH', bitsPerSample: 1 },
      })
      expect(ds.descriptor.spatialReference).toBeUndefined()
      expect(ds.descriptor.noDataValue).toBeUndefined()
      const crop = async (
        x: number,
        y: number,
        width: number,
        height: number,
        signal?: AbortSignal,
      ) => {
        const values: number[] = []
        for await (const b of ds.readPlane({
          ...plane,
          x,
          y,
          width,
          height,
          ...(signal ? { signal } : {}),
        })) {
          expect([b.x, b.y, b.width, b.height, b.stride]).toEqual([x, y, width, height, width])
          values.push(...b.data)
        }
        return Uint8Array.from(values)
      }
      await expect(crop(15, 7, 2, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await expect(crop(2, 2, 1, 1, AbortSignal.abort())).rejects.toThrow()
      expect(ranges).toEqual([
        [0, 9],
        [0, 363],
        [363, 41],
        [404, 443],
      ])
      expect([...(await crop(6, 3, 5, 3))]).toEqual([1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 0, 0, 0, 1, 1])
      expect(ranges.at(-1)).toEqual([c1Start, data.length - c1Start])
      expect([...(await crop(9, 6, 7, 2))]).toEqual([0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1])
      // GDAL 3.12.2 and libtiff 4.7.2 agree on all 128 native byte codes.
      expect(
        createHash('sha256')
          .update(await crop(0, 0, 16, 8))
          .digest('hex'),
      ).toBe('5ec1b8a7b6ef1fa384ba0beaa916fd739fac4e3954b4786524adeff7c8eb05aa')
    } finally {
      await doc.close?.()
    }
  })

  it('rejects truncation before yielding even the top left sample', async () => {
    const data = nitfC1()
    await expect(open(data.subarray(0, -1))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    // Keep both header extents consistent to exercise every short fax payload.
    for (let n = 1; n < data.length - c1Start; n++)
      await expect(readFirst(nitfC1(c1Bits.slice(0, n * 8)))).rejects.toMatchObject({
        code: 'TRUNCATED_INPUT',
      })
  })

  it('rejects a reversed byte, wrong row modes, invalid runs, extra data and nonzero pad bits', async () => {
    const reversed = nitfC1()
    reversed[c1Start + 1] = 0xd8
    await expect(readFirst(reversed)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const flip = (i: number) =>
      c1Bits.slice(0, i) + (c1Bits[i] === '1' ? '0' : '1') + c1Bits.slice(i + 1)
    for (const bits of [
      flip(12),
      flip(24 + 12),
      flip(c1Bits.length - 1),
      `${c1Bits}1`,
      `${c1Bits}00000000`,
    ])
      await expect(readFirst(nitfC1(bits))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const overrun = `${c1Bits.slice(0, 13)}101011${c1Bits.slice(17)}`
    await expect(readFirst(nitfC1(overrun))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'NITF C1 2DH run exceeds the row',
    })
  })

  it('refuses unsupported 2.0 flags, compression modes and block geometry', async () => {
    for (const [offset, text] of [
      [280, '999998'],
      [296, '1'],
      [360, '002'],
      [379, '001'],
      [404 + 284, '999998'],
      [404 + 290, '1'],
      [404 + 341, '00000013'],
      [404 + 371, 'G'],
      [404 + 373, 'M1'],
      [404 + 375, '2DS '],
      [404 + 375, '1D  '],
      [404 + 379, '2'],
      [404 + 392, '1'],
      [404 + 394, 'P'],
      [404 + 395, '0002'],
      [404 + 403, '0008'],
      [404 + 411, '08'],
      [404 + 437, '3'],
    ] as const) {
      const data = nitfC1()
      data.set(new TextEncoder().encode(text), offset)
      await expect(open(data)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
  })

  it('limits both the block dimensions and encoded extent before reading a payload', async () => {
    const data = nitfC1()
    data.set(new TextEncoder().encode('00001025'), 404 + 333)
    await expect(open(data)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const n = 8_388_609
    data.set(new TextEncoder().encode(String(n + c1Start).padStart(12, '0')), 342)
    data.set(new TextEncoder().encode(String(n).padStart(10, '0')), 369)
    const source = {
      size: n + c1Start,
      async read(p: number, length: number) {
        if (p + length > 404) throw Error('Unexpected read after segment directory')
        return data.subarray(p, p + length)
      },
    }
    await expect(nitfReader.open({ primary: { id: 'large', source } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  })
})

describe('NITF 2.1', () => {
  it('keeps SAR I and Q separate when all four reported corners coincide', async () => {
    const doc = await open(readFileSync('tests/fixtures/geo/synthetic-iq.ntf'))
    expect(doc.datasets).toEqual([])
    const ds = await doc.pixelSpace?.openDataset('image-1')
    if (!ds) throw Error('Missing SAR samples')
    expect(ds.descriptor.components.map((c) => c.id)).toEqual(['I', 'Q'])
    const samples: number[] = []
    for await (const block of ds.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x: 2,
      y: 1,
      width: 2,
      height: 2,
    })) {
      const data = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let i = 0; i < data.byteLength; i += 4) samples.push(data.getFloat32(i))
    }
    expect(samples).toEqual([3.75, -7.5, 4.75, -8.5, 8.75, -12.5, 9.75, -13.5])
  })

  it('reads a region crossing two planar RGB blocks and converts geographic centers to edges', async () => {
    const ranges: number[][] = []
    const doc = await nitfReader.open({
      primary: {
        id: 'test',
        source: {
          size: bytes.length,
          async read(p, n) {
            ranges.push([p, n])
            return bytes.subarray(p, p + n)
          },
        },
      },
    })
    const ds = await doc.openDataset('grid')
    expect(ds.descriptor.grid.pixelToWorld).toEqual([
      1 / 3600,
      0,
      10 - 1 / 7200,
      0,
      -1 / 3600,
      35 + 1 / 7200,
    ])
    expect(ds.descriptor.bands.map((b) => b.colorInterpretation)).toEqual(['red', 'green', 'blue'])
    const view = ds.createView({
      levelId: ds.descriptor.primaryLevelId,
      spatialDimensions: ['x', 'y'],
      nonSpatial: [],
      sourceBands: [2, 0],
    })
    const result: number[] = []
    const before = ranges.length
    for await (const t of view.readPixelRegion({ region: { x: 14, y: 2, width: 4, height: 1 } })) {
      result.push(...Array.from(t.data, Number))
      t.release()
    }
    expect(result).toEqual([146, 18, 147, 19, 148, 20, 149, 21])
    expect(ranges.slice(before)).toEqual([
      [929, 768],
      [1697, 768],
    ])
  })

  it('checks each unregistered image against Rasterio including JPEG and JPEG 2000', async () => {
    const doc = await open(multiple)
    expect(doc.datasets).toEqual([])
    await expect(doc.openDataset('grid')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(doc.pixelSpace?.datasets.map((d) => d.id)).toEqual(['image-1', 'image-2', 'image-3'])
    for (const id of ['image-1', 'image-2', 'image-3']) {
      const ds = await doc.pixelSpace?.openDataset(id)
      if (!ds) throw Error('Missing segment')
      const hash = createHash('sha256')
      for await (const t of ds.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] }))
        hash.update(t.data)
      expect(hash.digest('hex')).toBe(
        id === 'image-2'
          ? 'c262f8dcdc6445a041146ef7a9903d4939622d2a25067bdcc90b9cd191fa7793'
          : '36e6d80f80efad4867fa0bf99b56943904eaf5d907c8467e9eba2dd4581f4174',
      )
    }
  })

  it('rejects a JPEG 2000 header that disagrees with the image before reading packets', async () => {
    const read = async (signed: boolean) => {
      const input = Buffer.from(multiple)
      const soc = input.indexOf(Buffer.from([0xff, 0x4f, 0xff, 0x51]))
      // Replace the packet data after SOD, and optionally mark the 8-bit component signed.
      input.fill(0xff, input.indexOf(Buffer.from([0xff, 0x93]), soc) + 2, input.length - 2)
      if (signed) input[soc + 42] = 0x87
      const ds = await (await open(input)).pixelSpace?.openDataset('image-3')
      if (!ds) throw Error('Missing segment')
      for await (const t of ds.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) void t
    }
    await expect(read(false)).rejects.toMatchObject({ message: expect.stringContaining('packet') })
    await expect(read(true)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'NITF JPEG 2000 header mismatch',
    })
  })

  it('rejects malformed segment lengths, block counts and nondecimal fields', async () => {
    await expect(open(bytes.subarray(0, bytes.length - 1))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(open(change(363, '999999'))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(open(change(369, '0000001535'))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(open(change(bytes.indexOf('B00020001') + 1, '0003'))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(open(change(404 + 333, '-'))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('does not guess from unsupported compression, coordinate layouts or encryption', async () => {
    for (const input of [
      change(8, '1'),
      change(296, '1'),
      change(404 + 290, '1'),
      change(bytes.indexOf('NC3R'), 'C1'),
      change(404 + 371, 'U'),
    ])
      await expect(open(input)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    const south = bytes.indexOf('345945N0100000E')
    await expect(open(change(south, '345945N0100001E'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await expect(open(change(south, '349945N'))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
})
