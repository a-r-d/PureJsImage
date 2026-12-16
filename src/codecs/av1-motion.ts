import { invalidInput } from '../errors.ts'
import { av1RelativeDist as relativeDist } from './av1.ts'
import type { Av1FrameHeader } from './av1-frame.ts'
import type { Av1MotionField } from './av1-inter.ts'
import type { Av1AnimationReference } from './av1-intra.ts'
import { av1MotionAt } from './av1-motion-detail.ts'
import type { Av1SymbolDecoder } from './av1-symbol.ts'

type InterHeader = NonNullable<Av1FrameHeader['inter']>

const binary = (p: number) => Uint16Array.of(p, 32768, 0)
class MotionComponent {
  readonly sign = binary(16384)
  readonly category = Uint16Array.of(
    28672,
    30976,
    31858,
    32320,
    32551,
    32656,
    32740,
    32757,
    32762,
    32767,
    32768,
    0,
  )
  readonly class0 = binary(27648)
  readonly class0Fraction = [
    Uint16Array.of(16384, 24576, 26624, 32768, 0),
    Uint16Array.of(12288, 21248, 24128, 32768, 0),
  ]
  readonly class0High = binary(20480)
  readonly bits = [136, 140, 148, 160, 176, 192, 224, 234, 234, 240].map((p) => binary(128 * p))
  readonly fraction = Uint16Array.of(8192, 17408, 21248, 32768, 0)
  readonly high = binary(16384)

  tables() {
    return [
      this.sign,
      this.category,
      this.class0,
      ...this.class0Fraction,
      this.class0High,
      ...this.bits,
      this.fraction,
      this.high,
    ]
  }

  read(symbols: Av1SymbolDecoder, inter: InterHeader) {
    const sign = symbols.readSymbol(this.sign)
    const category = symbols.readSymbol(this.category)
    let whole: number
    if (category === 0) whole = symbols.readSymbol(this.class0)
    else {
      whole = 1 << category
      for (let bit = 0; bit < category; bit++) {
        const table = this.bits[bit]
        if (!table) throw invalidInput('Invalid AV1 motion category')
        whole |= symbols.readSymbol(table) << bit
      }
    }
    const fractional = category === 0 ? this.class0Fraction[whole] : this.fraction
    if (!fractional) throw invalidInput('Invalid AV1 motion fraction')
    const quarter = inter.forceIntegerMv ? 3 : symbols.readSymbol(fractional)
    const eighth = inter.allowHighPrecisionMv
      ? symbols.readSymbol(category === 0 ? this.class0High : this.high)
      : 1
    const magnitude = (whole << 3) + (quarter << 1) + eighth + 1
    return sign ? -magnitude : magnitude
  }
}

const projected = (value: number, numerator: number, denominator: number) => {
  // Div_Mult[n] from AV1 section 7.9.3 equals floor(16384 / n).
  const scaled = value * Math.max(-31, Math.min(31, numerator)) * Math.floor(16384 / denominator)
  return Math.sign(scaled) * Math.min(16383, Math.floor((Math.abs(scaled) + 8192) / 16384))
}

const roundMotion = (value: number, inter: InterHeader) => {
  if (inter.allowHighPrecisionMv) return value
  if (inter.forceIntegerMv) return Math.sign(value) * (((Math.abs(value) + 3) >> 3) << 3)
  return Math.trunc(value / 2) * 2
}

interface ProjectionSource {
  readonly field: Av1MotionField
  readonly numerator: number
  readonly sign: number
  readonly offsets: Int8Array
}

// A projection never leaves its 64-pixel row. Keep two such rows for a
// 128-pixel superblock and use one packed source index per destination.
// Project to the selected reference only when the candidate is visited.
class TemporalCandidates {
  readonly #sources: ProjectionSource[] = []
  readonly #cells: Uint32Array
  readonly #stride: number
  readonly #rows: number
  #first = -1

  constructor(
    header: Av1FrameHeader,
    inter: InterHeader,
    bits: number,
    motion: Av1MotionField,
    references: readonly (Av1AnimationReference | undefined)[],
  ) {
    const stride = motion.stride
    this.#stride = stride
    this.#rows = motion.cells.length / stride
    let remaining = 2
    for (const ref of [0, 4, 5, 6, 1]) {
      const slot = inter.refFrameIdx[ref]
      const source = slot === undefined ? undefined : references[slot]
      const prior = source?.motion
      if (
        !source ||
        !prior ||
        source.header.frameWidth !== header.frameWidth ||
        source.header.frameHeight !== header.frameHeight
      )
        continue
      if (ref === 0 && prior.hints[6] === motion.hints[3]) continue
      const dist = relativeDist(source.header.orderHint, header.orderHint, bits)
      const sign = ref >= 4 ? 1 : -1
      if (sign === 1) {
        if (dist <= 0) continue
        remaining--
      }
      if (Math.abs(dist) <= 31) {
        const offsets = new Int8Array(8)
        for (let i = 0; i < 7; i++) {
          const hint = prior.hints[i]
          if (hint === undefined) continue
          const d = relativeDist(source.header.orderHint, hint, bits)
          if (d > 0 && d <= 31) offsets[i + 1] = d
        }
        this.#sources.push({ field: prior, sign, numerator: dist * sign, offsets })
      }
      if (!remaining) break
    }
    this.#cells = new Uint32Array(this.#sources.length ? stride * Math.min(this.#rows, 16) : 0)
  }

  #project(first: number) {
    this.#first = first
    this.#cells.fill(0)
    const end = Math.min(first + 16, this.#rows)
    for (let i = 0; i < this.#sources.length; i++) {
      const source = this.#sources[i]
      if (!source) continue
      const { field, offsets, numerator, sign } = source
      for (let y = first; y < end; y++) {
        for (let x = 0; x < this.#stride; x++) {
          const idx = y * this.#stride + x
          const d = offsets[(field.cells[idx] ?? 0) & 7]
          if (!d) continue
          const dx = field.x[idx] ?? 0,
            dy = field.y[idx] ?? 0
          if (Math.max(Math.abs(dx), Math.abs(dy)) > 4095) continue
          const tx = x + sign * Math.trunc(projected(dx, numerator, d) / 64)
          const ty = y + sign * Math.trunc(projected(dy, numerator, d) / 64)
          if (
            tx < 0 ||
            tx >= this.#stride ||
            ty < 0 ||
            ty >= end ||
            ty >> 3 !== y >> 3 ||
            Math.abs((tx >> 3) - (x >> 3)) > 1
          )
            continue
          this.#cells[(ty - first) * this.#stride + tx] = (idx << 3) | (i + 1)
        }
      }
    }
  }

  add(
    stack: Av1MotionSearch,
    x: number,
    y: number,
    dist: number,
    inter: InterHeader,
    origin: boolean,
  ) {
    if (!this.#cells.length || x < 0 || x >= this.#stride || y < 0 || y >= this.#rows) return
    if (this.#first !== (y & ~15)) this.#project(y & ~15)
    const token = this.#cells[(y - this.#first) * this.#stride + x] ?? 0
    if (!token) return
    const source = this.#sources[(token & 7) - 1]
    if (!source) throw invalidInput('Missing AV1 temporal reference')
    const index = token >>> 3
    const field = source.field
    const offset = source.offsets[(field.cells[index] ?? 0) & 7]
    if (!offset) throw invalidInput('Invalid AV1 temporal reference')
    const dx = roundMotion(projected(field.x[index] ?? 0, dist, offset), inter)
    const dy = roundMotion(projected(field.y[index] ?? 0, dist, offset), inter)
    if (origin && Math.max(Math.abs(dx), Math.abs(dy)) < 16) stack.zeroContext = 0
    const dx2 = roundMotion(projected(field.x[index] ?? 0, stack.secondDistance, offset), inter)
    const dy2 = roundMotion(projected(field.y[index] ?? 0, stack.secondDistance, offset), inter)
    stack.add(dx, dy, 2, dx2, dy2)
  }
}

// Section 7.10. Paired motion candidate stack. Spatial positions are
// expressed in 4x4 units. Temporal candidates use the lower-right
// position of each 8x8 cell, including for 4x4 prediction blocks.
export class Av1MotionSearch {
  readonly #joint = Uint16Array.of(4096, 11264, 19328, 32768, 0)
  readonly #horizontal = new MotionComponent()
  readonly #vertical = new MotionComponent()
  readonly #drl = [13104, 24560, 18945].map(binary)
  readonly #x = new Int16Array(8)
  readonly #y = new Int16Array(8)
  readonly #x2 = new Int16Array(8)
  readonly #y2 = new Int16Array(8)
  readonly #extra = new Int32Array(8)
  readonly #extraCounts = new Uint8Array(4)
  #secondRef = 0
  secondDistance = 0
  x2 = 0
  y2 = 0
  readonly #weights = new Uint16Array(8)
  #count = 0
  #hasNew = false
  #temporal: TemporalCandidates | undefined
  newContext = 0
  refContext = 0
  zeroContext = 0
  x = 0
  y = 0
  tables() {
    return [this.#joint, ...this.#horizontal.tables(), ...this.#vertical.tables(), ...this.#drl]
  }

  add(x: number, y: number, weight: number, x2 = 0, y2 = 0) {
    for (let i = 0; i < this.#count; i++) {
      if (this.#x[i] === x && this.#y[i] === y && this.#x2[i] === x2 && this.#y2[i] === y2) {
        this.#weights[i] = (this.#weights[i] ?? 0) + weight
        return
      }
    }
    if (this.#count === 8) return
    this.#x[this.#count] = x
    this.#y[this.#count] = y
    this.#x2[this.#count] = x2
    this.#y2[this.#count] = y2
    this.#weights[this.#count++] = weight
  }

  #scan(
    field: Av1MotionField,
    x: number,
    y: number,
    across: boolean,
    length: number,
    ref: number,
    minimum = 1,
  ) {
    if (x < 0 || y < 0) return false
    const step = length >= 16 ? 4 : minimum
    let found = false
    for (let i = 0; i < Math.min(length, 16); ) {
      const cx = across ? x + i : x
      if (cx >= 2 * field.stride) break
      const cy = across ? y : y + i
      const idx = (cy >> 1) * field.stride + (cx >> 1)
      const info = av1MotionAt(field, cx, cy)
      const size = 1 << ((info >> (across ? 4 : 7)) & 7)
      const span = Math.max(step, Math.min(length, size))
      const second = (field.second?.cells[idx] ?? 0) & 7
      const firstMatch = (info & 7) === ref
      if (
        this.#secondRef ? firstMatch && second === this.#secondRef : firstMatch || second === ref
      ) {
        const dx = field.second?.x[idx] ?? 0,
          dy = field.second?.y[idx] ?? 0
        if (!firstMatch) this.add(dx, dy, 2 * span)
        else
          this.add(
            av1MotionAt(field, cx, cy, 1),
            av1MotionAt(field, cx, cy, 2),
            2 * span,
            this.#secondRef ? dx : 0,
            this.#secondRef ? dy : 0,
          )
        found = true
        if (info & 8) this.#hasNew = true
      }
      i += span
    }
    return found
  }

  #sort(first: number, end: number) {
    for (let i = first + 1; i < end; i++) {
      const weight = this.#weights[i] ?? 0,
        x = this.#x[i] ?? 0,
        y = this.#y[i] ?? 0,
        x2 = this.#x2[i] ?? 0,
        y2 = this.#y2[i] ?? 0
      let j = i
      while (j > first && (this.#weights[j - 1] ?? 0) < weight) {
        this.#weights[j] = this.#weights[j - 1] ?? 0
        this.#x[j] = this.#x[j - 1] ?? 0
        this.#y[j] = this.#y[j - 1] ?? 0
        this.#x2[j] = this.#x2[j - 1] ?? 0
        this.#y2[j] = this.#y2[j - 1] ?? 0
        j--
      }
      this.#weights[j] = weight
      this.#x[j] = x
      this.#y[j] = y
      this.#x2[j] = x2
      this.#y2[j] = y2
    }
  }

  find(
    header: Av1FrameHeader,
    inter: InterHeader,
    bits: number,
    field: Av1MotionField,
    references: readonly (Av1AnimationReference | undefined)[],
    x: number,
    y: number,
    w: number,
    h: number,
    ref: number,
    second: number,
  ) {
    this.#secondRef = second
    this.secondDistance = second
      ? relativeDist(header.orderHint, field.hints[second - 1] ?? 0, bits)
      : 0
    this.#count = 0
    this.#hasNew = false
    this.zeroContext = 0
    const nearAbove = this.#scan(field, x, y - 1, true, w, ref)
    const nearLeft = this.#scan(field, x - 1, y, false, h, ref)
    const corner = Math.max(w, h) <= 16 && this.#scan(field, x + w, y - 1, true, 1, ref, 2)
    const close = Number(nearAbove || corner) + Number(nearLeft)
    const nearest = this.#count
    const newNear = Number(this.#hasNew)
    for (let i = 0; i < nearest; i++) this.#weights[i] = (this.#weights[i] ?? 0) + 640

    const hint = field.hints[ref - 1] ?? 0
    if (inter.useRefFrameMvs) {
      this.#temporal ??= new TemporalCandidates(header, inter, bits, field, references)
      const temporal = this.#temporal
      const dist = relativeDist(header.orderHint, hint, bits)
      this.zeroContext = 1
      for (let j = 0; j < Math.min(h, 16); j += h >= 16 ? 4 : 2) {
        for (let i = 0; i < Math.min(w, 16); i += w >= 16 ? 4 : 2)
          temporal.add(this, (x + i) >> 1, (y + j) >> 1, dist, inter, i === 0 && j === 0)
      }
      if (w >= 2 && h >= 2 && w < 16 && h < 16) {
        const bottom = (y & 15) + h,
          right = (x & 15) + w
        if (bottom < 16 && (x & 15) >= 2)
          temporal.add(this, (x - 2) >> 1, (y + h) >> 1, dist, inter, false)
        if (bottom < 16 && right < 16)
          temporal.add(this, (x + w) >> 1, (y + h) >> 1, dist, inter, false)
        if (right < 16) temporal.add(this, (x + w) >> 1, (y + h - 2) >> 1, dist, inter, false)
      }
    }
    let above = this.#scan(field, x - 1, y - 1, true, 1, ref, 2) || nearAbove || corner
    let left = nearLeft
    for (let offset = 3; offset <= 5; offset += 2) {
      if (offset === 3 || h > 1)
        above = this.#scan(field, x | 1, y - offset + (y & 1), true, w, ref, 2) || above
      if (offset === 3 || w > 1)
        left = this.#scan(field, x - offset + (x & 1), y | 1, false, h, ref, 2) || left
    }
    const total = Number(above) + Number(left)
    this.newContext = close === 0 ? Math.min(total, 1) : close === 1 ? 3 - newNear : 5 - newNear
    this.refContext = close === 0 ? total : close === 1 ? 2 + total : 5
    this.#sort(0, nearest)
    this.#sort(nearest, this.#count)

    // Extra candidates use the frame sign bias to reverse direction when
    // borrowing a vector from the opposite side of the current picture.
    if (this.#count < 2) {
      const end = Math.min(
        w,
        h,
        16,
        2 * field.stride - x,
        (2 * field.cells.length) / field.stride - y,
      )
      if (second) {
        this.#extraCounts.fill(0)
        this.#extra.fill(0)
      }
      for (let pass = 0; pass < 2 && this.#count < 2; pass++) {
        if (pass ? x === 0 : y === 0) continue
        for (let i = 0; i < end && this.#count < 2; ) {
          const cx = pass ? x - 1 : x + i,
            cy = pass ? y + i : y - 1
          const idx = (cy >> 1) * field.stride + (cx >> 1)
          const info = av1MotionAt(field, cx, cy)
          for (let source = 0; source < 2; source++) {
            const candidate = (source ? (field.second?.cells[idx] ?? 0) : info) & 7
            if (!candidate) continue
            const mx = (source ? field.second?.x[idx] : av1MotionAt(field, cx, cy, 1)) ?? 0
            const my = (source ? field.second?.y[idx] : av1MotionAt(field, cx, cy, 2)) ?? 0
            const future = relativeDist(field.hints[candidate - 1] ?? 0, header.orderHint, bits) > 0
            for (let list = 0; list < (second ? 2 : 1); list++) {
              const target = list ? second : ref
              const reverse = relativeDist(field.hints[target - 1] ?? 0, header.orderHint, bits) > 0
              const sign = reverse === future ? 1 : -1
              if (second) {
                const group =
                  list * 2 +
                  Number(candidate !== target || (this.#extraCounts[list * 2] ?? 0) === 2)
                const count = this.#extraCounts[group] ?? 0
                if (count < 2) {
                  this.#extra[group * 2 + count] = ((sign * mx) & 65535) | ((sign * my) << 16)
                  this.#extraCounts[group] = count + 1
                }
              } else {
                if (this.#count === 0 || this.#x[0] !== mx * sign || this.#y[0] !== my * sign)
                  this.add(mx * sign, my * sign, 2)
              }
            }
          }
          i += 1 << ((info >> (pass ? 7 : 4)) & 7)
        }
      }
      if (second) this.#completePair()
    }
    for (let i = this.#count; i < 2; i++) {
      this.#x[i] = 0
      this.#y[i] = 0
    }
    for (let i = 0; i < this.#count; i++) {
      const minX = -(x + w) * 32 - 128,
        maxX = (2 * field.stride - x) * 32 + 128
      const minY = -(y + h) * 32 - 128,
        maxY = ((2 * field.cells.length) / field.stride - y) * 32 + 128
      this.#x[i] = Math.max(minX, Math.min(maxX, this.#x[i] ?? 0))
      this.#y[i] = Math.max(minY, Math.min(maxY, this.#y[i] ?? 0))
      if (second) {
        this.#x2[i] = Math.max(minX, Math.min(maxX, this.#x2[i] ?? 0))
        this.#y2[i] = Math.max(minY, Math.min(maxY, this.#y2[i] ?? 0))
      }
    }
  }

  // Each list prefers matching references, then sign-adjusted alternatives,
  // then the global vector (zero for the supported identity transforms).
  #extraVector(list: number, index: number) {
    const matches = this.#extraCounts[list * 2] ?? 0
    return this.#extra[list * 4 + (index < matches ? index : 2 + index - matches)] ?? 0
  }

  #completePair() {
    for (let i = 0; i < 2 && this.#count < 2; i++) {
      const a = this.#extraVector(0, i),
        b = this.#extraVector(1, i)
      const x = (a << 16) >> 16,
        y = a >> 16,
        x2 = (b << 16) >> 16,
        y2 = b >> 16
      if (
        !i &&
        this.#count === 1 &&
        this.#x[0] === x &&
        this.#y[0] === y &&
        this.#x2[0] === x2 &&
        this.#y2[0] === y2
      )
        continue
      this.#x[this.#count] = x
      this.#y[this.#count] = y
      this.#x2[this.#count] = x2
      this.#y2[this.#count] = y2
      this.#weights[this.#count++] = 2
    }
  }

  readCompound(symbols: Av1SymbolDecoder, inter: InterHeader, mode: number) {
    // NEAREST_NEAREST, NEAR_NEAR, NEAREST_NEW, NEW_NEAREST,
    // NEAR_NEW, NEW_NEAR, GLOBAL_GLOBAL, NEW_NEW (AV1 section 9).
    const near = mode === 1 || mode === 4 || mode === 5
    const pos = mode === 7 || near ? this.#readPosition(symbols, Number(near)) : 0
    this.x = mode === 6 ? 0 : (this.#x[pos] ?? 0)
    this.y = mode === 6 ? 0 : (this.#y[pos] ?? 0)
    this.x2 = mode === 6 ? 0 : (this.#x2[pos] ?? 0)
    this.y2 = mode === 6 ? 0 : (this.#y2[pos] ?? 0)
    if (mode === 3 || mode === 5 || mode === 7) this.#readDelta(symbols, inter, false)
    if (mode === 2 || mode === 4 || mode === 7) this.#readDelta(symbols, inter, true)
  }

  #readDelta(symbols: Av1SymbolDecoder, inter: InterHeader, second: boolean) {
    const joint = symbols.readSymbol(this.#joint)
    const y = (second ? this.y2 : this.y) + (joint & 2 ? this.#vertical.read(symbols, inter) : 0)
    const x = (second ? this.x2 : this.x) + (joint & 1 ? this.#horizontal.read(symbols, inter) : 0)
    if (Math.max(Math.abs(x), Math.abs(y)) >= 16384)
      throw invalidInput('AV1 motion vector out of range')
    if (second) {
      this.x2 = x
      this.y2 = y
    } else {
      this.x = x
      this.y = y
    }
  }

  #readPosition(symbols: Av1SymbolDecoder, pos: number) {
    for (let i = 0; i < 2 && this.#count > pos + 1; i++) {
      const context =
        (this.#weights[pos] ?? 0) < 640 ? 2 : Number((this.#weights[pos + 1] ?? 0) < 640)
      const table = this.#drl[context]
      if (!table) throw invalidInput('Invalid AV1 motion candidate context')
      if (!symbols.readSymbol(table)) break
      pos++
    }
    return pos
  }

  read(
    symbols: Av1SymbolDecoder,
    inter: InterHeader,
    isNew: boolean,
    global: boolean,
    near: boolean,
  ) {
    const pos = isNew || near ? this.#readPosition(symbols, Number(near)) : 0
    this.x = global ? 0 : (this.#x[pos] ?? 0)
    this.y = global ? 0 : (this.#y[pos] ?? 0)
    if (isNew) this.#readDelta(symbols, inter, false)
  }
}
