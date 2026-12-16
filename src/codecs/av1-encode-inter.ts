import { invalidInput, limitExceeded } from '../errors.ts'
import { Av1CoefficientEncoder, type EncoderCdfs } from './av1-coeff-encode.ts'
import {
  Av1LosslessTile,
  type Av1Planes,
  forwardLossless4x4,
  type SamplePlane,
} from './av1-encode-lossless.ts'
import { Av1TileSymbols } from './av1-encode-symbols.ts'
import { edgePartitionCdf, partitionDefaults, zeroDefaults } from './av1-encode-tables.ts'
import { BitWriter, type CreateAvifLosslessTile, concatenate, obu } from './avif-encode.ts'

const interHeader = (width: number, height: number, monochrome: boolean) => {
  const writer = new BitWriter()
  writer.write(3, 4) // show_existing_frame=0, INTER_FRAME, show_frame=1
  writer.write(0, 4) // no error resilience, enable CDF updates, no screen tools or size override
  writer.write(7, 3) // PRIMARY_REF_NONE: initialize fresh entropy tables
  writer.write(255, 8) // all reference slots alias the new picture
  writer.write(0, 21) // LAST through ALTREF all use slot zero
  writer.write(0, 6) // no render resize, high precision, switchable filter or motion mode
  writer.write(0, 1) // disable_frame_end_update_cdf
  writer.write(1, 1) // uniform tile spacing
  if (width > 64) writer.write(0, 1)
  if (height > 64) writer.write(0, 1)
  writer.write(0, monochrome ? 11 : 13) // lossless, no quantizer deltas, matrices or segments
  writer.write(0, 9) // single reference, full transform set and identity global motion
  writer.align()
  return writer.finish()
}

const binary = (probability: number) => Uint16Array.of(probability, 32768, 0)
const cdf = (values: readonly number[]) => new Uint16Array(values)
const emptyPlane = new Uint8Array(0)

// The previous picture is replaced one band at a time. A zero displacement
// never needs samples above or below the current band, even at padded edges.
class PredictionPlane {
  readonly previous: SamplePlane
  current: SamplePlane
  readonly stride: number
  readonly size: number
  readonly history: number
  readonly levels: Uint8Array
  readonly dc: Uint8Array
  start = 0
  reference = 0

  constructor(current: SamplePlane, stride: number, height: number, size: number, history: number) {
    this.current = current
    this.previous =
      current instanceof Uint16Array
        ? new Uint16Array(stride * height)
        : new Uint8Array(stride * height)
    this.stride = stride
    this.size = size
    this.history = history
    this.levels = new Uint8Array((1 + 2 * size) * (stride >> 2))
    this.dc = new Uint8Array(this.levels.length)
  }

  beginBand(top: number) {
    this.start = top ? this.history * this.stride : 0
    this.reference = (top >> (this.size === 4 ? 1 : 0)) * this.stride
  }

  saveBand(rows: number) {
    const height = this.size === 4 ? rows >> 1 : rows
    this.previous.set(
      this.current.subarray(this.start, this.start + height * this.stride),
      this.reference,
    )
    if (this.reference + height * this.stride === this.previous.length) {
      // Entropy contexts never carry across pictures. Release the input
      // band before allocating the next picture's working planes.
      this.current = emptyPlane
      this.levels.fill(0)
      this.dc.fill(0)
      return
    }
    const columns = this.stride >> 2
    const last = (height >> 2) * columns
    this.levels.copyWithin(0, last, last + columns)
    this.dc.copyWithin(0, last, last + columns)
    this.levels.fill(0, columns)
    this.dc.fill(0, columns)
  }

  matches(column: number, row: number) {
    const { size, stride, current, previous, start, reference } = this
    let offset = size * (row * stride + column)
    for (let y = 0; y < size; y++, offset += stride)
      for (let x = 0; x < size; x++)
        if (current[start + offset + x] !== previous[reference + offset + x]) return false
    return true
  }
}

class InterTile {
  readonly frameType = 'inter'
  readonly #symbols = new Av1TileSymbols()
  readonly #coefficients: Av1CoefficientEncoder
  readonly #partitions = Array.from(partitionDefaults.values(), (contexts) => contexts.map(cdf))
  // AV1 section 9.4 defaults for the subset of syntax used by these blocks.
  readonly #skip = [31671, 16515, 4576].map(binary)
  readonly #isInter = binary(806)
  readonly #firstRef = [16973, 19647, 24773].map(binary)
  readonly #lastRef = [29744, 31194, 31895].map(binary)
  readonly #newMv = [24035, 8386, 4676].map(binary)
  readonly #zeroMv = binary(2175)
  readonly #allZero = zeroDefaults[0][0].map(binary)
  readonly #residual = new Int32Array(16)
  readonly #intermediate = new Int32Array(16)
  readonly #planes: PredictionPlane[]
  readonly #columns: number
  readonly #height: number
  readonly #skipped: Uint8Array
  readonly #canRepeat: boolean
  #changed = false
  #top = 0
  #rows = 0

  constructor(
    planes: PredictionPlane[],
    defaults: EncoderCdfs,
    width: number,
    height: number,
    canRepeat: boolean,
  ) {
    this.#planes = planes
    this.#columns = Math.ceil(width / 8)
    this.#height = height
    this.#canRepeat = canRepeat
    this.#skipped = new Uint8Array(9 * this.#columns)
    this.#coefficients = new Av1CoefficientEncoder(this.#symbols, defaults, true)
  }

  encodeBand(top: number, rows: number) {
    this.#top = top
    this.#rows = rows >> 3
    for (const plane of this.#planes) plane.beginBand(top)
    for (let column = 0; column < this.#columns; column += 8) this.#partition(column, 0, 64)
    this.#skipped.copyWithin(0, this.#columns * this.#rows)
    for (const plane of this.#planes) plane.saveBand(rows)
  }

  finish() {
    // A shown key frame cannot be redisplayed. The first P frame after
    // every key establishes a showable reference even if nothing changed.
    if (!this.#changed && this.#canRepeat) return obu(3, Uint8Array.of(0x88))
    const header = interHeader(this.#columns * 8, this.#height, this.#planes.length === 1)
    return obu(6, concatenate([header, this.#symbols.finish()]))
  }

  #partition(column: number, row: number, size: number): void {
    if (column >= this.#columns || row >= this.#rows) return
    const context = size === 8 ? 0 : 2 * Number(column > 0) + Number(this.#top + row > 0)
    const table = this.#partitions[28 - Math.clz32(size)]?.[context]
    if (!table) throw invalidInput('Invalid inter partition size')
    if (size === 8) {
      this.#symbols.writeSymbol(table, 0)
      this.#block(column, row)
      return
    }
    const half = size >> 4 // half the partition width, in eight-pixel blocks
    const hasColumns = column + half < this.#columns
    const hasRows = row + half < this.#rows
    if (hasRows && hasColumns) this.#symbols.writeSymbol(table, 3)
    else if (hasColumns) this.#symbols.writeSymbol(edgePartitionCdf(table, size, 'horizontal'), 1)
    else if (hasRows) this.#symbols.writeSymbol(edgePartitionCdf(table, size, 'vertical'), 1)
    this.#partition(column, row, size >> 1)
    this.#partition(column + half, row, size >> 1)
    this.#partition(column, row + half, size >> 1)
    this.#partition(column + half, row + half, size >> 1)
  }

  #block(column: number, row: number) {
    const planes = this.#planes
    let skip = 1
    for (let i = 0; i < planes.length; i++) {
      if (!planes[i]?.matches(column, row)) {
        skip = 0
        this.#changed = true
        break
      }
    }
    const at = (row + 1) * this.#columns + column
    const above = this.#skipped[at - this.#columns] ?? 0
    const left = column ? (this.#skipped[at - 1] ?? 0) : 0
    const skipCdf = this.#skip[above + left]
    if (!skipCdf) throw invalidInput('Invalid AV1 inter skip context')
    this.#symbols.writeSymbol(skipCdf, skip)
    this.#skipped[at] = skip

    // Every neighbor is also LAST / GLOBALMV at zero displacement. Only
    // the very first block lacks a reference vote. No temporal candidates.
    const neighbors = Number(column > 0) + Number(row + this.#top > 0)
    this.#symbols.writeSymbol(this.#isInter, 1)
    const reference = neighbors ? this.#lastRef : this.#firstRef
    for (const table of reference) this.#symbols.writeSymbol(table, 0)
    const newMv = this.#newMv[neighbors]
    if (!newMv) throw invalidInput('Invalid AV1 motion context')
    this.#symbols.writeSymbol(newMv, 1)
    this.#symbols.writeSymbol(this.#zeroMv, 0)
    if (skip) return
    this.#plane(0, column, row)
    if (planes.length > 1) {
      this.#plane(1, column, row)
      this.#plane(2, column, row)
    }
  }

  #plane(index: 0 | 1 | 2, column: number, row: number) {
    const plane = this.#planes[index]
    if (!plane) throw invalidInput('Missing AV1 inter plane')
    const { size, stride, current, previous, start, reference, levels, dc } = plane
    const columns = stride >> 2
    for (let y = row * size; y < (row + 1) * size; y += 4) {
      for (let x = column * size; x < (column + 1) * size; x += 4) {
        let nonzero = 0
        for (let j = 0; j < 4; j++) {
          const offset = (y + j) * stride + x
          for (let i = 0; i < 4; i++) {
            const difference =
              (current[start + offset + i] ?? 0) - (previous[reference + offset + i] ?? 0)
            nonzero |= difference
            this.#residual[j * 4 + i] = difference
          }
        }
        const at = ((y >> 2) + 1) * columns + (x >> 2)
        const above = levels[at - columns] ?? 0
        const left = x ? (levels[at - 1] ?? 0) : 0
        let context: number
        if (index !== 0) context = (size === 4 ? 7 : 10) + Number(above !== 0) + Number(left !== 0)
        else if (!above && !left) context = 1
        else if (!above || !left) context = 2 + Number(Math.max(above, left) > 3)
        else if (Math.max(above, left) <= 3) context = 4
        else context = Math.min(above, left) <= 3 ? 5 : 6
        const zero = this.#allZero[context]
        if (!zero) throw invalidInput('Invalid AV1 inter residual context')
        this.#symbols.writeSymbol(zero, Number(nonzero === 0))
        if (nonzero === 0) continue
        const topDc = dc[at - columns] ?? 0
        const leftDc = x ? (dc[at - 1] ?? 0) : 0
        const sign =
          (topDc === 1 ? -1 : Number(topDc === 2)) + (leftDc === 1 ? -1 : Number(leftDc === 2))
        forwardLossless4x4(this.#residual, this.#intermediate, this.#residual)
        const result = this.#coefficients.write(
          index,
          4,
          4,
          0,
          this.#residual,
          sign < 0 ? 1 : sign > 0 ? 2 : 0,
        )
        levels[at] = result.levelContext
        dc[at] = result.dcCategory
      }
    }
  }
}

// One previous picture per track. Keep native samples, not source RGBA.
export class AvifInterEncoder {
  readonly #width: number
  readonly #height: number
  #color: PredictionPlane[] | undefined
  #alpha: PredictionPlane[] | undefined

  constructor(
    width: number,
    height: number,
    depth: number,
    rgb: boolean,
    alpha: boolean,
    limit: number,
  ) {
    this.#width = width
    this.#height = height
    const stride = Math.ceil(width / 8) * 8
    const padded = Math.ceil(height / 8) * 8
    const colorRows = (padded + Math.min(padded, rgb ? 68 : 72)) * (rgb ? 3 : 1.5)
    const alphaRows = alpha ? padded + Math.min(padded, 68) : 0
    const bytes = stride * (colorRows + alphaRows) * (depth === 8 ? 1 : 2)
    if (bytes > limit)
      throw limitExceeded('AVIF prediction reference and current band exceed maxDecodedBytes')
  }

  frame(distance: number): CreateAvifLosslessTile {
    return (target: Av1Planes, defaults, midpoint, predict) => {
      const { y, u, v, yStride, chromaStride } = target
      const mono = !chromaStride
      const shift = chromaStride && chromaStride < yStride ? 1 : 0
      let planes = mono ? this.#alpha : this.#color
      if (!planes) {
        const height = Math.ceil(this.#height / 8) * 8
        planes = [new PredictionPlane(y, yStride, height, 8, shift ? 8 : 4)]
        if (!mono) {
          planes.push(new PredictionPlane(u, chromaStride, height >> shift, 8 >> shift, 4))
          planes.push(new PredictionPlane(v, chromaStride, height >> shift, 8 >> shift, 4))
        }
        if (mono) this.#alpha = planes
        else this.#color = planes
      }
      for (let i = 0; i < planes.length; i++) {
        const plane = planes[i]
        if (!plane) throw invalidInput('Missing AV1 reference plane')
        plane.current = i === 0 ? y : i === 1 ? u : v
      }
      if (distance > 0)
        return new InterTile(planes, defaults, this.#width, this.#height, distance > 1)
      const key = new Av1LosslessTile(target, defaults, midpoint, predict)
      return {
        frameType: 'reference',
        encodeBand(top, rows) {
          for (const plane of planes) {
            plane.beginBand(top)
            plane.saveBand(rows)
          }
          key.encodeBand(top, rows)
        },
        finish: () => key.finish(),
      }
    }
  }
}
