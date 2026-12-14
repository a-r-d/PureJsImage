import { gunzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { resolveLimits } from '../src/limits.ts'
import { fitsTileDecoders as tileDecoders } from '../src/scientific/astronomy/fits-tiles.ts'
import {
  decodeFitsRice,
  encodeFitsRice,
  openFitsGzip,
} from '../src/scientific/formats/fits-compression.ts'
import { rasterBlockToNumericTile } from '../src/scientific/numeric-tile.ts'
import { openFits } from '../src/scientific/readers/fits.ts'
import {
  createFitsCompressedExtension,
  encodeFits,
  encodeFitsCompressed,
  verifyFitsChecksums,
  writeFitsGzip,
} from '../src/scientific/writers/fits.ts'
import { Uint8ArraySink } from '../src/sink.ts'

async function plane(file: Uint8Array, index = 1, z = 0) {
  const image = await (await openFits(file, { tileDecoders })).openImage(index)
  const result = Array<number | bigint>(image.sizeX * image.sizeY)
  for await (const block of image.readPlane({ z, t: 0 })) {
    const tile = rasterBlockToNumericTile(block)
    try {
      for (let y = 0; y < tile.height; y++)
        for (let x = 0; x < tile.width; x++) {
          const v = tile.data[y * tile.rowStrideElements + x]
          if (v === undefined) throw new Error('Missing sample')
          result[(tile.y + y) * image.sizeX + tile.x + x] = v
        }
    } finally {
      tile.release()
    }
  }
  return result
}

const values = Int16Array.from({ length: 15 * 12 }, (_, i) => ((i * 37) % 503) - 427)
const basic = { dimensions: [15, 12], values, tile: [8, 7], compression: 'RICE_1' } as const

describe('tiled FITS output', () => {
  it('mixes image and compressed extensions, metadata, odd edge tiles, scaling, blanks and checksums', async () => {
    const one = await createFitsCompressedExtension({
      ...basic,
      blank: -427,
      bzero: 4,
      bscale: 1.25,
      header: { BUNIT: 'Jy', EXTNAME: 'SCI' },
    })
    const two = await createFitsCompressedExtension({ ...basic, compression: 'GZIP_2' })
    const file = await encodeFits({
      dimensions: [2],
      values: new Float32Array([2.5, -32]),
      extensions: [one, two],
      checksum: true,
    })
    expect(await verifyFitsChecksums(file)).toEqual(
      [0, 1, 2].map((hdu) => ({ hdu, checksum: 'valid', datasum: 'valid' })),
    )
    expect(await plane(file, 0)).toEqual([2.5, -32])
    expect(await plane(file, 1)).toEqual(
      Array.from(values, (x) => (x === -427 ? NaN : 4 + x * 1.25)),
    )
    expect(await plane(file, 2)).toEqual(Array.from(values))
    expect((await (await openFits(file, { tileDecoders })).openImage(1)).metadata).toMatchObject({
      BUNIT: 'Jy',
      EXTNAME: 'SCI',
    })
  })

  it('streams input blocks across new band and plane boundaries', async () => {
    const data = Uint16Array.from({ length: 180 * 3 }, (_, i) => i * 17069)
    const original = await encodeFitsCompressed({ ...basic, dimensions: [15, 12, 3], values: data })
    const image = await (await openFits(original, { rowsPerBlock: 2 })).openImage(1)
    async function* blocks() {
      for (let z = 0; z < 3; z++) yield* image.readPlane({ t: 0, z })
    }
    const retiled = await encodeFitsCompressed({
      dimensions: [15, 12, 3],
      compression: 'RICE_1',
      tile: [6, 5],
      blocks: blocks(),
      sampleType: 'uint16',
    })
    for (let z = 0; z < 3; z++)
      expect(await plane(retiled, 1, z)).toEqual(Array.from(data.slice(z * 180, (z + 1) * 180)))
    await expect(
      encodeFitsCompressed({
        dimensions: [15, 12, 3],
        compression: 'RICE_1',
        tile: [6, 5],
        blocks: blocks(),
        sampleType: 'uint16',
        maxTileBandBytes: 140,
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it('preserves all native integer widths and floating special values in both gzip orderings', async () => {
    for (const compression of ['GZIP_1', 'GZIP_2'] as const) {
      for (const input of [
        new BigInt64Array([0n, -1n, -(1n << 63n), (1n << 63n) - 1n]),
        new BigUint64Array([0n, 1n, 1n << 63n, (1n << 64n) - 1n]),
        new Float64Array([Number.MIN_VALUE, -0, Number.NaN, Number.MAX_VALUE]),
        new Float32Array([Number.NEGATIVE_INFINITY, -0, 0, Infinity]),
        new Int8Array([-128, 127, 0, -1]),
        new Uint32Array([0, 2 ** 31, 2 ** 31 - 1, 2 ** 32 - 1]),
      ]) {
        const file = await encodeFitsCompressed({
          compression,
          values: input,
          dimensions: [2, 2],
          tile: [1, 2],
        })
        expect(await plane(file)).toEqual([...input])
      }
    }
  })

  it('keeps plain and tiled 64-bit integer images readable without losing precision', async () => {
    const values = BigInt64Array.of(-(1n << 63n), (1n << 63n) - 1n)
    const image = { dimensions: [2, 1], values }
    const identity = { ...image, bscale: 1, bzero: 0 }
    expect(await plane(await encodeFits(identity), 0)).toEqual([...values])
    const compressed = await encodeFitsCompressed({ ...identity, compression: 'GZIP_2' })
    expect(await plane(compressed)).toEqual([...values])

    for (const input of [
      { ...image, bscale: 0.5 },
      { ...image, bzero: 123 },
      { ...image, blank: -(1n << 63n) },
      { ...image, values: BigUint64Array.of(0n, 1n << 63n), blank: 0 },
    ]) {
      await expect(encodeFits(input)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
      const tiled = encodeFitsCompressed({ ...input, compression: 'GZIP_2' })
      await expect(tiled).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
  })

  it('writes mask word counts and reversible H-transform tiles', async () => {
    const masks = Int32Array.from(values, (v, i) =>
      i % 23 === 1 ? 0xff_ffff : i % 13 === 0 ? Math.abs(v) : 0,
    )
    const mask = await encodeFitsCompressed({ ...basic, compression: 'PLIO_1', values: masks })
    expect(await plane(mask)).toEqual([...masks])
    const image = await encodeFitsCompressed({ ...basic, compression: 'HCOMPRESS_1' })
    expect(await plane(image)).toEqual([...values])
    await expect(encodeFitsCompressed({ ...basic, compression: 'PLIO_1' })).rejects.toThrow()
    await expect(
      encodeFitsCompressed({ ...basic, compression: 'HCOMPRESS_1', tile: [7, 7] }),
    ).rejects.toThrow()
  })

  it('writes exact Rice residuals across integer extremes and partial blocks', () => {
    for (const width of [1, 2, 4] as const)
      for (const block of [16, 32] as const) {
        const bytes = new Uint8Array(width * 135)
        const view = new DataView(bytes.buffer)
        for (let i = 0; i < 135; i++) {
          const value =
            i < 40 ? 0 : i < 96 ? (i % 2 ? 0x7fff_ffff : 0x8000_0000) : Math.imul(i, 0x9e3779b9)
          if (width === 4) view.setUint32(i * 4, value)
          else if (width === 2) view.setUint16(i * 2, value >>> 16)
          else view.setUint8(i, value >>> 24)
        }
        const compressed = encodeFitsRice(bytes, width, block)
        expect(decodeFitsRice(compressed, 135, width, block)).toEqual(bytes)
      }
  })

  it('matches Astropy and CFITSIO dither reconstructions, including NaN and exact zero', async () => {
    // Independent oracle and generators in benchmark/astronomy/tiles-oracle.ts.
    const floats = Float64Array.from(
      { length: 47 * 13 },
      (_, i) => [0, -0, NaN, Math.PI, -45.3, 14, 13, 99][i % 8] ?? 0,
    )
    const input = {
      values: floats,
      dimensions: [47, 13],
      compression: 'RICE_1',
      tile: [23, 6],
    } as const
    const expected = [
      0.009088626503945818,
      0.0025464080274097967,
      NaN,
      3.133077990636231,
      -45.30820886790753,
      14.008556720614434,
      12.987801575660706,
      99.00607078373432,
    ]
    for (const mode of ['SUBTRACTIVE_DITHER_1', 'SUBTRACTIVE_DITHER_2'] as const) {
      const file = await encodeFitsCompressed({
        ...input,
        quantization: { mode, seed: 7821, step: 0.025 },
      })
      const decoded = await plane(file)
      expect(decoded.slice(0, 8)).toEqual(
        mode === 'SUBTRACTIVE_DITHER_1' ? expected : [0, 0, ...expected.slice(2)],
      )
      for (const [i, v] of floats.entries()) {
        const value = Number(decoded[i])
        if (Number.isNaN(v)) expect(value).toBeNaN()
        else expect(Math.abs(value - v)).toBeLessThanOrEqual(0.0125 + 1e-12)
      }
    }
    await expect(encodeFitsCompressed(input)).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await expect(
      encodeFitsCompressed({
        ...input,
        quantization: { mode: 'SUBTRACTIVE_DITHER_1', step: 1, seed: 0 },
      }),
    ).rejects.toThrow(/seed/)
  })

  it('uses a lossless gzip fallback for unrepresentable tiles', async () => {
    const input = [Infinity, -Infinity, 0, 1e30, 0.25, -0.75]
    const file = await encodeFitsCompressed({
      dimensions: [6],
      values: new Float32Array(input),
      compression: 'RICE_1',
      tile: [2, 1],
      quantization: { mode: 'NO_DITHER', step: 0.5 },
    })
    expect(await plane(file)).toEqual([...new Float32Array(input)])
  })

  it('enforces limits, reserved metadata and cancellation before touching input', async () => {
    for (const option of [
      { maxTileBytes: 100 },
      { maxTiles: 3 },
      { maxOutputBytes: 34 },
      { maxOutputBytes: 8000 },
      { maxHeaderBlocks: 1 },
    ]) {
      await expect(encodeFitsCompressed({ ...basic, ...option })).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
    }
    await expect(encodeFitsCompressed({ ...basic, tile: [0, 1] })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(encodeFitsCompressed({ ...basic, header: { ZTILE1: 2 } })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(
      encodeFitsCompressed({ ...basic, signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    vi.stubGlobal('CompressionStream', undefined)
    try {
      await expect(encodeFitsCompressed({ ...basic, compression: 'GZIP_1' })).rejects.toMatchObject(
        { code: 'UNSUPPORTED_OPERATION' },
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('streams whole-file gzip in bounded ranges and propagates sink errors', async () => {
    const output = new Uint8ArraySink()
    let seed = 4097
    const data = Uint32Array.from({ length: 80000 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed
    })
    const options = { dimensions: [400, 200], values: data }
    await writeFitsGzip(options, output)
    const gzip = output.toUint8Array()
    const bytes = await encodeFits(options)
    expect(gunzipSync(gzip).equals(bytes)).toBe(true)
    const requests: number[] = []
    const source = await openFitsGzip(
      {
        size: gzip.length,
        async read(offset, length) {
          requests.push(length)
          return gzip.subarray(offset, offset + length)
        },
      },
      resolveLimits(),
    )
    expect(Math.max(...requests)).toBe(65536)
    expect(await source.read(262140, 20)).toEqual(bytes.subarray(262140, 262160))
    const abort = vi.fn(async () => {})
    await expect(
      writeFitsGzip({ ...basic, maxGzipBytes: 1 }, { async write() {}, async close() {}, abort }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(abort).toHaveBeenCalledOnce()
  })
})
