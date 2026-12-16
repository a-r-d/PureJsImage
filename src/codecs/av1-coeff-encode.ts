import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { Av1CoefficientBlock } from './av1-coeff.ts'
import type { Av1SymbolEncoder } from './av1-symbol-encode.ts'

const dcSignDefaults = [
  [16000, 13056, 18816],
  [15232, 12928, 17280],
] as const
const maximumGolombValue = 2 ** 20 - 1

const makeCdf = (values: readonly number[]): Uint16Array => new Uint16Array(values)

const symbolBits = (cdf: Uint16Array, symbol: number): number =>
  15 - Math.log2(Math.max(1, (cdf[symbol] ?? 0) - (symbol ? (cdf[symbol - 1] ?? 0) : 0)))

type SquareSize = 4 | 8 | 16 | 32
type CdfDefaults = readonly (readonly (readonly number[])[])[]
export type EncoderCdfs = Readonly<
  Record<
    `${'extra' | 'baseEob' | 'base' | 'range'}${SquareSize}` | 'eob4' | 'eob8' | 'eob16',
    CdfDefaults
  >
> & {
  readonly eob32: readonly (readonly number[])[]
}
export const quantizerContext = (index: number): 0 | 1 | 2 | 3 =>
  index <= 20 ? 0 : index <= 60 ? 1 : index <= 120 ? 2 : 3
export const loadEncoderCdfs = async (context: 0 | 1 | 2 | 3): Promise<EncoderCdfs> => {
  if (context === 0) return (await import('./av1-coeff-q0.ts')).coefficientQ0Defaults
  if (context === 2) return (await import('./av1-coeff-q2.ts')).coefficientQ2Defaults
  const defaults = await import('./av1-coeff-q1-q3.ts')
  return context === 1 ? defaults.coefficientQ1Defaults : defaults.coefficientQ3Defaults
}

// AV1 square transforms use an alternating diagonal scan. Packing the four
// square scans directly keeps standalone encoders independent of the decoder.
const squareScans: readonly Uint32Array[] = ([4, 8, 16, 32] as const).map((size) => {
  const result = new Uint32Array(size * size)
  let i = 0
  for (let diagonal = 0; diagonal <= 2 * (size - 1); diagonal++) {
    const first = Math.max(0, diagonal - size + 1),
      last = Math.min(size - 1, diagonal)
    for (let k = first; k <= last; k++) {
      const row = diagonal & 1 ? k : last + first - k,
        col = diagonal - row
      const site = row * 64 + col,
        base = diagonal === 1 ? 1 : diagonal < 4 ? 6 : 21
      const range = site === 0 ? 0 : row < 2 && col < 2 ? 7 : 14
      result[i++] = (row * size + col) | (site << 10) | (base << 21) | (range << 27)
    }
  }
  return result
})

type PlaneCdfs = readonly (readonly Uint16Array[])[]
const copyPlanes = (planes: readonly (readonly (readonly number[])[])[]): PlaneCdfs =>
  planes.map((plane) => plane.map(makeCdf))

/** AV1 two-dimensional coefficient coding for square DCT, ADST and identity transforms. */
export class Av1CoefficientEncoder {
  readonly #symbols: Pick<Av1SymbolEncoder, 'writeSymbol' | 'writeBoolean'>
  readonly #points: readonly PlaneCdfs[]
  readonly #extra: readonly PlaneCdfs[]
  readonly #baseEob: readonly PlaneCdfs[]
  readonly #base: readonly PlaneCdfs[]
  readonly #range: readonly PlaneCdfs[]
  readonly #dcSign = dcSignDefaults.map((plane) => plane.map((value) => makeCdf([value, 32768, 0])))
  readonly #magnitudes = new Uint8Array(36 * 64)
  constructor(
    symbols: Pick<Av1SymbolEncoder, 'writeSymbol' | 'writeBoolean'>,
    defaults: EncoderCdfs,
    losslessOnly = false,
  ) {
    this.#symbols = symbols
    // Lossless AV1 exclusively uses 4x4 transforms. Avoid cloning the other
    // three sets of adaptive probabilities for every active color or alpha cell.
    if (losslessOnly) {
      this.#points = [copyPlanes(defaults.eob4)]
      this.#extra = [copyPlanes(defaults.extra4)]
      this.#baseEob = [copyPlanes(defaults.baseEob4)]
      this.#base = [copyPlanes(defaults.base4)]
      this.#range = [copyPlanes(defaults.range4)]
      return
    }
    this.#points = [defaults.eob4, defaults.eob8, defaults.eob16]
      .map(copyPlanes)
      .concat([defaults.eob32.map((plane) => [makeCdf(plane)])])
    this.#extra = [defaults.extra4, defaults.extra8, defaults.extra16, defaults.extra32].map(
      copyPlanes,
    )
    this.#baseEob = [
      defaults.baseEob4,
      defaults.baseEob8,
      defaults.baseEob16,
      defaults.baseEob32,
    ].map(copyPlanes)
    this.#base = [defaults.base4, defaults.base8, defaults.base16, defaults.base32].map(copyPlanes)
    this.#range = [defaults.range4, defaults.range8, defaults.range16, defaults.range32].map(
      copyPlanes,
    )
  }

  /** Model the next coded block with the tile's current symbol probabilities.
   * Earlier scan positions see the selected levels of their later neighbors. */
  refine(
    plane: 0 | 1 | 2,
    width: SquareSize,
    targets: Float64Array,
    coefficients: Int32Array,
  ): number {
    const area = width * width,
      size = 29 - Math.clz32(width),
      planeType = plane ? 1 : 0
    const scan = squareScans[size]
    if (!scan) throw invalidInput('Missing AV1 square scan')
    const bases = this.#base[size]?.[planeType],
      ranges = this.#range[size]?.[planeType]
    if (!bases || !ranges) throw invalidInput('Missing AV1 coefficient RD contexts')
    const levels = this.#magnitudes
    let end = area
    while (end && Math.abs(targets[(scan[end - 1] ?? 0) & 1023] ?? 0) < 0.5) end--
    let rows = 0,
      haveEnd = false
    for (let i = end - 1; i >= 0; i--) {
      const entry = scan[i] ?? 0,
        position = entry & 1023,
        site = (entry >>> 10) & 2047
      const target = targets[position] ?? 0
      const magnitude = Math.abs(target)
      const nearest = Math.floor(magnitude + 0.5)
      if (!nearest) {
        coefficients[position] = 0
        continue
      }
      const a = levels[site + 1] ?? 0,
        b = levels[site + 64] ?? 0,
        c = levels[site + 65] ?? 0
      const key =
        site === 0
          ? 0
          : ((entry >>> 21) & 63) +
            Math.min(
              4,
              (1 +
                Math.min(3, a) +
                Math.min(3, b) +
                Math.min(3, c) +
                Math.min(3, levels[site + 2] ?? 0) +
                Math.min(3, levels[site + 128] ?? 0)) >>
                1,
            )
      const base = bases[key],
        range = ranges[(entry >>> 27) + Math.min(6, (1 + a + b + c) >> 1)]
      if (!base || !range) throw invalidInput('Missing AV1 coefficient RD table')
      // Squared error is measured in units of this frequency's quantizer
      // step. A new EOB also codes its position in the scan.
      const lambda = position === 0 ? 0.045 : 0.09
      const smaller = nearest - 1
      const extra =
        this.#levelBits(nearest, base, range) -
        this.#levelBits(smaller, base, range) +
        (!haveEnd && nearest === 1 ? 2 : 0)
      const level = 2 * (nearest - magnitude) - 1 + lambda * extra > 0 ? smaller : nearest
      coefficients[position] = Math.sign(target) * level
      if (level) {
        levels[site] = Math.min(level, 15)
        haveEnd = true
        rows = Math.max(rows, 1 + Math.floor(position / width))
      }
    }
    // Discard the trial context; only write() updates arithmetic probabilities.
    levels.fill(0, 0, width * 64)
    return rows
  }

  #levelBits(level: number, base: Uint16Array, range: Uint16Array): number {
    let bits = symbolBits(base, Math.min(3, level)) + Number(level !== 0)
    if (level < 3) return bits
    let rest = level - 3
    for (let j = 0; j < 4; j++) {
      const symbol = Math.min(rest, 3)
      bits += symbolBits(range, symbol)
      if (symbol < 3) return bits
      rest -= 3
    }
    return bits + 1 + 2 * (31 - Math.clz32(level - 14))
  }

  write(
    plane: 0 | 1 | 2,
    width: SquareSize,
    height: SquareSize,
    transformType: number,
    coefficients: Int32Array,
    dcSignContext = 0,
  ): Av1CoefficientBlock {
    if (plane !== 0 && plane !== 1 && plane !== 2) {
      throw unsupportedOperation(`AV1 coefficient plane ${plane}`)
    }
    if (width !== height || (transformType !== 9 && (transformType < 0 || transformType > 3))) {
      throw unsupportedOperation(
        `AV1 coefficient encoding for ${width}x${height} type ${transformType}`,
      )
    }
    const area = width * height
    if (coefficients.length < area) throw invalidInput('AV1 coefficient block is truncated')
    const size = 29 - Math.clz32(width)
    const scan = squareScans[size]
    if (!scan) throw invalidInput('Missing AV1 square scan')
    if (!Number.isInteger(dcSignContext) || dcSignContext < 0 || dcSignContext > 2) {
      throw invalidInput(`Invalid AV1 DC sign context: ${dcSignContext}`)
    }

    let eob = 0
    for (let scanIndex = 0; scanIndex < scan.length; scanIndex += 1) {
      const entry: number = scan[scanIndex] ?? 0
      const position = entry & 1023
      if (Math.abs(coefficients[position] ?? 0) > maximumGolombValue + 14) {
        throw unsupportedOperation(
          'AV1 coefficient magnitude exceeds the supported 20-bit Golomb range',
        )
      }
      if (coefficients[position] !== 0) eob = scanIndex + 1
    }
    if (eob === 0) {
      throw unsupportedOperation(
        'AV1 all-zero coefficient blocks require caller-managed skip syntax',
      )
    }

    const planeType = plane === 0 ? 0 : 1
    const eobPoint = eob === 1 ? 1 : Math.floor(Math.log2(eob - 1)) + 2
    const eobCdf = this.#points[size]?.[planeType]?.[0]
    if (!eobCdf) throw invalidInput('AV1 EOB CDF is missing')
    this.#symbols.writeSymbol(eobCdf, eobPoint - 1)
    if (eobPoint >= 3) {
      const baseEob = 2 ** (eobPoint - 2) + 1
      let extra = eob - baseEob
      const highBitValue = 2 ** (eobPoint - 3)
      const extraCdf = this.#extra[size]?.[planeType]?.[eobPoint - 3]
      if (!extraCdf) throw invalidInput('AV1 EOB extra CDF is missing')
      const highBit = extra >= highBitValue ? 1 : 0
      this.#symbols.writeSymbol(extraCdf, highBit)
      extra -= highBit * highBitValue
      for (let shift = eobPoint - 4; shift >= 0; shift -= 1) {
        this.#symbols.writeBoolean((extra >>> shift) & 1)
      }
    }

    const magnitudes = this.#magnitudes
    for (let scanIndex = eob - 1; scanIndex >= 0; scanIndex -= 1) {
      const entry: number = scan[scanIndex] ?? 0
      const position = entry & 1023
      const magnitude = Math.abs(coefficients[position] ?? 0)
      const site = (entry >>> 10) & 2047
      const codedLevel = Math.min(magnitude, 15)
      if (scanIndex === eob - 1) {
        const coefficientContext =
          scanIndex === 0 ? 0 : scanIndex <= area / 8 ? 1 : scanIndex <= area / 4 ? 2 : 3
        const baseEobCdf = this.#baseEob[size]?.[planeType]?.[coefficientContext]
        if (!baseEobCdf) throw invalidInput('AV1 coefficient EOB base CDF is missing')
        this.#symbols.writeSymbol(baseEobCdf, Math.min(codedLevel, 3) - 1)
      } else {
        const coefficientContext =
          site === 0
            ? 0
            : ((entry >>> 21) & 63) +
              Math.min(
                4,
                (1 +
                  Math.min(3, magnitudes[site + 1] ?? 0) +
                  Math.min(3, magnitudes[site + 64] ?? 0) +
                  Math.min(3, magnitudes[site + 65] ?? 0) +
                  Math.min(3, magnitudes[site + 2] ?? 0) +
                  Math.min(3, magnitudes[site + 128] ?? 0)) >>
                  1,
              )
        const baseCdf = this.#base[size]?.[planeType]?.[coefficientContext]
        if (!baseCdf) {
          throw invalidInput(`AV1 coefficient base context ${coefficientContext} is missing`)
        }
        this.#symbols.writeSymbol(baseCdf, Math.min(codedLevel, 3))
      }
      if (codedLevel > 2) {
        let remaining = codedLevel - 3
        const context =
          (entry >>> 27) +
          Math.min(
            6,
            (1 +
              (magnitudes[site + 1] ?? 0) +
              (magnitudes[site + 64] ?? 0) +
              (magnitudes[site + 65] ?? 0)) >>
              1,
          )
        const rangeCdf = this.#range[size]?.[planeType]?.[context]
        if (!rangeCdf) throw invalidInput(`AV1 coefficient range context ${context} is missing`)
        for (let index = 0; index < 4; index += 1) {
          const extra = Math.min(remaining, 3)
          this.#symbols.writeSymbol(rangeCdf, extra)
          remaining -= extra
          if (extra < 3) break
        }
      }
      magnitudes[site] = codedLevel
    }

    let dcCategory = 0
    let levelContext = 0
    for (let scanIndex = 0; scanIndex < eob; scanIndex += 1) {
      const entry: number = scan[scanIndex] ?? 0
      const position = entry & 1023
      const coefficient = coefficients[position] ?? 0
      const magnitude = Math.abs(coefficient)
      if (magnitude === 0) continue
      magnitudes[(entry >>> 10) & 2047] = 0
      const sign = coefficient < 0 ? 1 : 0
      if (scanIndex === 0) {
        const signCdf = this.#dcSign[planeType]?.[dcSignContext]
        if (!signCdf) throw invalidInput('AV1 DC sign CDF is missing')
        this.#symbols.writeSymbol(signCdf, sign)
      } else {
        this.#symbols.writeBoolean(sign)
      }
      if (magnitude > 14) this.#writeGolomb(magnitude - 14)
      levelContext += magnitude
      if (position === 0) dcCategory = sign === 1 ? 1 : 2
    }

    return { coefficients, dcCategory, eob, levelContext: Math.min(63, levelContext) }
  }

  #writeGolomb(value: number): void {
    const length = Math.floor(Math.log2(value)) + 1
    for (let index = 1; index < length; index += 1) this.#symbols.writeBoolean(0)
    this.#symbols.writeBoolean(1)
    for (let shift = length - 2; shift >= 0; shift -= 1) {
      this.#symbols.writeBoolean((value >>> shift) & 1)
    }
  }
}
