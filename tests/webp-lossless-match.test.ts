import assert from 'node:assert/strict'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { createMatchBudget } from '../src/codecs/webp-lossless-encode.ts'
import { Image } from './image-library.ts'

const randomBytes = (size: number, seed: number): Uint8Array =>
  Uint8Array.from({ length: size }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed >>> 24
  })

// An intentionally unbounded oracle. Materialize each pixel's symbols first,
// then price them from independent counts without replaying the cache.
const referencePrices = (pixels: Uint32Array, bits: number) => {
  const cache = new Map<number, number>()
  const counts = new Map<number, number>()
  let misses = 0
  const symbols = Array.from(pixels, (color) => {
    const key = Math.imul(color, 0x1e35a7bd) >>> (32 - bits)
    if (bits && (cache.get(key) ?? 0) === color) return [1024 + key]
    cache.set(key, color)
    misses++
    return [0, 1, 2, 3].map((i) => 256 * i + ((color >>> (8 * i)) & 255))
  })
  for (const row of symbols) for (const id of row) counts.set(id, (counts.get(id) ?? 0) + 1)
  return Float32Array.from(symbols, (row) =>
    Math.max(
      1,
      row.reduce((sum, id) => {
        const total = id >= 1024 || (id >= 256 && id < 512) ? pixels.length : misses
        return sum + Math.fround(Math.log2(total / (counts.get(id) ?? 1)))
      }, 0),
    ),
  )
}

const roundTrip = async (data: Uint8Array, width: number, effort: number, nearLossless = 100) => {
  const height = data.length / (4 * width)
  const image = Image.fromRaw(data, { width, height, format: 'rgba8' })
  const encoded = await image.webp({ lossless: true, effort, nearLossless }).toBuffer()
  const decoded = await (await Image.open(encoded)).toRaw({ format: 'rgba8' })
  assert.ok(decoded.data instanceof Uint8Array)
  // VP8L stores dimension minus one in 14 bits. Sharp rejects the last
  // legal size, so check both decoders at 16383 and ours at 16384.
  if (width === 16384 || height === 16384) {
    assert.equal(Buffer.compare(decoded.data, data), 0)
    return encoded
  }
  const native = await sharp(encoded).ensureAlpha().raw().toBuffer()
  assert.ok(native.equals(decoded.data))
  if (nearLossless === 100) assert.ok(native.equals(data))
  else {
    for (let i = 3; i < data.length; i += 4) assert.equal(native[i], data[i])
  }
  return encoded
}

describe('VP8L match selection', () => {
  it('prices cache hits and extensions across collisions, wrapped batches and skipped runs', () => {
    const pixels = Uint32Array.from(randomBytes(12000, 91), (byte, i) =>
      i % 7 === 0 ? byte * 0x01010101 : byte % 5,
    )
    // Guarantee a collision even with ten cache bits, including a hit on initial zero.
    let collision = 1
    while (Math.imul(collision, 0x1e35a7bd) >>> 22 !== 0) collision++
    pixels.set([0, collision, 0, 0, collision, collision])
    pixels.set([collision, collision, 0], 4999)
    const codes = new Map([
      [1, 2],
      [113, 1],
    ])
    for (const bits of [0, 8, 9, 10]) {
      const worth = createMatchBudget(pixels, bits, codes)
      const prices = referencePrices(pixels, bits)
      for (const position of [0, 1, 224, 225, 255, 511, 512, 513, 5000, 5001, 11968]) {
        for (const length of [0, 1, 2, 4]) {
          for (const distance of [113, 700, 80000]) {
            for (let next = Math.max(2, length + 1); next <= 32; next++) {
              let cost = 11 + Math.floor(Math.log2(codes.get(distance) ?? distance + 120))
              if (length >= 2) cost -= 6
              const start = position + (length >= 2 ? length : 0)
              const saved = prices.slice(start, position + next).reduce((sum, p) => sum + p, 0)
              assert.equal(worth(position, length, 1, next, distance), next === 32 || saved >= cost)
            }
          }
        }
      }
    }
    const flat = createMatchBudget(new Uint32Array(4096), 10, new Map())
    assert.equal(flat(0, 0, 1, 30, 1_048_456), false)
    assert.equal(flat(0, 0, 1, 31, 1_048_456), true)
    assert.equal(flat(0, 0, 1, 32, 1_048_456), true)
  })

  it('preserves seeded RGBA and invisible colors around the cache and search thresholds', async () => {
    for (const [width, height] of [
      [63, 65],
      [64, 64],
      [17, 241],
      [127, 129],
      [128, 128],
      [145, 113],
    ] as const) {
      const data = randomBytes(width * height * 4, width)
      for (let i = 0; i < data.length; i += 12) data[i + 3] = 0
      for (let i = 1000; i < data.length - 96; i += 268) data.copyWithin(i, i - 600, i - 512)
      await roundTrip(data, width, 4)
      await roundTrip(data, width, 6)
    }
  })

  it('round-trips packed palette boundaries and long distance-one runs at maximum effort', async () => {
    for (const colors of [2, 4, 16, 17, 256]) {
      const palette = randomBytes(colors * 4, colors)
      const indices = randomBytes(259 * 131, 43)
      const data = new Uint8Array(indices.length * 4)
      for (const [i, index] of indices.entries()) {
        const offset = (index % colors) * 4
        data.set(palette.subarray(offset, offset + 4), 4 * i)
      }
      await roundTrip(data, 259, 6)
    }
    for (const width of [1, 16384]) {
      const data = randomBytes(16384 * 4, 77)
      data.fill(0, 4 * 500, 4 * (500 + 4095))
      data.fill(255, 4 * 4700, 4 * (4700 + 4097))
      data.fill(0, 4 * 9000, 4 * (9000 + 4096))
      await roundTrip(data, width, 6)
      await roundTrip(data.subarray(4), width === 1 ? 1 : 16383, 6)
    }
  })

  it('keeps alpha exact with near-lossless RGB and encodes deterministically', async () => {
    const data = randomBytes(113 * 83 * 4, 42)
    const first = await roundTrip(data, 113, 6, 40)
    assert.deepEqual(await roundTrip(data, 113, 6, 40), first)
  })

  it('saves at least 5% on a photographic crop at default effort', async () => {
    const data = await sharp(
      'benchmark/jpegxl/production-program/visual-contrast-20260929/original-im26-1221-center.png',
    )
      .extract({ left: 0, top: 0, width: 256, height: 256 })
      .ensureAlpha()
      .raw()
      .toBuffer()
    // 69,768 bytes with longest-match selection on 5331995d.
    const bytes = await roundTrip(data, 256, 4)
    expect(bytes.byteLength).toBeLessThan(69_768 * 0.95)
  })
})
