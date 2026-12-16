import { invalidInput, unsupportedOperation } from '../errors.ts'
import { coefficientQ0Defaults } from './av1-coeff-q0.ts'
import { coefficientQ1Defaults, coefficientQ3Defaults } from './av1-coeff-q1-q3.ts'
import { coefficientQ2Defaults } from './av1-coeff-q2.ts'
import type { Av1SymbolDecoder } from './av1-symbol.ts'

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

// AV1 alternates diagonal direction only on square transforms. Rectangles
// use increasing rows when tall and decreasing rows when wide.
// One-dimensional transforms use column or row order.
const scanFor = (
  width: CoefficientDimension,
  height: CoefficientDimension,
  txClass: 0 | 1 | 2,
): Uint16Array => {
  const scan = new Uint16Array(width * height)
  if (txClass === 0) {
    let index = 0
    for (let diagonal = 0; diagonal < width + height - 1; diagonal += 1) {
      const first = Math.max(0, diagonal - width + 1)
      const last = Math.min(diagonal, height - 1)
      const forward = width < height || (width === height && (diagonal & 1) === 1)
      for (let row = first; row <= last; row += 1) {
        const y = forward ? row : last + first - row
        scan[index++] = y * (width - 1) + diagonal
      }
    }
  } else if (txClass === 1) {
    for (let index = 0; index < scan.length; index += 1) {
      scan[index] = (index % height) * width + Math.floor(index / height)
    }
  } else {
    for (let index = 0; index < scan.length; index += 1) scan[index] = index
  }
  return scan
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

type CoefficientCdfs = readonly (readonly (readonly Uint16Array[])[])[]

export class Av1CoefficientDecoder {
  readonly #levels = new Uint8Array(36 * levelPitch)
  readonly #symbols: Av1SymbolDecoder
  readonly #quantizerContext: number
  readonly #eobPoint: CoefficientCdfs
  readonly #eobExtra: CoefficientCdfs
  readonly #baseEob: CoefficientCdfs
  readonly #base: CoefficientCdfs
  readonly #range: CoefficientCdfs
  readonly #dcSign = dcSignDefaults.map((plane) =>
    plane.map((value) => new Uint16Array([value, 32768, 0])),
  )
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
    this.#eobPoint = [
      defaults.eob4.map((plane) => plane.map(makeCdf)),
      defaults.eob4x8.map((plane) => plane.map(makeCdf)),
      defaults.eob8.map((plane) => plane.map(makeCdf)),
      defaults.eob8x16.map((plane) => plane.map(makeCdf)),
      defaults.eob16.map((plane) => plane.map(makeCdf)),
      defaults.eob16x32.map((plane) => [makeCdf(plane)]),
      defaults.eob32.map((plane) => [makeCdf(plane)]),
    ]
    this.#eobExtra = [
      defaults.extra4.map((plane) => plane.map(makeCdf)),
      defaults.extra8.map((plane) => plane.map(makeCdf)),
      defaults.extra16.map((plane) => plane.map(makeCdf)),
      defaults.extra32.map((plane) => plane.map(makeCdf)),
      defaults.extra64.map((plane) => plane.map(makeCdf)),
    ]
    this.#baseEob = [
      defaults.baseEob4.map((plane) => plane.map(makeCdf)),
      defaults.baseEob8.map((plane) => plane.map(makeCdf)),
      defaults.baseEob16.map((plane) => plane.map(makeCdf)),
      defaults.baseEob32.map((plane) => plane.map(makeCdf)),
      defaults.baseEob64.map((plane) => plane.map(makeCdf)),
    ]
    this.#base = [
      defaults.base4.map((plane) => plane.map(makeCdf)),
      defaults.base8.map((plane) => plane.map(makeCdf)),
      defaults.base16.map((plane) => plane.map(makeCdf)),
      defaults.base32.map((plane) => plane.map(makeCdf)),
      defaults.base64.map((plane) => plane.map(makeCdf)),
    ]
    this.#range = [
      defaults.range4.map((plane) => plane.map(makeCdf)),
      defaults.range8.map((plane) => plane.map(makeCdf)),
      defaults.range16.map((plane) => plane.map(makeCdf)),
      defaults.range32.map((plane) => plane.map(makeCdf)),
    ]
  }

  animationCdfs(): Uint16Array[] {
    return [
      ...this.#eobPoint,
      ...this.#eobExtra,
      this.#dcSign,
      ...this.#baseEob,
      ...this.#base,
      ...this.#range,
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
    // Areas run from 16 through 1024 in powers of two.
    const eobCdf =
      this.#eobPoint[27 - Math.clz32(area)]?.[planeType]?.[area >= 512 ? 0 : classContext]
    const baseEob = this.#baseEob[sizeContext]?.[planeType]
    const range = this.#range[Math.min(sizeContext, 3)]?.[planeType]
    if (!baseEob || !range) throw invalidInput('AV1 coefficient size context is invalid')
    if (coefficients.length < width * adjustedHeight) {
      throw invalidInput('AV1 coefficient scratch is too small')
    }
    if (!eobCdf) throw invalidInput('AV1 EOB CDF is missing')
    const eobPoint = this.#symbols.readSymbol(eobCdf) + 1
    // EOB has at most ten bits after the leading one (32x32 coded area).
    let eob = eobPoint < 2 ? eobPoint : (1 << (eobPoint - 2)) + 1
    if (eobPoint >= 3) {
      const extraCdf = this.#eobExtra[sizeContext]?.[planeType]?.[eobPoint - 3]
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

    // The last nonzero coefficient has no previously decoded neighbors.
    // For DC-only blocks this also avoids both scans and all level scratch.
    const last = eob - 1
    const lastContext = last === 0 ? 0 : last <= area / 8 ? 1 : last <= area / 4 ? 2 : 3
    const lastCdf = baseEob[lastContext]
    if (!lastCdf) throw invalidInput('AV1 coefficient EOB base CDF is missing')
    let lastLevel = this.#symbols.readSymbol(lastCdf) + 1
    if (last === 0) {
      if (lastLevel > 2) lastLevel = this.#readRange(range, 0)
      const signCdf = this.#dcSign[planeType]?.[dcSignContext]
      if (!signCdf) throw invalidInput('AV1 DC sign CDF is missing')
      const sign = this.#symbols.readSymbol(signCdf)
      if (lastLevel > 14) lastLevel = this.#readGolomb()
      coefficients[0] = sign === 1 ? -lastLevel : lastLevel
      return {
        coefficients,
        activeRows: 1,
        dcCategory: sign === 1 ? 1 : 2,
        eob,
        levelContext: Math.min(63, lastLevel),
      }
    }

    const scan = coefficientScan(width, height, txClass)
    const levels = this.#levels
    const lastEntry = scan[last] ?? 0
    if (lastLevel > 2) lastLevel = this.#readRange(range, lastEntry >>> 27)
    levels[(lastEntry >>> 10) & 2047] = lastLevel
    const base = this.#base[sizeContext]?.[planeType]
    if (!base) throw invalidInput('AV1 coefficient base CDF is missing')
    for (let scanIndex = last - 1; scanIndex >= 0; scanIndex -= 1) {
      const entry = scan[scanIndex] ?? 0
      const site = (entry >>> 10) & 2047
      const context = this.#baseContext(site, txClass, (entry >>> 21) & 63)
      const baseCdf = base[context]
      if (!baseCdf) throw invalidInput(`AV1 coefficient base context ${context} is missing`)
      const level = this.#symbols.readSymbol(baseCdf)
      levels[site] =
        level > 2
          ? this.#readRange(range, this.#rangeContext(site, txClass) + (entry >>> 27))
          : level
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
      if (magnitude > 14) magnitude = this.#readGolomb()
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

  #readRange(range: readonly Uint16Array[], context: number): number {
    const rangeCdf = range[context]
    if (!rangeCdf) throw invalidInput(`AV1 coefficient range context ${context} is missing`)
    let level = 3
    for (let index = 0; index < 4; index += 1) {
      const extra = this.#symbols.readSymbol(rangeCdf)
      level += extra
      if (extra < 3) break
    }
    return level
  }

  #readGolomb(): number {
    let length = 0
    do {
      length += 1
      if (length > 20) throw invalidInput('AV1 coefficient magnitude exceeds 20 bits')
    } while (this.#symbols.readBoolean() === 0)
    let value = 1
    for (let index = length - 2; index >= 0; index -= 1) {
      value = value * 2 + this.#symbols.readBoolean()
    }
    return value + 14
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
