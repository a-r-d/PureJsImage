import { invalidInput } from '../errors.ts'
import { type HevcCabacContext, initializeHevcCabacContext } from './hevc-cabac.ts'

const initialize = (values: readonly number[], sliceQp: number): HevcCabacContext[] =>
  values.map((value) => initializeHevcCabacContext(value, sliceQp))

const LAST_SIGNIFICANT_PREFIX_INTRA = [
  110, 110, 124, 125, 140, 153, 125, 127, 140, 109, 111, 143, 127, 111, 79, 108, 123, 63,
] as const

const SIGNIFICANT_COEFFICIENT_INTRA = [
  111, 111, 125, 110, 110, 94, 124, 108, 124, 107, 125, 141, 179, 153, 125, 107, 125, 141, 179, 153,
  125, 107, 125, 141, 179, 153, 125, 140, 139, 182, 182, 152, 136, 152, 136, 153, 136, 139, 111,
  136, 139, 111,
] as const

const GREATER_ONE_INTRA = [
  140, 92, 137, 138, 140, 152, 138, 139, 153, 74, 149, 92, 139, 107, 122, 152, 140, 179, 166, 182,
  140, 227, 122, 197,
] as const

// H.265 clause 9.3.2.2, initType 1 (P slices without cabac_init_flag).
const LAST_SIGNIFICANT_PREFIX_P = [
  125, 110, 94, 110, 95, 79, 125, 111, 110, 78, 110, 111, 111, 95, 94, 108, 123, 108,
] as const

const SIGNIFICANT_COEFFICIENT_P = [
  155, 154, 139, 153, 139, 123, 123, 63, 153, 166, 183, 140, 136, 153, 154, 166, 183, 140, 136, 153,
  154, 166, 183, 140, 136, 153, 154, 170, 153, 123, 123, 107, 121, 107, 121, 167, 151, 183, 140,
  151, 183, 140,
] as const

const GREATER_ONE_P = [
  154, 196, 196, 167, 154, 152, 167, 182, 182, 134, 149, 136, 153, 121, 136, 137, 169, 194, 166,
  167, 154, 167, 137, 182,
] as const

// A P slice may request initType 2 via cabac_init_flag.
const LAST_SIGNIFICANT_PREFIX_B = [
  125, 110, 124, 110, 95, 94, 125, 111, 111, 79, 125, 126, 111, 111, 79, 108, 123, 93,
] as const

const SIGNIFICANT_COEFFICIENT_B = [
  170, 154, 139, 153, 139, 123, 123, 63, 124, 166, 183, 140, 136, 153, 154, 166, 183, 140, 136, 153,
  154, 166, 183, 140, 136, 153, 154, 170, 153, 138, 138, 122, 121, 122, 121, 167, 151, 183, 140,
  151, 183, 140,
] as const

const GREATER_ONE_B = [
  154, 196, 167, 167, 154, 152, 167, 182, 182, 134, 149, 136, 153, 121, 136, 122, 169, 208, 166,
  167, 154, 152, 167, 182,
] as const

export class HevcCabacContexts {
  readonly codedSubBlock: readonly HevcCabacContext[]
  readonly coefficientGreaterOne: readonly HevcCabacContext[]
  readonly coefficientGreaterTwo: readonly HevcCabacContext[]
  readonly cuQpDeltaAbsolute: readonly HevcCabacContext[]
  readonly intraChromaPredictionMode: readonly HevcCabacContext[]
  readonly lastSignificantX: readonly HevcCabacContext[]
  readonly lastSignificantY: readonly HevcCabacContext[]
  readonly lumaCbf: readonly HevcCabacContext[]
  readonly partMode: readonly HevcCabacContext[]
  readonly previousIntraLumaPrediction: readonly HevcCabacContext[]
  readonly saoMerge: readonly HevcCabacContext[]
  readonly saoType: readonly HevcCabacContext[]
  readonly significantCoefficient: readonly HevcCabacContext[]
  readonly splitCodingUnit: readonly HevcCabacContext[]
  readonly splitTransform: readonly HevcCabacContext[]
  readonly transformSkip: readonly HevcCabacContext[]
  readonly transquantBypass: readonly HevcCabacContext[]
  readonly chromaCbf: readonly HevcCabacContext[]

  readonly skip: readonly HevcCabacContext[]
  readonly mergeFlag: readonly HevcCabacContext[]
  readonly mergeIndex: readonly HevcCabacContext[]
  readonly predictionMode: readonly HevcCabacContext[]
  readonly mvd: readonly HevcCabacContext[]
  readonly mvp: readonly HevcCabacContext[]
  readonly rootCbf: readonly HevcCabacContext[]

  constructor(sliceQp: number, initType: 0 | 1 | 2 = 0) {
    const predictive = initType !== 0
    const alternate = initType === 2
    this.skip = predictive ? initialize([197, 185, 201], sliceQp) : []
    this.mergeFlag = predictive ? initialize(alternate ? [154] : [110], sliceQp) : []
    this.mergeIndex = predictive ? initialize(alternate ? [137] : [122], sliceQp) : []
    this.predictionMode = predictive ? initialize(alternate ? [134] : [149], sliceQp) : []
    this.mvd = predictive ? initialize(alternate ? [169, 198] : [140, 198], sliceQp) : []
    this.mvp = predictive ? initialize([168], sliceQp) : []
    this.rootCbf = predictive ? initialize([79], sliceQp) : []

    this.saoMerge = initialize([153], sliceQp)
    this.saoType = initialize(alternate ? [160] : predictive ? [185] : [200], sliceQp)
    this.splitCodingUnit = initialize(predictive ? [107, 139, 126] : [139, 141, 157], sliceQp)
    this.transquantBypass = initialize([154], sliceQp)
    this.partMode = initialize(predictive ? [154, 139, 154, 154] : [184], sliceQp)
    this.previousIntraLumaPrediction = initialize(
      alternate ? [183] : predictive ? [154] : [184],
      sliceQp,
    )
    this.intraChromaPredictionMode = initialize(predictive ? [152] : [63], sliceQp)
    this.splitTransform = initialize(
      alternate ? [224, 167, 122] : predictive ? [124, 138, 94] : [153, 138, 138],
      sliceQp,
    )
    this.lumaCbf = initialize(predictive ? [153, 111] : [111, 141], sliceQp)
    this.chromaCbf = initialize(
      alternate ? [149, 92, 167, 154] : predictive ? [149, 107, 167, 154] : [94, 138, 182, 154],
      sliceQp,
    )
    this.cuQpDeltaAbsolute = initialize([154, 154], sliceQp)
    this.transformSkip = initialize([139, 139], sliceQp)
    const lastPrefix = alternate
      ? LAST_SIGNIFICANT_PREFIX_B
      : predictive
        ? LAST_SIGNIFICANT_PREFIX_P
        : LAST_SIGNIFICANT_PREFIX_INTRA
    this.lastSignificantX = initialize(lastPrefix, sliceQp)
    this.lastSignificantY = initialize(lastPrefix, sliceQp)
    this.codedSubBlock = initialize(predictive ? [121, 140, 61, 154] : [91, 171, 134, 141], sliceQp)
    this.significantCoefficient = initialize(
      alternate
        ? SIGNIFICANT_COEFFICIENT_B
        : predictive
          ? SIGNIFICANT_COEFFICIENT_P
          : SIGNIFICANT_COEFFICIENT_INTRA,
      sliceQp,
    )
    this.coefficientGreaterOne = initialize(
      alternate ? GREATER_ONE_B : predictive ? GREATER_ONE_P : GREATER_ONE_INTRA,
      sliceQp,
    )
    this.coefficientGreaterTwo = initialize(
      alternate
        ? [107, 167, 91, 107, 107, 167]
        : predictive
          ? [107, 167, 91, 122, 107, 167]
          : [138, 153, 136, 167, 152, 152],
      sliceQp,
    )
  }

  context(contexts: readonly HevcCabacContext[], index: number, syntax: string): HevcCabacContext {
    if (!Number.isInteger(index) || index < 0) {
      throw invalidInput(`HEVC ${syntax} CABAC context index is invalid`)
    }
    const context = contexts[index]
    if (!context) throw invalidInput(`HEVC ${syntax} CABAC context index is out of range`)
    return context
  }

  #groups() {
    return [
      this.skip,
      this.mergeFlag,
      this.mergeIndex,
      this.predictionMode,
      this.mvd,
      this.mvp,
      this.rootCbf,
      this.saoMerge,
      this.saoType,
      this.splitCodingUnit,
      this.transquantBypass,
      this.partMode,
      this.previousIntraLumaPrediction,
      this.intraChromaPredictionMode,
      this.splitTransform,
      this.lumaCbf,
      this.chromaCbf,
      this.cuQpDeltaAbsolute,
      this.transformSkip,
      this.lastSignificantX,
      this.lastSignificantY,
      this.codedSubBlock,
      this.significantCoefficient,
      this.coefficientGreaterOne,
      this.coefficientGreaterTwo,
    ] as const
  }

  copyFrom(source: HevcCabacContexts): void {
    const targets = this.#groups()
    const sources = source.#groups()
    for (let group = 0; group < targets.length; group += 1) {
      const target = targets[group]
      const sourceGroup = sources[group]
      if (!target || !sourceGroup || target.length !== sourceGroup.length) {
        throw invalidInput('HEVC CABAC context snapshot is inconsistent')
      }
      for (let index = 0; index < target.length; index += 1) {
        const targetContext = target[index]
        const sourceContext = sourceGroup[index]
        if (!targetContext || !sourceContext) {
          throw invalidInput('HEVC CABAC context snapshot is truncated')
        }
        targetContext.copyFrom(sourceContext)
      }
    }
  }
}

export { HevcCabacContexts as HevcIntraCabacContexts }
