import { describe, expect, it } from 'vitest'
import { fitsTileDecoders as tileDecoders } from '../src/scientific/astronomy/fits-tiles.ts'
import { decodeFitsPlio, encodeFitsPlio } from '../src/scientific/formats/fits-plio.ts'
import { openFits } from '../src/scientific/readers/fits.ts'
import { encodeFitsCompressed } from '../src/scientific/writers/fits.ts'

// Astropy 8.0.3 PLIO1(tilesize=len(values)).encode(np.asarray(values,dtype='i4'))
// in FITS byte order. Decoded through the same oracle in docs/astronomy-hcompress.md.
const values = [0, 0, 0, 1, 2, 1, 1, 0, 8192, 0, 0, 0, 8192, 16777215, 5, 5, 4, 3, 2, 1, 0]
const tile = Uint8Array.from(
  Buffer.from(
    '00000007ff9c001a000000000000500460013001400210000002500250041fff0fff400110050000400270017001700170010001',
    'hex',
  ),
)

describe('FITS PLIO_1 masks', () => {
  it('decodes changes, levels and sparse runs in an Astropy stream', () => {
    const bytes = decodeFitsPlio(tile, values.length, 4)
    const view = new DataView(bytes.buffer)
    expect(values.map((_, i) => view.getInt32(i * 4))).toEqual(values)
    expect(decodeFitsPlio(encodeFitsPlio(bytes, 4), values.length, 4)).toEqual(bytes)
    // Legacy IRAF three-word header with length 4 and a single high run.
    expect(decodeFitsPlio(Uint8Array.of(0, 0, 0, 0, 0, 4, 0x40, 3), 3, 1)).toEqual(
      Uint8Array.of(1, 1, 1),
    )
  })

  it('splits runs at 4095 and uses extended list lengths beyond 32767 words', () => {
    const sparse = new Uint8Array(16384)
    sparse[4095] = 1
    sparse.fill(127, 8190)
    const short = encodeFitsPlio(sparse, 1)
    expect(short.length).toBeLessThan(40)
    expect(decodeFitsPlio(short, sparse.length, 1)).toEqual(sparse)
    const dense = Uint8Array.from({ length: 34000 }, (_, i) => (i % 2) + 1)
    const long = encodeFitsPlio(dense, 1)
    expect(new DataView(long.buffer).getInt16(8)).toBe(1)
    expect(decodeFitsPlio(long, dense.length, 1).every((v, i) => v === dense[i])).toBe(true)
  })

  it('uses 16-bit word counts and byte offsets for variable-length compressed masks', async () => {
    const file = await encodeFitsCompressed({
      dimensions: [7, 3],
      values: Int32Array.from(values),
      compression: 'PLIO_1',
      tile: [4, 2],
    })
    const catalog = await openFits(file)
    expect(catalog.hdus[1]?.unsupportedReason).toMatch(/fitsTileDecoders/)
    await expect(catalog.openImage(1)).rejects.toThrow(/fitsTileDecoders/)
    const doc = await openFits(file, { tileDecoders })
    expect(doc.hdus[1]?.cards.find((c) => c.keyword === 'TFORM1')?.value).toMatch(/^1PI/)
    const image = await doc.openImage(1)
    const result = await image
      .readPlane({ x: 6, y: 1, width: 1, height: 1, z: 0, t: 0 })
      [Symbol.asyncIterator]()
      .next()
    expect(result.value).toMatchObject({ data: Uint8Array.of(0, 255, 255, 255) })
    await expect(
      encodeFitsCompressed({
        dimensions: [1, 1],
        values: Int32Array.of(-1),
        compression: 'PLIO_1',
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it('rejects invalid levels, lengths, incomplete instructions and excessive output', () => {
    for (const [index, value] of [
      [3, 6],
      [7, 25],
      [14, 0x80],
      [14, 0x30],
      [15, 0x00],
      [50, 0x10],
      [51, 12],
    ] as const) {
      const corrupt = tile.slice()
      corrupt[index] = value
      expect(() => decodeFitsPlio(corrupt, values.length, 4)).toThrow(/PLIO/)
    }
    for (let i = 0; i < tile.length; i++)
      expect(() => decodeFitsPlio(tile.subarray(0, i), values.length, 4)).toThrow(/PLIO/)
    expect(() => decodeFitsPlio(tile, values.length, 2)).toThrow(/ZBITPIX/)
    expect(() => decodeFitsPlio(tile, values.length + 1, 4)).toThrow(/fill/)
    expect(() => decodeFitsPlio(tile, values.length - 1, 4)).toThrow(/trailing/)
    expect(() => decodeFitsPlio(tile, 2 ** 25, 4)).toThrow(/pixels/)
    expect(() => encodeFitsPlio(Uint8Array.of(1, 0, 0, 0), 4)).toThrow(/16777215/)
    expect(() => encodeFitsPlio(Uint8Array.of(0, 2, 0), 2)).toThrow(/size/)
    expect(() => decodeFitsPlio(tile, values.length, 4, AbortSignal.abort())).toThrow()
  })
})
