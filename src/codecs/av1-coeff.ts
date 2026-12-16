import { invalidInput, unsupportedOperation } from '../errors.ts'
import { coefficientQ0Defaults } from './av1-coeff-q0.ts'
import { coefficientQ1Defaults, coefficientQ3Defaults } from './av1-coeff-q1-q3.ts'
import { coefficientQ2Defaults } from './av1-coeff-q2.ts'
import { av1LargeScans } from './av1-scans.ts'
import type { Av1SymbolDecoder } from './av1-symbol.ts'

const defaultScan4x4 = [0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15] as const
const defaultScan8x8 = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
  13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52,
  45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
] as const
const defaultScan4x8 = [
  0, 1, 4, 2, 5, 8, 3, 6, 9, 12, 7, 10, 13, 16, 11, 14, 17, 20, 15, 18, 21, 24, 19, 22, 25, 28, 23,
  26, 29, 27, 30, 31,
] as const
const defaultScan8x4 = [
  0, 8, 1, 16, 9, 2, 24, 17, 10, 3, 25, 18, 11, 4, 26, 19, 12, 5, 27, 20, 13, 6, 28, 21, 14, 7, 29,
  22, 15, 30, 23, 31,
] as const
// Fixed pitch leaves four zero neighbors beyond every coded rectangle.
const levelPitch = 64
const dcSignDefaults = [
  [16000, 13056, 18816],
  [15232, 12928, 17280],
] as const
const transformClass = (transformType: number): 0 | 1 | 2 => {
  if (transformType === 11 || transformType === 13 || transformType === 15) return 1
  if (transformType === 10 || transformType === 12 || transformType === 14) return 2
  return 0
}

type CoefficientDimension = 4 | 8 | 16 | 32 | 64
const coefficientScans = new Map<number, Uint32Array>()

const generatedScan = (
  width: CoefficientDimension,
  height: CoefficientDimension,
  txClass: 1 | 2,
): Uint16Array => {
  const scan = new Uint16Array(width * height)
  if (txClass === 1) {
    for (let index = 0; index < scan.length; index += 1) {
      scan[index] = (index % height) * width + Math.floor(index / height)
    }
  } else {
    for (let index = 0; index < scan.length; index += 1) scan[index] = index
  }
  return scan
}

const scanFor = (
  width: CoefficientDimension,
  height: CoefficientDimension,
  txClass: 0 | 1 | 2,
): ArrayLike<number> => {
  if (txClass === 1 || txClass === 2) return generatedScan(width, height, txClass)
  if (width === 4 && height === 4) return defaultScan4x4
  if (width === 8 && height === 8) return defaultScan8x8
  if (width === 4 && height === 8) return defaultScan4x8
  if (width === 8 && height === 4) return defaultScan8x4
  if (width === 4 && height === 16) return av1LargeScans.default4x16
  if (width === 16 && height === 4) return av1LargeScans.default16x4
  if (width === 8 && height === 16) return av1LargeScans.default8x16
  if (width === 16 && height === 8) return av1LargeScans.default16x8
  if (width === 16 && height === 16) return av1LargeScans.default16x16
  if (width === 8 && height === 32) return av1LargeScans.default8x32
  if (width === 32 && height === 8) return av1LargeScans.default32x8
  if (width === 16 && height === 32) return av1LargeScans.default16x32
  if (width === 32 && height === 16) return av1LargeScans.default32x16
  if (width === 32 && height === 32) return av1LargeScans.default32x32
  throw unsupportedOperation(`AV1 ${width}x${height} coefficient scan`)
}

// Each scan entry carries the raster position (10 bits), padded level site
// (11 bits), and both position-dependent CDF context offsets (6 and 4 bits).
const coefficientScan = (
  width: CoefficientDimension,
  height: CoefficientDimension,
  txClass: 0 | 1 | 2,
): Uint32Array => {
  const key = width * 1024 + height * 4 + txClass
  const cached = coefficientScans.get(key)
  if (cached) return cached
  const w = width === 64 ? 32 : width
  const h = height === 64 ? 32 : height
  const scan = scanFor(w, h, txClass)
  if (scan.length !== w * h) throw invalidInput('AV1 coefficient scan is invalid')
  const entries = Uint32Array.from(scan, (position) => {
    const row = Math.floor(position / w)
    const col = position % w
    const site = row * levelPitch + col
    const diagonal = row + col
    const base =
      txClass !== 0
        ? 26 + 5 * Math.min(txClass === 1 ? col : row, 2)
        : width < height && row < 2
          ? 11
          : width > height && col < 2
            ? 16
            : diagonal === 1
              ? 1
              : diagonal < 4
                ? 6
                : 21
    const near = txClass === 0 ? row < 2 && col < 2 : txClass === 1 ? col === 0 : row === 0
    const range = site === 0 ? 0 : near ? 7 : 14
    return position | (site << 10) | (base << 21) | (range << 27)
  })
  coefficientScans.set(key, entries)
  return entries
}

export interface Av1CoefficientBlock {
  readonly coefficients: Int32Array
  readonly dcCategory: number
  readonly eob: number
  readonly levelContext: number
}

export class Av1CoefficientDecoder {
  readonly #levels = new Uint8Array(36 * levelPitch)
  readonly #symbols: Av1SymbolDecoder
  readonly #quantizerContext: number
  readonly #eobPoint4x4: readonly (readonly Uint16Array[])[]
  readonly #eobPoint4x8: readonly (readonly Uint16Array[])[]
  readonly #eobPoint8x8: readonly (readonly Uint16Array[])[]
  readonly #eobPoint8x16: readonly (readonly Uint16Array[])[]
  readonly #eobPoint16x16: readonly (readonly Uint16Array[])[]
  readonly #eobPoint16x32: readonly (readonly Uint16Array[])[]
  readonly #eobPoint32x32: readonly (readonly Uint16Array[])[]
  readonly #eobExtra4x4: readonly (readonly Uint16Array[])[]
  readonly #eobExtra8x8: readonly (readonly Uint16Array[])[]
  readonly #eobExtra16x16: readonly (readonly Uint16Array[])[]
  readonly #eobExtra32x32: readonly (readonly Uint16Array[])[]
  readonly #eobExtra64x64: readonly (readonly Uint16Array[])[]
  readonly #dcSign = dcSignDefaults.map((plane) =>
    plane.map((value) => new Uint16Array([value, 32768, 0])),
  )
  readonly #baseEob4x4: readonly (readonly Uint16Array[])[]
  readonly #baseEob8x8: readonly (readonly Uint16Array[])[]
  readonly #baseEob16x16: readonly (readonly Uint16Array[])[]
  readonly #baseEob32x32: readonly (readonly Uint16Array[])[]
  readonly #baseEob64x64: readonly (readonly Uint16Array[])[]
  readonly #base4x4: readonly (readonly Uint16Array[])[]
  readonly #base8x8: readonly (readonly Uint16Array[])[]
  readonly #base16x16: readonly (readonly Uint16Array[])[]
  readonly #base32x32: readonly (readonly Uint16Array[])[]
  readonly #base64x64: readonly (readonly Uint16Array[])[]
  readonly #range4x4: readonly (readonly Uint16Array[])[]
  readonly #range8x8: readonly (readonly Uint16Array[])[]
  readonly #range16x16: readonly (readonly Uint16Array[])[]
  readonly #range32x32: readonly (readonly Uint16Array[])[]
  constructor(symbols: Av1SymbolDecoder, quantizerContext: number) {
    this.#symbols = symbols
    this.#quantizerContext = quantizerContext
    const defaults =
      quantizerContext === 0
        ? coefficientQ0Defaults
        : quantizerContext === 1
          ? coefficientQ1Defaults
          : quantizerContext === 2
            ? coefficientQ2Defaults
            : coefficientQ3Defaults
    // The AV1 coefficient tables contain 3786 entries per quantizer.
    // Use one backing store per tile instead of hundreds of small allocations.
    const storage = new Uint16Array(3786)
    let at = 0
    const makeCdf = (values: readonly number[]): Uint16Array => {
      const cdf = storage.subarray(at, at + values.length)
      cdf.set(values)
      at += values.length
      return cdf
    }
    this.#eobPoint4x4 = defaults.eob4.map((plane) => plane.map(makeCdf))
    this.#eobPoint4x8 = defaults.eob4x8.map((plane) => plane.map(makeCdf))
    this.#eobPoint8x8 = defaults.eob8.map((plane) => plane.map(makeCdf))
    this.#eobPoint8x16 = defaults.eob8x16.map((plane) => plane.map(makeCdf))
    this.#eobPoint16x16 = defaults.eob16.map((plane) => plane.map(makeCdf))
    this.#eobPoint16x32 = defaults.eob16x32.map((plane) => [makeCdf(plane)])
    this.#eobPoint32x32 = defaults.eob32.map((plane) => [makeCdf(plane)])
    this.#eobExtra4x4 = defaults.extra4.map((plane) => plane.map(makeCdf))
    this.#eobExtra8x8 = defaults.extra8.map((plane) => plane.map(makeCdf))
    this.#eobExtra16x16 = defaults.extra16.map((plane) => plane.map(makeCdf))
    this.#eobExtra32x32 = defaults.extra32.map((plane) => plane.map(makeCdf))
    this.#eobExtra64x64 = defaults.extra64.map((plane) => plane.map(makeCdf))
    this.#baseEob4x4 = defaults.baseEob4.map((plane) => plane.map(makeCdf))
    this.#baseEob8x8 = defaults.baseEob8.map((plane) => plane.map(makeCdf))
    this.#baseEob16x16 = defaults.baseEob16.map((plane) => plane.map(makeCdf))
    this.#baseEob32x32 = defaults.baseEob32.map((plane) => plane.map(makeCdf))
    this.#baseEob64x64 = defaults.baseEob64.map((plane) => plane.map(makeCdf))
    this.#base4x4 = defaults.base4.map((plane) => plane.map(makeCdf))
    this.#base8x8 = defaults.base8.map((plane) => plane.map(makeCdf))
    this.#base16x16 = defaults.base16.map((plane) => plane.map(makeCdf))
    this.#base32x32 = defaults.base32.map((plane) => plane.map(makeCdf))
    this.#base64x64 = defaults.base64.map((plane) => plane.map(makeCdf))
    this.#range4x4 = defaults.range4.map((plane) => plane.map(makeCdf))
    this.#range8x8 = defaults.range8.map((plane) => plane.map(makeCdf))
    this.#range16x16 = defaults.range16.map((plane) => plane.map(makeCdf))
    this.#range32x32 = defaults.range32.map((plane) => plane.map(makeCdf))
  }

  animationCdfs(): Uint16Array[] {
    return [
      this.#eobPoint4x4,
      this.#eobPoint4x8,
      this.#eobPoint8x8,
      this.#eobPoint8x16,
      this.#eobPoint16x16,
      this.#eobPoint16x32,
      this.#eobPoint32x32,
      this.#eobExtra4x4,
      this.#eobExtra8x8,
      this.#eobExtra16x16,
      this.#eobExtra32x32,
      this.#eobExtra64x64,
      this.#dcSign,
      this.#baseEob4x4,
      this.#baseEob8x8,
      this.#baseEob16x16,
      this.#baseEob32x32,
      this.#baseEob64x64,
      this.#base4x4,
      this.#base8x8,
      this.#base16x16,
      this.#base32x32,
      this.#base64x64,
      this.#range4x4,
      this.#range8x8,
      this.#range16x16,
      this.#range32x32,
    ].flat(2)
  }

  read(
    plane: 0 | 1 | 2,
    width: CoefficientDimension,
    height: CoefficientDimension,
    transformType: number,
    dcSignContext: number,
    sizeContext: number,
    coefficients: Int32Array,
  ): Av1CoefficientBlock & { readonly activeRows: number } {
    if (this.#quantizerContext < 0 || this.#quantizerContext > 3) {
      throw unsupportedOperation(
        `AV1 nonzero coefficients for quantizer context ${this.#quantizerContext}`,
      )
    }
    if (transformType < 0 || transformType > 15) {
      throw unsupportedOperation(`Phase B2 does not support AV1 transform type ${transformType}`)
    }
    const planeType = plane === 0 ? 0 : 1
    const adjustedWidth = Math.min(width, 32) as 4 | 8 | 16 | 32
    const adjustedHeight = Math.min(height, 32) as 4 | 8 | 16 | 32
    const area = adjustedWidth * adjustedHeight
    const txClass = transformClass(transformType)
    const classContext = txClass === 0 ? 0 : 1
    const scan = coefficientScan(width, height, txClass)
    const levels = this.#levels
    const eobPoints =
      area === 16
        ? this.#eobPoint4x4
        : area === 32
          ? this.#eobPoint4x8
          : area === 64
            ? this.#eobPoint8x8
            : area === 128
              ? this.#eobPoint8x16
              : area === 256
                ? this.#eobPoint16x16
                : area === 512
                  ? this.#eobPoint16x32
                  : this.#eobPoint32x32
    const eobCdf = eobPoints[planeType]?.[area >= 512 ? 0 : classContext]
    const eobExtra =
      sizeContext === 0
        ? this.#eobExtra4x4
        : sizeContext === 1
          ? this.#eobExtra8x8
          : sizeContext === 2
            ? this.#eobExtra16x16
            : sizeContext === 3
              ? this.#eobExtra32x32
              : this.#eobExtra64x64
    const baseEob =
      sizeContext === 0
        ? this.#baseEob4x4
        : sizeContext === 1
          ? this.#baseEob8x8
          : sizeContext === 2
            ? this.#baseEob16x16
            : sizeContext === 3
              ? this.#baseEob32x32
              : this.#baseEob64x64
    const base =
      sizeContext === 0
        ? this.#base4x4
        : sizeContext === 1
          ? this.#base8x8
          : sizeContext === 2
            ? this.#base16x16
            : sizeContext === 3
              ? this.#base32x32
              : this.#base64x64
    const range =
      sizeContext === 0
        ? this.#range4x4
        : sizeContext === 1
          ? this.#range8x8
          : sizeContext === 2
            ? this.#range16x16
            : this.#range32x32
    if (!eobCdf) throw invalidInput('AV1 EOB CDF is missing')
    const eobPoint = this.#symbols.readSymbol(eobCdf) + 1
    // EOB has at most ten bits after the leading one (32x32 coded area).
    let eob = eobPoint < 2 ? eobPoint : (1 << (eobPoint - 2)) + 1
    if (eobPoint >= 3) {
      const extraCdf = eobExtra[planeType]?.[eobPoint - 3]
      if (!extraCdf) throw invalidInput('AV1 EOB extra CDF is missing')
      const highBit = this.#symbols.readSymbol(extraCdf)
      eob += highBit << (eobPoint - 3)
      for (let index = 1; index < eobPoint - 2; index += 1) {
        const shift = eobPoint - 3 - index
        const bit = this.#symbols.readBoolean()
        eob += bit << shift
      }
    }
    if (eob < 1 || eob > area) throw invalidInput(`Invalid AV1 ${width}x${height} EOB: ${eob}`)

    if (coefficients.length < width * adjustedHeight) {
      throw invalidInput('AV1 coefficient scratch is too small')
    }
    for (let scanIndex = eob - 1; scanIndex >= 0; scanIndex -= 1) {
      const entry = scan[scanIndex] ?? 0
      const site = (entry >>> 10) & 2047
      let level: number
      let coefficientContext: number
      if (scanIndex === eob - 1) {
        coefficientContext =
          scanIndex === 0 ? 0 : scanIndex <= area / 8 ? 1 : scanIndex <= area / 4 ? 2 : 3
        const baseEobCdf = baseEob[planeType]?.[coefficientContext]
        if (!baseEobCdf) throw invalidInput('AV1 coefficient EOB base CDF is missing')
        level = this.#symbols.readSymbol(baseEobCdf) + 1
      } else {
        coefficientContext = this.#baseContext(site, txClass, (entry >>> 21) & 63)
        const baseCdf = base[planeType]?.[coefficientContext]
        if (!baseCdf)
          throw invalidInput(`AV1 coefficient base context ${coefficientContext} is missing`)
        level = this.#symbols.readSymbol(baseCdf)
      }
      if (level > 2) {
        const context = this.#rangeContext(site, txClass) + (entry >>> 27)
        const rangeCdf = range[planeType]?.[context]
        if (!rangeCdf) throw invalidInput(`AV1 coefficient range context ${context} is missing`)
        for (let index = 0; index < 4; index += 1) {
          const extra = this.#symbols.readSymbol(rangeCdf)
          level += extra
          if (extra < 3) break
        }
      }
      levels[site] = level
    }

    let lastSite = 0
    let dcCategory = 0
    let levelContext = 0
    for (let scanIndex = 0; scanIndex < eob; scanIndex += 1) {
      const entry = scan[scanIndex] ?? 0
      const site = (entry >>> 10) & 2047
      let magnitude = levels[site] ?? 0
      if (magnitude === 0) continue
      // The sign scan consumes each nonzero site once. Restore its zero halo for the next block.
      levels[site] = 0
      lastSite = Math.max(lastSite, site)
      let sign: number
      if (scanIndex === 0) {
        const signCdf = this.#dcSign[planeType]?.[dcSignContext]
        if (!signCdf) throw invalidInput('AV1 DC sign CDF is missing')
        sign = this.#symbols.readSymbol(signCdf)
      } else sign = this.#symbols.readBoolean()
      if (magnitude > 14) {
        let length = 0
        do {
          length += 1
          if (length > 20) throw invalidInput('AV1 coefficient magnitude exceeds 20 bits')
        } while (this.#symbols.readBoolean() === 0)
        let value = 1
        for (let index = length - 2; index >= 0; index -= 1) {
          value = value * 2 + this.#symbols.readBoolean()
        }
        magnitude = value + 14
      }
      levelContext += magnitude
      // The level pitch is already 64. Use it as the destination stride
      // for 64-wide transforms, whose coded scan is only 32 columns wide.
      const position = width === 64 ? site : entry & 1023
      if (position === 0) dcCategory = sign === 1 ? 1 : 2
      coefficients[position] = sign === 1 ? -magnitude : magnitude
    }
    const activeRows = Math.floor(lastSite / levelPitch) + 1
    return { coefficients, activeRows, dcCategory, eob, levelContext: Math.min(63, levelContext) }
  }

  #baseContext(site: number, txClass: number, offset: number): number {
    if (txClass === 0 && site === 0) return 0
    const levels = this.#levels
    let sum = Math.min(levels[site + 1] ?? 0, 3) + Math.min(levels[site + levelPitch] ?? 0, 3)
    if (txClass === 0) {
      sum +=
        Math.min(levels[site + levelPitch + 1] ?? 0, 3) +
        Math.min(levels[site + 2] ?? 0, 3) +
        Math.min(levels[site + 2 * levelPitch] ?? 0, 3)
      return Math.min((sum + 1) >> 1, 4) + offset
    }
    const stride = txClass === 1 ? 1 : levelPitch
    sum +=
      Math.min(levels[site + 2 * stride] ?? 0, 3) +
      Math.min(levels[site + 3 * stride] ?? 0, 3) +
      Math.min(levels[site + 4 * stride] ?? 0, 3)
    return Math.min((sum + 1) >> 1, 4) + offset
  }

  #rangeContext(site: number, txClass: number): number {
    const levels = this.#levels
    const third = txClass === 0 ? levelPitch + 1 : txClass === 1 ? 2 : 2 * levelPitch
    const sum =
      (levels[site + 1] ?? 0) + (levels[site + levelPitch] ?? 0) + (levels[site + third] ?? 0)
    return Math.min((sum + 1) >> 1, 6)
  }
}
