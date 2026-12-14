import { invalidInput, limitExceeded } from '../errors.ts'
import type { RasterBlock } from '../raster.ts'

// The tiled reader walks left to right, possibly yielding several strips
// down one tile before advancing to the right. The first tile fixes the band
// height. Every other tile in this band must cover exactly the same rows.
export class TileBand {
  x = 0
  width = 0
  filled = 0
  height = 0
  data: Uint8Array

  constructor(data: Uint8Array | undefined) {
    this.data = data ?? new Uint8Array(0)
  }

  append(
    block: Pick<RasterBlock, 'width' | 'height' | 'data' | 'stride'>,
    x: number,
    y: number,
    rowBytes: number,
    bytes: number,
    maximum: number,
  ): boolean {
    if (this.width === 0) this.width = block.width
    if (x === this.x + this.width && this.filled > 0) {
      if (this.height && this.filled !== this.height) throw invalidInput('Tile leaves a gap')
      this.height = this.filled
      this.x = x
      this.width = block.width
      this.filled = 0
    }
    const bottom = y + block.height
    if (
      x !== this.x ||
      y !== this.filled ||
      block.width !== this.width ||
      (this.height && bottom > this.height)
    ) {
      throw invalidInput('Tiles must be contiguous and in row-major tile order')
    }
    const required = bottom * rowBytes
    if (required > maximum) throw limitExceeded('Tiles exceed maxTileBandBytes')
    if (required > this.data.length) {
      let next: Uint8Array
      try {
        next = new Uint8Array(Math.min(maximum, Math.max(required, this.data.length * 2)))
      } catch {
        throw limitExceeded('Tile band exceeds the byte array limit')
      }
      next.set(this.data)
      this.data = next
    }
    for (let row = 0; row < block.height; row++) {
      const start = row * block.stride
      this.data.set(
        block.data.subarray(start, start + block.width * bytes),
        (row + y) * rowBytes + x * bytes,
      )
    }
    this.filled = bottom
    return (x + this.width) * bytes === rowBytes && bottom === this.height
  }
}
