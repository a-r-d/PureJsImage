import type { Av1EncodePalette } from './av1-encode-palette.ts'
import {
  type Av1ForwardTransform,
  type Av1SquareSize,
  partitionRateWeight,
} from './av1-encode-transform.ts'
import type { Av1SampleArray } from './av1-intra.ts'

const key = (x: number, y: number, size: number): number =>
  ((29 - Math.clz32(size)) << 8) + (((y & 63) >> 2) << 4) + ((x & 63) >> 2)

/** Bottom-up block RD estimate, using unquantized neighbors within the pending
 * superblock. Final prediction always uses the actual reconstructed neighbors. */
export class Av1PartitionSearch {
  readonly #split = new Uint8Array(4 * 256)
  readonly #residual = new Float64Array(1024)
  readonly #transform: Av1ForwardTransform
  readonly #midpoint: number

  palette: Av1EncodePalette | undefined

  constructor(transform: Av1ForwardTransform, bitDepth: 8 | 10 | 12 = 8) {
    this.#midpoint = 1 << (bitDepth - 1)
    this.#transform = transform
  }

  split(x: number, y: number, size: number): boolean {
    return this.#split[key(x, y, size)] === 1
  }

  choose(
    pixels: Av1SampleArray,
    stride: number,
    top: number,
    x: number,
    y: number,
    rows: number,
    size: Av1SquareSize,
  ): number {
    if (x >= stride || y >= rows) return 0
    const index = key(x, y, size)
    const fits = x + size <= stride && y + size <= rows
    let leaf = Infinity
    if (fits) {
      const p = (y + 1) * stride + x
      const above = top + y > 0,
        left = x > 0
      let sum = 0
      for (let i = 0; i < size; i++)
        sum +=
          (above ? (pixels[p - stride + i] ?? 0) : 0) +
          (left ? (pixels[p + stride * i - 1] ?? 0) : 0)
      const count = (Number(above) + Number(left)) * size
      const dc = count ? Math.floor((sum + (count >> 1)) / count) : this.#midpoint
      let minimum = 2 * this.#midpoint - 1,
        maximum = 0
      for (let j = 0; j < size; j++)
        for (let i = 0; i < size; i++) {
          const value = pixels[p + j * stride + i] ?? 0
          this.#residual[j * size + i] = value - dc
          minimum = Math.min(minimum, value)
          maximum = Math.max(maximum, value)
        }
      if (minimum === maximum) {
        // A flat block coalesces to one DC coefficient at any transform size.
        this.#split[index] = 0
        return partitionRateWeight * (4 + Number(minimum !== dc) * 6)
      }
      this.#transform.quantize(this.#residual, size, 0, true)
      leaf = this.#transform.cost
      if (size >= 8 && this.palette?.y.find(pixels, undefined, stride, p, size))
        leaf = Math.min(leaf, this.palette.y.distortion + this.palette.y.bits * partitionRateWeight)
    }
    if (size === 4) {
      this.#split[index] = 0
      return leaf
    }
    const half = size === 32 ? 16 : size === 16 ? 8 : 4
    let children = partitionRateWeight * 3
    for (let j = 0; j < 2; j++)
      for (let i = 0; i < 2; i++) {
        children += this.choose(pixels, stride, top, x + i * half, y + j * half, rows, half)
        if (children >= leaf) {
          this.#split[index] = 0
          return leaf
        }
      }
    this.#split[index] = 1
    return children
  }
}
