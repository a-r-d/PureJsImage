import { describe, expect, it } from 'vitest'
import { fitsTileDecoders as tileDecoders } from '../src/scientific/astronomy/fits-tiles.ts'
import {
  decodeFitsHcompress,
  encodeFitsHcompress,
} from '../src/scientific/formats/fits-hcompress.ts'
import { openFits } from '../src/scientific/readers/fits.ts'
import { encodeFitsCompressed } from '../src/scientific/writers/fits.ts'

// Astropy 8.0.3 HCompress1(scale=0, smooth=False, bytepix=8, nx=7, ny=5)
// .encode(np.arange(35, dtype='i8').reshape(7, 5)**2 - 18).
const tile = Uint8Array.from(
  Buffer.from(
    'dd990000000700000005000000000000000000001e200d0a04f67fefa83f59a0524002ad0010b80123203ad20527a00a9af0ffeffbfef200380d81e82683f3cc7fde1819607ead821607d2f7f5a612501f579f2ebfe0fcff83f3fe000000000000',
    'hex',
  ),
)

describe('FITS lossless integer HCOMPRESS_1', () => {
  it('decodes Astropy literal and quadtree planes with odd edges and regenerates this tile', () => {
    const bytes = decodeFitsHcompress(tile, 5, 7, 4)
    const view = new DataView(bytes.buffer)
    for (let i = 0; i < 35; i++) expect(view.getInt32(i * 4)).toBe(i * i - 18)
    expect(encodeFitsHcompress(bytes, 5, 7, 4)).toEqual(tile)
  })

  it('preserves signed boundaries, parity ties, negative sums and long thin tiles', () => {
    for (const [w, h] of [
      [4, 4],
      [8, 7],
      [9, 11],
      [33, 4],
      [4, 65],
    ] as const) {
      for (const p of [1, 2, 4]) {
        const bytes = Uint8Array.from({ length: w * h * p }, (_, i) => i * 111 + (i % 5) * 31)
        bytes.fill(0, 0, 2 * p)
        bytes[0] = 128
        bytes.fill(255, p, 2 * p)
        bytes[p] = 127
        const original = bytes.slice()
        const encoded = encodeFitsHcompress(bytes, w, h, p)
        expect(bytes).toEqual(original)
        expect(decodeFitsHcompress(encoded, w, h, p)).toEqual(original)
      }
    }
    const negative = new Uint8Array(4 * 7 * 9).fill(255)
    expect(decodeFitsHcompress(encodeFitsHcompress(negative, 7, 9, 4), 7, 9, 4)).toEqual(negative)
  })

  it('reads an edge region and includes scratch storage in the decoded byte limit', async () => {
    const bytes = await encodeFitsCompressed({
      compression: 'HCOMPRESS_1',
      dimensions: [15, 13],
      tile: [9, 8],
      values: Int16Array.from({ length: 15 * 13 }, (_, i) => i - 100),
    })
    await expect((await openFits(bytes)).openImage(1)).rejects.toThrow(/fitsTileDecoders/)
    const file = await openFits(bytes, { tileDecoders })
    const image = await file.openImage(1)
    const region = { x: 14, y: 12, width: 1, height: 1, z: 0, t: 0 }
    const selected = await image.readPlane(region)[Symbol.asyncIterator]().next()
    expect(selected.value).toMatchObject({
      x: 14,
      y: 12,
      width: 1,
      height: 1,
      data: new Uint8Array([0, 94]),
    })
    const small = await openFits(bytes, { tileDecoders, maxDecodedBytes: 9 * 8 * 12 - 1 })
    const stream = (await small.openImage(1)).readPlane({ ...region, x: 0, y: 0 })
    await expect(stream[Symbol.asyncIterator]().next()).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    expect(small.sourceBytesRead).toBe(5760)
  })

  it('rejects malformed headers, impossible dimensions, truncated and trailing codes', () => {
    for (const [index, value] of [
      [0, 0],
      [5, 6],
      [13, 1],
      [14, 127],
      [22, 53],
      [25, 0x90],
      [tile.length - 1, 1],
    ] as const) {
      const corrupt = tile.slice()
      corrupt[index] = value
      expect(() => decodeFitsHcompress(corrupt, 5, 7, 4)).toThrow(/FITS HCOMPRESS/)
    }
    for (let end = 0; end < tile.length; end++) {
      expect(() => decodeFitsHcompress(tile.subarray(0, end), 5, 7, 4)).toThrow(/FITS HCOMPRESS/)
    }
    expect(() => decodeFitsHcompress(Uint8Array.from([...tile, 0]), 5, 7, 4)).toThrow(/Trailing/)
    expect(() => decodeFitsHcompress(tile, 5, 7, 1)).toThrow()
    expect(() => decodeFitsHcompress(tile, 65536, 65536, 4)).toThrow(/limit/)
    expect(() => encodeFitsHcompress(tile, 8193, 4, 2)).toThrow(/limit/)
    expect(() => encodeFitsHcompress(tile, 3, 4, 4)).toThrow(/4 by 4/)
    expect(() => encodeFitsHcompress(tile, 5, 7, 4)).toThrow(/length/)
    expect(() => decodeFitsHcompress(tile, 5, 7, 4, AbortSignal.abort())).toThrow()
  })
})
