import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import type { RasterBlock } from '../src/raster.ts'
import { openFits } from '../src/scientific/formats/fits.ts'
import {
  encodeFits,
  type FitsWriteOptions,
  writeFits,
} from '../src/scientific/formats/fits-writer.ts'
import { rasterBlockToNumericTile, ScientificReaderRegistry } from '../src/scientific/index.ts'
import { fitsReader } from '../src/scientific/readers/fits.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'

const readPlane = async (file: Uint8Array, index = 0, z = 0) => {
  const image = await (await openFits(file)).openImage(index)
  const samples: (number | bigint)[] = []
  for await (const block of image.readPlane({ t: 0, z })) {
    const tile = rasterBlockToNumericTile(block)
    try {
      for (const sample of tile.data) samples.push(sample)
    } finally {
      tile.release()
    }
  }
  return samples
}

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

const floating = [-Infinity, -0, 0.25, Number.NaN, Infinity]

// Independent data units from astropy.io.fits 8.0.3, NumPy 2.5.5.
// PrimaryHDU(np.array(values, dtype=dtype)).writeto(buf)
// buf.getvalue()[2880:2880 + values.nbytes].hex()
const vectors = [
  [new Uint8Array([0, 1, 255]), 8, 0, '0001ff'],
  [new Int8Array([-128, 1, 127]), 8, -128, '0081ff'],
  [new Uint16Array([0, 1, 65535]), 16, 32768, '800080017fff'],
  [new Int16Array([-32768, 1, 32767]), 16, 0, '800000017fff'],
  [new Uint32Array([0, 1, 4294967295]), 32, 2147483648, '80000000800000017fffffff'],
  [new Int32Array([-2147483648, 1, 2147483647]), 32, 0, '80000000000000017fffffff'],
  [
    new BigUint64Array([0n, 1n, (1n << 64n) - 1n]),
    64,
    1n << 63n,
    '800000000000000080000000000000017fffffffffffffff',
  ],
  [
    new BigInt64Array([-(1n << 63n), 1n, (1n << 63n) - 1n]),
    64,
    0,
    '800000000000000000000000000000017fffffffffffffff',
  ],
  [new Float32Array(floating), -32, 0, 'ff800000800000003e8000007fc000007f800000'],
  [
    new Float64Array(floating),
    -64,
    0,
    'fff000000000000080000000000000003fd00000000000007ff80000000000007ff0000000000000',
  ],
] as const

describe('FITS image writing', () => {
  for (const [values, bitpix, bzero, bytes] of vectors) {
    it(`matches the Astropy ${values.constructor.name} data unit and preserves samples`, async () => {
      const file = await encodeFits({ dimensions: [values.length], values })
      expect(file.length).toBe(5760)
      const header = (await openFits(file)).hdus[0]
      expect(header?.bitpix).toBe(bitpix)
      expect(header?.cards.find((card) => card.keyword === 'BZERO')?.value ?? 0).toBe(bzero)
      expect(hex(file.subarray(2880, 2880 + values.byteLength))).toBe(bytes)
      expect(file.subarray(2880 + values.byteLength).every((byte) => byte === 0)).toBe(true)
      expect(await readPlane(file)).toEqual([...values])
    })
  }

  it('keeps NaN payloads and respects typed array offsets', async () => {
    const array = new Uint32Array([0xffffffff, 0x7f800123, 0xffc00456, 0xffffffff])
    const values = new Float32Array(array.buffer, 4, 2)
    const file = await encodeFits({ dimensions: [2], values })
    expect(hex(file.subarray(2880, 2888))).toBe('7f800123ffc00456')
  })

  it('writes a scaled science image and separate mask after an empty primary', async () => {
    const file = await encodeFits({
      header: { OBJECT: "O'Brien/Field" },
      extensions: [
        {
          dimensions: [2, 2],
          values: new Int16Array([-4, 0, -32768, 6]),
          bscale: 0.5,
          bzero: 10,
          blank: -32768,
          header: { EXTNAME: 'SCI', BUNIT: 'adu' },
        },
        { dimensions: [2, 2], values: new Uint8Array([0, 0, 1, 0]), header: { EXTNAME: 'DQ' } },
      ],
    })
    const { hdus } = await openFits(file)
    expect(hdus.map(({ dimensions }) => dimensions)).toEqual([[], [2, 2], [2, 2]])
    expect(hdus.map(({ dataByteOffset }) => dataByteOffset)).toEqual([2880, 5760, 11520])
    expect(hdus[0]?.cards.slice(3, 5)).toMatchObject([
      { keyword: 'EXTEND', value: true },
      { keyword: 'OBJECT', value: "O'Brien/Field" },
    ])
    expect(hdus[1]?.cards.slice(5, 7)).toMatchObject([
      { keyword: 'PCOUNT', value: 0 },
      { keyword: 'GCOUNT', value: 1 },
    ])
    expect(hex(file.subarray(5760, 5768))).toBe('fffc000080000006')
    expect(await readPlane(file, 1)).toEqual([8, 10, Number.NaN, 13])
    expect(await readPlane(file, 2)).toEqual([0, 0, 1, 0])
    const document = await new ScientificReaderRegistry([fitsReader]).open({
      primary: { id: 'multi', source: new MemorySource(file) },
    })
    expect(document.datasets.map(({ name }) => name)).toEqual(['SCI', 'DQ'])
  })

  it('writes a cube with a long header and exports a selected scientific crop in physical units', async () => {
    const values = Uint16Array.from({ length: 24 }, (_, i) => i * 2000)
    const file = await encodeFits({
      dimensions: [4, 3, 2],
      values,
      header: {
        CTYPE3: 'FREQ',
        CRVAL3: 100,
        CRPIX3: 1,
        CDELT3: 2,
        CUNIT3: 'Hz',
        CRPIX1: 3,
        DARKSUB: true,
        EXPTIME: 1.2e-8,
      },
      comments: Array.from({ length: 35 }, (_, i) => `comment ${i}`),
      history: ['Bias corrected', 'Flat fielded'],
      extensions: [{ dimensions: [1], values: new Uint8Array([1]), header: { EXTNAME: 'MASK' } }],
    })
    const { hdus } = await openFits(file)
    expect(hdus[0]?.dataByteOffset).toBe(5760)
    expect(
      hdus[0]?.cards.filter(({ keyword }) => keyword === 'HISTORY').map(({ text }) => text),
    ).toEqual(['Bias corrected', 'Flat fielded'])
    expect(hdus[0]?.cards.find(({ keyword }) => keyword === 'EXPTIME')?.value).toBe(1.2e-8)
    expect(hdus[0]?.cards[6]?.keyword).toBe('EXTEND')
    expect(await readPlane(file, 0, 1)).toEqual([...values.subarray(12)])
    const document = await new ScientificReaderRegistry([fitsReader]).open({
      primary: { id: 'cube', source: new MemorySource(file) },
    })
    const dataset = await document.openDataset('hdu-0')
    const crop = await encodeFits({
      dimensions: [2, 2],
      sampleType: 'uint16',
      blocks: dataset.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [{ axisId: 'axis-3', index: 1 }],
        x: 1,
        y: 1,
        width: 2,
        height: 2,
      }),
      header: { OBJECT: 'Cropped field' },
    })
    expect(await readPlane(crop)).toEqual([34000, 36000, 42000, 44000])
    expect((await openFits(crop)).hdus[0]?.cards.map(({ keyword }) => keyword)).not.toContain(
      'CRPIX1',
    )
  })

  it('exports scaled and blanked readPlane values directly as floating-point data', async () => {
    const source = await encodeFits({
      dimensions: [3, 1],
      values: new Int16Array([1, -1, 2]),
      bscale: 2,
      bzero: 10,
      blank: -1,
    })
    const image = await (await openFits(source)).openImage(0)
    const output = await encodeFits({
      dimensions: [3, 1],
      sampleType: image.sampleType,
      blocks: image.readPlane({ z: 0, t: 0 }),
    })
    const { hdus } = await openFits(output)
    expect(hdus[0]?.bitpix).toBe(-64)
    expect(hdus[0]?.cards.map(({ keyword }) => keyword)).toEqual([
      'SIMPLE',
      'BITPIX',
      'NAXIS',
      'NAXIS1',
      'NAXIS2',
      'END',
    ])
    expect(await readPlane(output)).toEqual([12, Number.NaN, 14])
  })
})

const strips = async function* (...blocks: RasterBlock[]): AsyncGenerator<RasterBlock> {
  yield* blocks
}

const strip = (changes: Partial<RasterBlock> = {}): RasterBlock => ({
  x: 3,
  y: 5,
  width: 2,
  height: 2,
  stride: 3,
  format: { sampleType: 'uint8', channels: 1, planar: false },
  data: new Uint8Array([1, 2, 99, 3, 4]),
  ...changes,
})

describe('FITS streaming and limits', () => {
  it('exports selected tiles from an Astropy Rice cube, including split tiles and clipped edges', async () => {
    const file = readFileSync(new URL('fixtures/astro-tiles/astropy.fits.fz', import.meta.url))
    const image = await (await openFits(file, { rowsPerBlock: 1 })).openImage(1)
    const options = () => ({
      dimensions: [5, 4],
      sampleType: image.sampleType,
      blocks: image.readPlane({ z: 1, t: 0, x: 1, y: 1, width: 5, height: 4 }),
      maxTileBandBytes: 20,
    })
    const expected = Array.from(
      { length: 20 },
      (_, i) => (1 + (i % 5) + 7 * (1 + Math.floor(i / 5)) + 35) * 11 - 452,
    )
    const sink = new Uint8ArraySink()
    await writeFits(options(), sink)
    expect(await readPlane(sink.toUint8Array())).toEqual(expected)
    expect(await encodeFits(options())).toEqual(sink.toUint8Array())
    await expect(
      writeFits({ ...options(), maxTileBandBytes: 19 }, new Uint8ArraySink()),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it('assembles pseudo-unsigned tiles without mutating source samples or accepting gaps', async () => {
    const tile = (x: number, y: number, ...values: number[]) =>
      strip({
        x,
        y,
        width: 1,
        height: values.length,
        stride: 2,
        format: { sampleType: 'uint16', channels: 1, planar: false },
        data: Uint8Array.from(values.flatMap((value) => [value >>> 8, value & 255])),
      })
    const left = tile(1, 1, 0, 32768)
    const options = { dimensions: [3, 2], sampleType: 'uint16' } as const
    const file = await encodeFits({
      ...options,
      blocks: strips(left, tile(2, 1, 1), tile(2, 2, 2), tile(3, 1, 65535, 99)),
    })
    expect(await readPlane(file)).toEqual([0, 1, 65535, 32768, 2, 99])
    expect(hex(left.data)).toBe('00008000')
    for (const blocks of [
      strips(left, tile(3, 1, 2, 3)),
      strips(left, tile(2, 1, 4), tile(3, 1, 5, 6)),
      strips(left, tile(2, 1, 3), tile(2, 1, 4)),
    ]) {
      await expect(encodeFits({ ...options, blocks })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
  })

  it('restarts raster coordinates for each plane, discards row padding and releases every block', async () => {
    const release = vi.fn()
    const blocks = strips(
      strip({ release }),
      strip({ data: new Uint8Array([5, 6, 99, 7, 8]), release }),
    )
    const output = new Uint8ArraySink()
    await writeFits({ dimensions: [2, 2, 2], sampleType: 'uint8', blocks }, output)
    expect(release).toHaveBeenCalledTimes(2)
    expect(await readPlane(output.toUint8Array(), 0, 1)).toEqual([5, 6, 7, 8])
    expect(await readPlane(output.toUint8Array())).toEqual([1, 2, 3, 4])
    await expect(output.write(new Uint8Array())).rejects.toThrow(/closed/)
  })

  it.each([2880, 46080, 46081, 100003])(
    'writes %i samples in whole FITS blocks with backpressure',
    async (size) => {
      const values = Uint32Array.from({ length: size }, (_, index) => index * 983)
      const options = { dimensions: [size], values }
      const output = new Uint8ArraySink()
      const sizes: number[] = []
      let busy = false
      await writeFits(options, {
        async write(bytes) {
          expect(busy).toBe(false)
          busy = true
          sizes.push(bytes.length)
          await output.write(bytes)
          busy = false
        },
        close: () => output.close(),
        abort: (error) => output.abort(error),
      })
      expect(sizes.every((size) => size % 2880 === 0 && size <= 46080)).toBe(true)
      const expected = await encodeFits(options)
      const file = output.toUint8Array()
      expect(file.length).toBe(expected.length)
      expect(file.every((byte, i) => byte === expected[i])).toBe(true)
    },
  )

  it('stops before the next strip, releases ownership and aborts the sink on cancellation', async () => {
    const controller = new AbortController()
    const reason = new Error('cancel')
    const release = vi.fn()
    const closed = vi.fn()
    const abort = vi.fn(async () => {})
    const close = vi.fn(async () => {})
    const neverRead = vi.fn()
    async function* source() {
      try {
        yield strip({
          width: 46080,
          height: 1,
          stride: 46080,
          data: new Uint8Array(46080),
          release,
        })
        neverRead()
      } finally {
        closed()
      }
    }
    const options: FitsWriteOptions = {
      dimensions: [46080, 2],
      sampleType: 'uint8',
      blocks: source(),
      signal: controller.signal,
    }
    await expect(
      writeFits(options, {
        async write(bytes) {
          if (bytes.length === 46080) controller.abort(reason)
        },
        abort,
        close,
      }),
    ).rejects.toBe(reason)
    expect(neverRead).not.toHaveBeenCalled()
    expect(closed).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledOnce()
    expect(abort).toHaveBeenCalledWith(reason)
    expect(close).not.toHaveBeenCalled()
  })

  it('does not flush the remaining pixels after cancellation at the end of a stream', async () => {
    const controller = new AbortController()
    const reason = new Error('stop')
    async function* source() {
      yield strip()
      controller.abort(reason)
    }
    const write = vi.fn(async () => {})
    const abort = vi.fn(async () => {})
    const close = vi.fn(async () => {})
    await expect(
      writeFits(
        { dimensions: [2, 2], blocks: source(), sampleType: 'uint8', signal: controller.signal },
        { write, abort, close },
      ),
    ).rejects.toBe(reason)
    expect(write).toHaveBeenCalledOnce()
    expect(abort).toHaveBeenCalledWith(reason)
    expect(close).not.toHaveBeenCalled()
  })

  it('keeps data pages and multi-page headers intact when a sink retains or transfers buffers', async () => {
    const options = {
      dimensions: [4096, 16],
      values: Float32Array.from({ length: 4096 * 16 }, (_, i) => i / 4),
      history: Array.from({ length: 600 }, (_, i) => `Reduction step ${i}`),
    }
    const chunks: Uint8Array[] = []
    await writeFits(options, {
      async write(bytes) {
        chunks.push(
          chunks.length === 0 ? structuredClone(bytes, { transfer: [bytes.buffer] }) : bytes,
        )
      },
      async close() {},
      async abort() {},
    })
    const expected = await encodeFits(options)
    let start = 0
    for (const chunk of chunks) {
      expect(chunk.every((byte, i) => byte === expected[start + i])).toBe(true)
      start += chunk.length
    }
    expect(start).toBe(expected.length)
  })

  it('preserves the original write error if abort also fails', async () => {
    const failure = new Error('write failed')
    const abort = vi.fn(async () => {
      throw new Error('abort failed')
    })
    await expect(
      writeFits(
        { dimensions: [1], values: new Uint8Array([42]) },
        {
          async write() {
            throw failure
          },
          async close() {},
          abort,
        },
      ),
    ).rejects.toBe(failure)
    expect(abort).toHaveBeenCalledWith(failure)
  })

  it('checks all metadata, budgets and cancellation before any source read or sink call', async () => {
    const read = vi.fn()
    const write = vi.fn(async () => {})
    const close = vi.fn(async () => {})
    const abort = vi.fn(async () => {})
    async function* source() {
      read()
      yield strip()
    }
    const image = { dimensions: [2, 2], sampleType: 'uint8', blocks: source() } as const
    const sink = { write, close, abort }
    await expect(writeFits({ ...image, maxOutputBytes: 5759 }, sink)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(
      writeFits(
        { ...image, maxHeaderBlocks: 1, comments: Array.from({ length: 33 }, () => 'a') },
        sink,
      ),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(
      writeFits({ ...image, extensions: [{ ...image, header: { NAXIS1: 5 } }] }, sink),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      writeFits({ ...image, dimensions: [Number.MAX_SAFE_INTEGER, 3] }, sink),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(writeFits({ ...image, sampleType: 'float16' }, sink)).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    const reason = new Error('stop')
    await expect(writeFits({ ...image, signal: AbortSignal.abort(reason) }, sink)).rejects.toBe(
      reason,
    )
    for (const spy of [read, write, close, abort]) expect(spy).not.toHaveBeenCalled()
  })

  it('rejects partial, overlapping, mixed-format and malformed raster streams and releases the blocks', async () => {
    const release = vi.fn()
    for (const change of [
      { width: 1 },
      { stride: 1 },
      { data: new Uint8Array(4) },
      { y: 6 },
      { format: { sampleType: 'int8', channels: 1, planar: false } },
    ] as const) {
      await expect(
        encodeFits({
          dimensions: [2, 2, 2],
          sampleType: 'uint8',
          blocks: strips(strip(), strip({ ...change, release })),
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    await expect(
      encodeFits({
        dimensions: [2, 2],
        sampleType: 'uint8',
        blocks: strips(
          strip({ release, format: { sampleType: 'uint8', channels: 2, planar: false } }),
        ),
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    expect(release).toHaveBeenCalledTimes(6)
    for (const blocks of [
      strips(),
      strips(strip(), strip()),
      strips(strip({ height: 1 }), strip({ height: 1 })),
    ]) {
      await expect(
        encodeFits({ dimensions: [2, 2], sampleType: 'uint8', blocks }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })

  it('rejects conflicting headers, invalid dimensions, unsafe scaling and malformed metadata', async () => {
    const image = { dimensions: [1], values: new Uint8Array([1]) }
    const cases: FitsWriteOptions[] = [
      { extensions: [] },
      { ...image, dimensions: [] },
      { ...image, dimensions: [0] },
      { ...image, dimensions: [2] },
      { ...image, bscale: 0 },
      { ...image, bzero: Infinity },
      { ...image, blank: 256 },
      { ...image, blank: -1 },
      { ...image, values: new Uint32Array([1]), bzero: 0 },
      { ...image, values: new Float32Array([1]), blank: 0 },
      { ...image, header: { BAD: 'x\nINJECT' } },
      { ...image, header: { OBJECT: "'".repeat(35) } },
      { ...image, header: { A: NaN } },
      { ...image, history: ['a'.repeat(73)] },
      ...['NAXIS', 'BITPIX', 'CHECKSUM', 'EXTEND', 'BSCALE', 'END', 'bad', 'TOOLONGKEY'].map(
        (keyword) => ({ ...image, header: { [keyword]: 1 } }),
      ),
    ]
    for (const input of cases)
      await expect(encodeFits(input)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
})
