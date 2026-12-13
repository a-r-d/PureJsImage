import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { loadAvifKernels } from '../src/accelerators/wasm/avif.ts'
import { av1ObuType } from '../src/codecs/av1.ts'
import { parseAv1Frame } from '../src/codecs/av1-frame.ts'
import { decodeRestrictedAv1Intra } from '../src/codecs/av1-intra.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { MemorySource } from '../src/source.ts'

for (const variant of ['scalar', 'simd'] as const) {
  it.each(['post-filter-restoration-units-300x130', 'filtered-lossy-10bpc-yuv420-192x128'])(
    `checks AV1 tile end bits and restores the next valid tile in ${variant} WASM for %s`,
    async (name) => {
      const bytes = await readFile(
        new URL(`../benchmark/corpus/files/avif/${name}.avif`, import.meta.url),
      )
      const { codedImages } = await inspectAvifBitstreams(new MemorySource(bytes))
      const coded = codedImages[0]
      const obu = coded?.obus.find((o) => o.type === av1ObuType.frame)
      if (!coded || !obu) throw new Error('Missing AV1 frame')
      const { sequence } = coded
      const frame = parseAv1Frame(sequence, obu.payload)
      const bandCount = Math.ceil(
        frame.header.frameHeight / (sequence.use128x128Superblock ? 128 : 64),
      )
      const tile = frame.tiles[0]
      if (!tile || frame.tiles.length !== 1) throw new Error('Expected one tile')

      // The reference decoder replays failed bands. Observe the actual return
      // codes so a trap or an unaccelerated decode cannot satisfy the test.
      const statuses: number[] = []
      const kernels = await loadAvifKernels(async () => {
        const file = variant === 'simd' ? 'avif-decoder-simd.wasm' : 'avif-decoder.wasm'
        const binary = await readFile(
          new URL(`../src/accelerator-entries/${file}`, import.meta.url),
        )
        const { instance } = await WebAssembly.instantiate(binary)
        const run = instance.exports.avif_tile_band
        if (typeof run !== 'function') throw new Error('Missing AV1 tile kernel')
        return {
          exports: {
            ...instance.exports,
            avif_tile_band(y: number) {
              const status: unknown = run(y)
              if (typeof status !== 'number') throw new Error('Invalid AV1 tile status')
              statuses.push(status)
              return status
            },
          },
        }
      })
      const decode = async (data: Uint8Array) => {
        const input = { ...frame, tiles: [{ ...tile, data }] }
        const bands = await kernels?.tiles?.(sequence, input, false)
        if (!bands) throw new Error('Missing tile decoder')
        statuses.length = 0
        return decodeRestrictedAv1Intra(sequence, input, undefined, undefined, bands)
      }

      const data = tile.data
      const missingMarker = Uint8Array.from(data)
      missingMarker[data.length - 1] = 0
      const padded = new Uint8Array(data.length + 1)
      padded.set(data)
      padded[data.length] = 1
      for (const [invalid, reason] of [
        [data.subarray(0, 1), 'over-read its tile'],
        [data.subarray(0, -1), 'over-read its tile'],
        [missingMarker, 'trailing one bit is missing'],
        [padded, 'trailing padding is nonzero'],
      ] as const) {
        const input = { ...frame, tiles: [{ ...tile, data: invalid }] }
        const expected = expect.objectContaining({
          code: 'INVALID_INPUT',
          message: expect.stringContaining(reason),
        })
        expect(() => decodeRestrictedAv1Intra(sequence, input)).toThrow(expected)
        await expect(decode(invalid)).rejects.toThrow(expected)
        expect(statuses).toHaveLength(invalid.length === 1 ? 1 : bandCount)
        expect(statuses.at(-1)).toBeGreaterThan(0)
      }

      // The extra zero byte switches the parity of the final two-byte refill.
      padded[data.length] = 0
      const expected = decodeRestrictedAv1Intra(sequence, frame)
      for (const valid of [data, padded]) {
        const actual = await decode(valid)
        expect(statuses).toEqual(Array<number>(bandCount).fill(0))
        expect(actual.y).toEqual(expected.y)
        expect(actual.u).toEqual(expected.u)
        expect(actual.v).toEqual(expected.v)
      }
    },
  )
}
