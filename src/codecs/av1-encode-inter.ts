import { invalidInput, limitExceeded } from '../errors.ts'
import type { AvifEncodeOptions } from '../pipeline.ts'
import { Av1CoefficientEncoder, type EncoderCdfs, quantizerContext } from './av1-coeff-encode.ts'
import type { Av1EncodeBand } from './av1-encode-intra.ts'
import { Av1LosslessTile, forwardLossless4x4, type SamplePlane } from './av1-encode-lossless.ts'
import { Av1BlockMotion } from './av1-encode-motion.ts'
import { Av1TileSymbols } from './av1-encode-symbols.ts'
import { edgePartitionCdf, partitionDefaults, zeroDefaults } from './av1-encode-tables.ts'
import { Av1ForwardTransform } from './av1-encode-transform.ts'
import type { Av1FrameHeader } from './av1-frame.ts'
import { inverseTransform } from './av1-transform.ts'
import {
  type AvifInterFrame,
  BitWriter,
  concatenate,
  obu,
  writeQuantization,
} from './avif-encode.ts'

const interHeader = (width: number, height: number, monochrome: boolean, quantizer: number) => {
  const writer = new BitWriter()
  writer.write(3, 4) // show_existing_frame=0, INTER_FRAME, show_frame=1
  if (quantizer)
    writer.write(6, 5) // enable screen tools and force integer motion
  else writer.write(0, 4) // no error resilience, enable CDF updates, no screen tools or size override
  writer.write(7, 3) // PRIMARY_REF_NONE: initialize fresh entropy tables
  writer.write(255, 8) // all reference slots alias the new picture
  writer.write(0, 21) // LAST through ALTREF all use slot zero
  writer.write(0, quantizer ? 5 : 6) // no render resize, high precision, switchable filter or motion mode
  writer.write(0, 1) // disable_frame_end_update_cdf
  writer.write(1, 1) // uniform tile spacing
  if (width > 64) writer.write(0, 1)
  if (height > 64) writer.write(0, 1)
  writeQuantization(writer, quantizer, monochrome)
  writer.write(0, 1) // segmentation_enabled
  if (quantizer) writer.write(0, 18) // no delta Q or loop filters, TX_MODE_LARGEST
  writer.write(0, 1) // single reference
  writer.write(Number(quantizer !== 0), 1) // reduced_tx_set
  writer.write(0, 7) // identity global motion
  writer.align()
  return writer.finish()
}

const binary = (probability: number) => Uint16Array.of(probability, 32768, 0)
const cdf = (values: readonly number[]) => new Uint16Array(values)
const emptyPlane = new Uint8Array(0)

const planeIndices = [0, 1, 2] as const
const dcSign = (category: number | undefined) => (category === 1 ? -1 : Number(category === 2))

// Motion search excludes already replaced bands. The lossy path carries
// one leading row and the lossless paths carry up to eight, except at top.
class PredictionPlane {
  readonly previous: SamplePlane
  current: SamplePlane
  readonly stride: number
  readonly size: 4 | 8
  readonly #width: number
  readonly #height: number
  readonly #history: 1 | 4 | 8
  readonly #txSize: 4 | 8
  readonly levels: Uint8Array
  readonly dc: Uint8Array
  start = 0
  reference = 0

  constructor(
    current: SamplePlane,
    stride: number,
    size: 4 | 8,
    history: 1 | 4 | 8,
    width: number,
    visible: number,
  ) {
    this.#width = width
    this.#height = visible
    const height = Math.ceil(visible / size) * size
    this.current = current
    this.previous =
      current instanceof Uint16Array
        ? new Uint16Array(stride * height)
        : new Uint8Array(stride * height)
    this.stride = stride
    this.size = size
    this.#history = history
    this.#txSize = history === 1 ? size : 4
    this.levels = new Uint8Array(((1 + (8 * size) / this.#txSize) * stride) / this.#txSize)
    this.dc = new Uint8Array(this.levels.length)
  }

  beginBand(top: number) {
    this.start = top || this.#history === 1 ? this.#history * this.stride : 0
    this.reference = (top >> (this.size === 4 ? 1 : 0)) * this.stride
  }

  saveBand(rows: number) {
    const height = this.size === 4 ? rows >> 1 : rows
    this.previous.set(
      this.current.subarray(this.start, this.start + height * this.stride),
      this.reference,
    )
    if (this.#history === 1) {
      // Extend reconstructed edges for motion clamped to the visible frame.
      const end = this.reference + height * this.stride
      if (this.#width < this.stride) {
        for (let i = this.reference; i < end; i += this.stride)
          this.previous.fill(
            this.previous[i + this.#width - 1] ?? 0,
            i + this.#width,
            i + this.stride,
          )
      }
      const bottom = this.#height * this.stride
      for (let i = bottom; i < end; i += this.stride)
        this.previous.copyWithin(i, bottom - this.stride, bottom)
    }
    if (this.reference + height * this.stride === this.previous.length) {
      // Entropy contexts never carry across pictures. Release the input
      // band before allocating the next picture's working planes.
      this.current = emptyPlane
      this.levels.fill(0)
      this.dc.fill(0)
      return
    }
    const columns = this.stride / this.#txSize
    const last = (height / this.#txSize) * columns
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

// One transform per plane per 8x8 inter block. Retain each set until the
// joint skip decision is known. Reconstruct in the input band's storage.
class InterDct {
  readonly motion: Av1BlockMotion
  readonly quantizer: number
  readonly #transform: Av1ForwardTransform
  readonly #residual = new Float64Array(64)
  readonly #coefficients = [new Int32Array(64), new Int32Array(64), new Int32Array(64)]
  readonly #active = new Uint8Array(3)
  readonly #zero: Uint16Array[][]
  readonly #tx = binary(4167)
  readonly #header: Av1FrameHeader
  readonly #depth: 8 | 10 | 12
  readonly #maximum: number
  readonly #refine: boolean
  constructor(header: Av1FrameHeader, shift: 0 | 1, depth: 8 | 10 | 12, refine: boolean) {
    const q = header.baseQuantizer
    this.quantizer = q
    this.#header = header
    this.#depth = depth
    this.#maximum = (1 << depth) - 1
    this.#refine = refine
    this.#transform = new Av1ForwardTransform(q, shift, depth)
    this.#zero = zeroDefaults.slice(0, 2).map((sizes) => sizes[quantizerContext(q)].map(binary))
    this.motion = new Av1BlockMotion(
      Math.ceil(header.frameWidth / 8),
      shift,
      Math.max(1, q >> 2) << (depth - 8),
      refine,
    )
  }
  prepare(planes: PredictionPlane[], column: number, row: number, encoder: Av1CoefficientEncoder) {
    const luma = planes[0]
    if (!luma) throw invalidInput('Missing AV1 inter luma')
    const offset = (row * luma.stride + column) * 8
    this.motion.find(
      column,
      row,
      luma.current,
      luma.previous,
      luma.start + offset,
      luma.reference + offset,
      luma.stride,
    )
    let active = 0
    for (const index of planeIndices) {
      const plane = planes[index]
      if (!plane) break
      const { current, previous, stride, start, reference, size } = plane
      const shift = Number(size === 4)
      const at = size * (row * stride + column)
      const ref = reference + at + (this.motion.dy >> shift) * stride + (this.motion.dx >> shift)
      let changed = 0
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const k = y * stride + x
          const sample = (current[start + at + k] ?? 0) - (previous[ref + k] ?? 0)
          changed |= sample
          this.#residual[y * size + x] = sample
        }
      }
      if (!changed) {
        this.#active[index] = 0
        continue
      }
      let rows = this.#transform.quantize(this.#residual, size, 0, false, index)
      if (this.#refine)
        rows = encoder.refine(
          index,
          size,
          this.#transform.scaledTargets(size, index),
          this.#transform.coefficients,
        )
      const coeffs = this.#coefficients[index]
      if (!coeffs) throw invalidInput('Missing AV1 prediction coefficients')
      this.#active[index] = rows
      if (rows) {
        active = 1
        for (let i = 0; i < size * size; i++) coeffs[i] = this.#transform.coefficients[i] ?? 0
      }
      const residual = rows
        ? inverseTransform(
            coeffs,
            size,
            size,
            0,
            index,
            this.#header,
            this.quantizer,
            this.#depth,
            rows,
          )
        : undefined
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const k = y * stride + x
          current[start + at + k] = Math.min(
            this.#maximum,
            Math.max(0, (previous[ref + k] ?? 0) + (residual?.[y * size + x] ?? 0)),
          )
        }
      }
    }
    return active
  }

  write(
    planes: PredictionPlane[],
    column: number,
    row: number,
    encoder: Av1CoefficientEncoder,
    symbols: Av1TileSymbols,
  ) {
    for (const index of planeIndices) {
      const plane = planes[index]
      if (!plane) break
      const { levels, dc, size, stride } = plane
      const columns = stride / size
      const at = (row + 1) * columns + column
      const above = levels[at - columns] ?? 0
      const left = column ? (levels[at - 1] ?? 0) : 0
      const context = index ? 7 + Number(above !== 0) + Number(left !== 0) : 0
      const zero = this.#zero[size === 8 ? 1 : 0]?.[context]
      if (!zero) throw invalidInput('Invalid AV1 lossy inter residual context')
      const active = this.#active[index]
      symbols.writeSymbol(zero, Number(!active))
      if (!active) continue
      if (index === 0) symbols.writeSymbol(this.#tx, 1)
      const sign = dcSign(dc[at - columns]) + (column ? dcSign(dc[at - 1]) : 0)
      const coeffs = this.#coefficients[index]
      if (!coeffs) throw invalidInput('Missing AV1 prediction coefficients')
      const result = encoder.write(index, size, size, 0, coeffs, sign < 0 ? 1 : sign > 0 ? 2 : 0)
      levels[at] = result.levelContext
      dc[at] = result.dcCategory
    }
  }
}

class InterTile {
  readonly #dct: InterDct | undefined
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
    dct?: InterDct,
  ) {
    this.#dct = dct
    this.#planes = planes
    this.#columns = Math.ceil(width / 8)
    this.#height = height
    this.#canRepeat = canRepeat
    this.#skipped = new Uint8Array(9 * this.#columns)
    this.#coefficients = new Av1CoefficientEncoder(this.#symbols, defaults, !dct)
  }

  encodeBand(top: number, rows: number) {
    this.#top = top
    this.#rows = rows >> 3
    for (const plane of this.#planes) plane.beginBand(top)
    for (let column = 0; column < this.#columns; column += 8) this.#partition(column, 0, 64)
    this.#dct?.motion.nextBand()
    this.#skipped.copyWithin(0, this.#columns * this.#rows)
    for (const plane of this.#planes) plane.saveBand(rows)
  }

  finish() {
    // A shown key frame cannot be redisplayed. The first P frame after
    // every key establishes a showable reference even if nothing changed.
    if (!this.#changed && this.#canRepeat) return obu(3, Uint8Array.of(0x88))
    const header = interHeader(
      this.#columns * 8,
      this.#height,
      this.#planes.length === 1,
      this.#dct?.quantizer ?? 0,
    )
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
    const dct = this.#dct
    if (dct) {
      skip = 1 - dct.prepare(planes, column, row, this.#coefficients)
      if (!skip || dct.motion.dx || dct.motion.dy) this.#changed = true
    } else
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

    // Every neighbor uses LAST. Only the first block lacks a reference vote.
    const neighbors = Number(column > 0) + Number(row + this.#top > 0)
    this.#symbols.writeSymbol(this.#isInter, 1)
    const reference = neighbors ? this.#lastRef : this.#firstRef
    for (const table of reference) this.#symbols.writeSymbol(table, 0)
    if (dct) {
      dct.motion.write(this.#symbols)
      if (!skip) dct.write(planes, column, row, this.#coefficients, this.#symbols)
      return
    }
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
        const sign = dcSign(topDc) + dcSign(leftDc)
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

// One previous picture per track. Only native samples survive between frames.
export class AvifInterEncoder {
  readonly #width: number
  readonly #height: number
  readonly #depth: 8 | 10 | 12
  readonly #refine: boolean
  #color: PredictionPlane[] | undefined
  #alpha: PredictionPlane[] | undefined

  constructor(
    width: number,
    height: number,
    settings: Readonly<AvifEncodeOptions>,
    alpha: boolean,
    gray: boolean,
    limit: number,
  ) {
    this.#width = width
    this.#height = height
    this.#depth = settings.bitDepth ?? 8
    this.#refine = settings.effort === 2
    const full = settings.lossless === 'rgb' || settings.chromaSubsampling === '444'
    const stride = Math.ceil(width / 8) * 8
    const padded = Math.ceil(height / 8) * 8
    const channels = gray && !settings.lossless ? 1 : full ? 3 : 1.5
    const band = Math.min(padded, 64) + 1
    const colorRows = settings.lossless
      ? (padded + Math.min(padded, full ? 68 : 72)) * channels
      : (padded + band) * channels + (channels === 1.5 ? 0.5 : 0)
    const alphaRows = alpha
      ? padded + (!settings.lossless && settings.alpha !== undefined ? band : Math.min(padded, 68))
      : 0
    const bytes = stride * (colorRows + alphaRows) * (this.#depth === 8 ? 1 : 2)
    if (bytes > limit)
      throw limitExceeded('AVIF prediction reference and current band exceed maxDecodedBytes')
  }

  #planes(target: Av1EncodeBand, lossy: boolean) {
    const { y, u, v, yStride, chromaStride } = target
    const mono = !chromaStride
    const shift = chromaStride && chromaStride < yStride ? 1 : 0
    let planes = mono ? this.#alpha : this.#color
    if (!planes) {
      const history = lossy ? 1 : shift ? 8 : 4
      planes = [new PredictionPlane(y, yStride, 8, history, this.#width, this.#height)]
      if (!mono) {
        const size = shift ? 4 : 8
        const width = (this.#width + shift) >> shift
        const visible = (this.#height + shift) >> shift
        for (const channel of [u, v])
          planes.push(
            new PredictionPlane(channel, chromaStride, size, lossy ? 1 : 4, width, visible),
          )
      }
      if (mono) this.#alpha = planes
      else this.#color = planes
    }
    for (let i = 0; i < planes.length; i++) {
      const plane = planes[i]
      if (!plane) throw invalidInput('Missing AV1 reference plane')
      plane.current = i === 0 ? y : i === 1 ? u : v
    }
    return planes
  }

  #saveKey(target: Av1EncodeBand, top: number, rows: number, lossy: boolean) {
    for (const plane of this.#planes(target, lossy)) {
      plane.beginBand(top)
      plane.saveBand(rows)
    }
  }

  frame(distance: number): AvifInterFrame {
    return {
      isKey: !distance,
      makeLossless: (target, defaults, midpoint, predict) => {
        if (distance)
          return new InterTile(
            this.#planes(target, false),
            defaults,
            this.#width,
            this.#height,
            distance > 1,
          )
        const key = new Av1LosslessTile(target, defaults, midpoint, predict)
        return {
          frameType: 'reference',
          encodeBand: (top, rows) => {
            this.#saveKey(target, top, rows, false)
            key.encodeBand(top, rows)
          },
          finish: () => key.finish(),
        }
      },
      makeLossy: (header, defaults, mono, key) => {
        if (key)
          return {
            frameType: 'reference',
            key,
            encodeBand: (band, top, rows) => {
              key.encodeBand(band, top, rows)
              this.#saveKey(band, top, rows, true)
            },
          }
        const planes = mono ? this.#alpha : this.#color
        if (!planes) throw invalidInput('Missing AVIF inter reference')
        const dct = new InterDct(header, planes[1]?.size === 4 ? 1 : 0, this.#depth, this.#refine)
        const tile = new InterTile(planes, defaults, this.#width, this.#height, distance > 1, dct)
        return {
          frameType: 'inter',
          encodeBand: (band, top, rows) => {
            if (!top) this.#planes(band, true)
            tile.encodeBand(top, rows)
          },
          finish: () => tile.finish(),
        }
      },
    }
  }
}
