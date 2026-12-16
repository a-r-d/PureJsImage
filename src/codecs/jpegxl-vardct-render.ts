import { throwIfAborted } from '../abort.ts'
import { limitExceeded, unsupportedOperation } from '../errors.ts'
import type { ImageLimits } from '../limits.ts'
import { linearToSrgb } from './icc.ts'
import {
  type JpegXlFrameStructure,
  JpegXlGroupedModularPlanes,
  jpegXlDecodedPixelFormat,
  jpegXlExtraChannelPass,
  jpegXlXybOutputIsLinear,
  prepareJpegXlBandAlpha,
} from './jpegxl-decode.ts'
import { invalidJpegXlInput } from './jpegxl-errors.ts'
import { floatSample } from './jpegxl-native-samples.ts'
import { applyJpegXlPatch } from './jpegxl-patch-blend.ts'
import {
  type JpegXlProgressiveRequest,
  jpegXlEncodedPoint,
  planJpegXlProgressive,
} from './jpegxl-progressive-plan.ts'
import { applyJpegXlSplines } from './jpegxl-splines.ts'
import {
  decodeJpegXlJpegAcGroup,
  decodeJpegXlJpegDcGroup,
  decodeJpegXlJpegHfGlobal,
  decodeJpegXlJpegLfGlobal,
  type JpegXlJpegAcGroup,
  type JpegXlJpegColorCorrelation,
  type JpegXlJpegDcGroup,
  type JpegXlJpegHfGlobal,
  type JpegXlJpegLfGlobal,
  type JpegXlSpline,
  jpegXlVarDctStrategyBlockHeights,
  jpegXlVarDctStrategyBlockWidths,
} from './jpegxl-vardct-jpeg.ts'
import {
  type JpegXlVarDctMemoryLease,
  type JpegXlVarDctMemoryLedger,
  jpegXlHfCoefficientOrderBytesPerPass,
  retainedTypedArrayBytes,
} from './jpegxl-vardct-memory.ts'

const jpegXlAlphaMaximum = (frame: Readonly<JpegXlFrameStructure>): number =>
  frame.extraChannels[frame.selectedAlphaChannel ?? 0]?.bitDepth.sampleFormat === 'floating-point'
    ? 1
    : 2 ** (frame.alphaBitDepth ?? frame.bitDepth) - 1

const jpegXlAlphaSamples = (
  plane: Int32Array | Float64Array,
  frame: Readonly<JpegXlFrameStructure>,
): Float32Array => {
  const descriptor = frame.extraChannels[frame.selectedAlphaChannel ?? 0]
  if (descriptor?.bitDepth.sampleFormat !== 'floating-point' || plane instanceof Float64Array)
    return Float32Array.from(plane)
  const bits = descriptor.bitDepth.bits
  const samples = new Float32Array(plane.length)
  for (let index = 0; index < plane.length; index++) {
    const sample = floatSample(plane[index] ?? 0, bits, descriptor.bitDepth.exponentBits)
    if (!Number.isFinite(sample)) throw invalidJpegXlInput('VarDCT alpha rejects NaN and infinity')
    samples[index] = sample
  }
  return samples
}

export interface JpegXlVarDctPixels {
  readonly width: number
  readonly height: number
  readonly format: 'gray8' | 'rgb8' | 'rgba8' | 'gray16' | 'rgb16' | 'rgba16' | 'rgbf32' | 'rgbaf32'
  readonly data: Uint8Array
  readonly nativeExtraPlanes?: readonly Int32Array[]
  readonly referenceAlpha?: Float64Array
  readonly managedPeakBytes: number
  readonly dcPlanes?: readonly [Float64Array, Float64Array, Float64Array]
  release(): void
}

export interface JpegXlVarDctReference {
  readonly alpha?: Float64Array
  readonly associatedAlpha?: boolean
  readonly width: number
  readonly height: number
  readonly planes: readonly [Float64Array, Float64Array, Float64Array]
}

import {
  defaultJpegXlDct4x8Weights as dct4x8Weights,
  defaultJpegXlDct8Dequantization as defaultDct8Dequantization,
  defaultJpegXlDct4x8Dequantization,
  defaultJpegXlHornussDequantization,
  defaultJpegXlQuantizationBiases as defaultQuantBiases,
  jpegXlDistanceWeights as distanceWeights,
} from './jpegxl-vardct-quantization.ts'

const inverseOpsinMatrix = Object.freeze([
  11.031566901960783, -9.866943921568629, -0.16462299647058826, -3.254147380392157,
  4.418770392156863, -0.16462299647058826, -3.6588512862745097, 2.7129230470588235,
  1.9459282392156863,
])

const opsinBias = 0.0037930732552754493
const opsinBiasCubeRoot = Math.cbrt(opsinBias)

interface ResolvedOpsin {
  readonly matrix: readonly number[]
  readonly biases: readonly number[]
  readonly roots: readonly number[]
}
const defaultOpsin: ResolvedOpsin = {
  matrix: inverseOpsinMatrix,
  biases: [-opsinBias, -opsinBias, -opsinBias],
  roots: [opsinBiasCubeRoot, opsinBiasCubeRoot, opsinBiasCubeRoot],
}
// XYB stores light relative to 255 nits. Scale linear sRGB before applying
// its transfer curve. PQ and HLG have their own reference-white conversion.
export const jpegXlSrgbIntensity = (frame: Readonly<JpegXlFrameStructure>): number =>
  frame.metadataColorSpace === 'srgb' || frame.metadataColorSpace === 'gray'
    ? frame.toneMapping.intensityTarget
    : 255

const resolveOpsin = (
  custom: JpegXlFrameStructure['opsinInverse'],
  intensity = 255,
): ResolvedOpsin => {
  const opsin = custom
    ? {
        matrix: custom.matrix,
        biases: custom.biases,
        roots: custom.biases.map((bias) => Math.cbrt(-bias)),
      }
    : defaultOpsin
  if (intensity === 255) return opsin
  const scale = 255 / intensity
  return { ...opsin, matrix: opsin.matrix.map((value) => value * scale) }
}

const dct2Weights = Object.freeze([
  Object.freeze([3840, 2560, 1280, 640, 480, 300]),
  Object.freeze([960, 640, 320, 180, 140, 120]),
  Object.freeze([640, 320, 128, 64, 32, 16]),
])

const dct4x4Bands = Object.freeze([
  Object.freeze([2200, 0, 0, 0]),
  Object.freeze([392, 0, 0, 0]),
  Object.freeze([112, -0.25, -0.25, -0.5]),
])

const dct32Bands = Object.freeze([
  Object.freeze([
    15718.408309825189, -1.025, -0.98, -0.9012, -0.4, -0.48819395464, -0.421064, -0.27,
  ]),
  Object.freeze([
    7305.763681069598, -0.8041958212306402, -0.7633036457487539, -0.5566037999011146,
    -0.49785304658857626, -0.43699592683512467, -0.4018086652624211, -0.27321683125358037,
  ]),
  Object.freeze([
    3803.5317372121503, -3.060733579805728, -2.0413270132490346, -2.023565015972742,
    -0.5495389509954993, -0.4, -0.4, -0.3,
  ]),
])

const dct8x16Bands = Object.freeze([
  Object.freeze([7240.7734393502, -0.7, -0.7, -0.2, -0.2, -0.2, -0.5]),
  Object.freeze([1448.15468787004, -0.5, -0.5, -0.5, -0.2, -0.2, -0.2]),
  Object.freeze([506.854140754517, -1.4, -0.2, -0.5, -0.5, -1.5, -3.6]),
])

const dct8x32Bands = Object.freeze([
  Object.freeze([16283.249, -1.7812846, -1.6309059, -1.0382179, -0.85, -0.7, -0.9, -1.2360638]),
  Object.freeze([5089.1577, -0.3200494, -0.3536285, -0.3034, -0.61, -0.5, -0.5, -0.6]),
  Object.freeze([3397.7761, -0.32132736, -0.3450762, -0.7034, -0.9, -1, -1, -1.1754606]),
])

const dct16x32Bands = Object.freeze([
  Object.freeze([13844.971, -0.971138, -0.658, -0.42026, -0.22712, -0.2206, -0.226, -0.6]),
  Object.freeze([
    4798.964, -0.6112531, -0.8377079, -0.7901486, -0.26927274, -0.38272768, -0.22924222,
    -0.20719099,
  ]),
  Object.freeze([1807.2369, -1.2, -1.2, -0.7, -0.7, -0.7, -0.4, -0.5]),
])

const commonLargeDctBands = (x: number, y: number, b: number): readonly (readonly number[])[] =>
  Object.freeze([
    Object.freeze([x, -1.025, -0.78, -0.65012, -0.19041574, -0.20819396, -0.421064, -0.32733846]),
    Object.freeze([
      y,
      -0.30419582,
      -0.36330363,
      -0.3566038,
      -0.34430745,
      -0.33699593,
      -0.30180866,
      -0.27321684,
    ]),
    Object.freeze([b, -1.2, -1.2, -0.8, -0.7, -0.7, -0.4, -0.5]),
  ])

const dct64Bands = commonLargeDctBands(23966.166, 8380.191, 4493.024)
const dct32x64Bands = commonLargeDctBands(15358.898, 5597.3604, 2919.9617)

const afvSpecialWeights = Object.freeze([
  Object.freeze([3072, 3072, 256, 256, 256, 414, 0, 0, 0]),
  Object.freeze([1024, 1024, 50, 50, 50, 58, 0, 0, 0]),
  Object.freeze([384, 384, 12, 12, 12, 22, -0.25, -0.25, -0.25]),
])

const afvFrequencies = Object.freeze([
  0, 0, 0.8517778890324296, 5.37778436506804, 0, 0, 4.734747904497923, 5.449245381693219,
  1.6598270267479331, 4, 7.275749096817861, 10.423227632456525, 2.662932286148962,
  7.630657783650829, 8.962388608184032, 12.97166202570235,
])

const afvBasis = Float64Array.from([
  0.25,
  0.25,
  0.25,
  0.25,
  0.25,
  0.25,
  0.25,
  0.25,
  0.25,
  0.25,
  0.25,
  0.25,
  0.25,
  0.25,
  0.25,
  0.25,
  0.876902929799142,
  0.2206518106944235,
  -0.10140050393753763,
  -0.1014005039375375,
  0.2206518106944236,
  -0.10140050393753777,
  -0.10140050393753772,
  -0.10140050393753763,
  -0.10140050393753758,
  -0.10140050393753769,
  -0.1014005039375375,
  -0.10140050393753768,
  -0.10140050393753768,
  -0.10140050393753759,
  -0.10140050393753763,
  -0.10140050393753741,
  0,
  0,
  0.40670075830260755,
  0.44444816619734445,
  0,
  0,
  0.19574399372042936,
  0.2929100136981264,
  -0.40670075830260716,
  -0.19574399372042872,
  0,
  0.11379074460448091,
  -0.44444816619734384,
  -0.29291001369812636,
  -0.1137907446044814,
  0,
  0,
  0,
  -0.21255748058288748,
  0.3085497062849767,
  0,
  0.4706702258572536,
  -0.1621205195722993,
  0,
  -0.21255748058287047,
  -0.16212051957228327,
  -0.47067022585725277,
  -0.1464291867126764,
  0.3085497062849487,
  0,
  -0.14642918671266536,
  0.4251149611657548,
  0,
  -0.7071067811865474,
  0,
  0,
  Math.SQRT1_2,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  -0.4105377591765233,
  0.6235485373547691,
  -0.06435071657946274,
  -0.06435071657946266,
  0.6235485373547694,
  -0.06435071657946284,
  -0.0643507165794628,
  -0.06435071657946274,
  -0.06435071657946272,
  -0.06435071657946279,
  -0.06435071657946266,
  -0.06435071657946277,
  -0.06435071657946277,
  -0.06435071657946273,
  -0.06435071657946274,
  -0.0643507165794626,
  0,
  0,
  -0.4517556589999482,
  0.15854503551840063,
  0,
  -0.04038515160822202,
  0.0074182263792423875,
  0.39351034269210167,
  -0.45175565899994635,
  0.007418226379244351,
  0.1107416575309343,
  0.08298163094882051,
  0.15854503551839705,
  0.3935103426921022,
  0.0829816309488214,
  -0.45175565899994796,
  0,
  0,
  -0.304684750724869,
  0.5112616136591823,
  0,
  0,
  -0.290480129728998,
  -0.06578701549142804,
  0.304684750724884,
  0.2904801297290076,
  0,
  -0.23889773523344604,
  -0.5112616136592012,
  0.06578701549142545,
  0.23889773523345467,
  0,
  0,
  0,
  0.3017929516615495,
  0.25792362796341184,
  0,
  0.16272340142866204,
  0.09520022653475037,
  0,
  0.3017929516615503,
  0.09520022653475055,
  -0.16272340142866173,
  -0.35312385449816297,
  0.25792362796341295,
  0,
  -0.3531238544981624,
  -0.6035859033230976,
  0,
  0,
  0.40824829046386274,
  0,
  0,
  0,
  0,
  -0.4082482904638628,
  -0.4082482904638635,
  0,
  0,
  -0.40824829046386296,
  0,
  0.4082482904638634,
  0.408248290463863,
  0,
  0,
  0,
  0.1747866975480809,
  0.0812611176717539,
  0,
  0,
  -0.3675398009862027,
  -0.307882213957909,
  -0.17478669754808135,
  0.3675398009862011,
  0,
  0.4826689115059883,
  -0.08126111767175039,
  0.30788221395790305,
  -0.48266891150598584,
  0,
  0,
  0,
  -0.21105601049335784,
  0.18567180916109802,
  0,
  0,
  0.49215859013738733,
  -0.38525013709251915,
  0.21105601049335806,
  -0.49215859013738905,
  0,
  0.17419412659916217,
  -0.18567180916109904,
  0.3852501370925211,
  -0.1741941265991621,
  0,
  0,
  0,
  -0.14266084808807264,
  -0.3416446842253372,
  0,
  0.7367497537172237,
  0.24627107722075148,
  -0.08574019035519306,
  -0.14266084808807344,
  0.24627107722075137,
  0.14883399227113567,
  -0.04768680350229251,
  -0.3416446842253373,
  -0.08574019035519267,
  -0.047686803502292804,
  -0.14266084808807242,
  0,
  0,
  -0.13813540350758585,
  0.3302282550303788,
  0,
  0.08755115000587084,
  -0.07946706605909573,
  -0.4613374887461511,
  -0.13813540350758294,
  -0.07946706605910261,
  0.49724647109535086,
  0.12538059448563663,
  0.3302282550303805,
  -0.4613374887461554,
  0.12538059448564315,
  -0.13813540350758452,
  0,
  0,
  -0.17437602599651067,
  0.0702790691196284,
  0,
  -0.2921026642334881,
  0.3623817333531167,
  0,
  -0.1743760259965108,
  0.36238173335311646,
  0.29210266423348785,
  -0.4326608024727445,
  0.07027906911962818,
  0,
  -0.4326608024727457,
  0.34875205199302267,
  0,
  0,
  0.11354987314994337,
  -0.07417504595810355,
  0,
  0.19402893032594343,
  -0.435190496523228,
  0.21918684838857466,
  0.11354987314994257,
  -0.4351904965232251,
  0.5550443808910661,
  -0.25468277124066463,
  -0.07417504595810233,
  0.2191868483885728,
  -0.25468277124066413,
  0.1135498731499429,
])

const interpolateBands = (position: number, maximum: number, bands: readonly number[]): number => {
  const scaled = (position * (bands.length - 1)) / maximum
  const low = Math.min(bands.length - 2, Math.floor(scaled))
  const first = bands[low] ?? 1
  const second = bands[low + 1] ?? first
  return first * (second / first) ** (scaled - low)
}

const makeStrategyDequantization = (): ReadonlyMap<number, readonly Float64Array[]> => {
  const output = new Map<number, readonly Float64Array[]>()
  output.set(0, defaultDct8Dequantization)
  output.set(1, defaultJpegXlHornussDequantization)
  const dct2 = dct2Weights.map((weights) => {
    const table = new Float64Array(64)
    table[0] = 1
    table[1] = table[8] = 1 / (weights[0] ?? 1)
    table[9] = 1 / (weights[1] ?? 1)
    for (let y = 0; y < 2; y += 1) {
      for (let x = 0; x < 2; x += 1) {
        table[y * 8 + x + 2] = 1 / (weights[2] ?? 1)
        table[(y + 2) * 8 + x] = 1 / (weights[2] ?? 1)
        table[(y + 2) * 8 + x + 2] = 1 / (weights[3] ?? 1)
      }
    }
    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 4; x += 1) {
        table[y * 8 + x + 4] = 1 / (weights[4] ?? 1)
        table[(y + 4) * 8 + x] = 1 / (weights[4] ?? 1)
        table[(y + 4) * 8 + x + 4] = 1 / (weights[5] ?? 1)
      }
    }
    return table
  })
  output.set(2, Object.freeze(dct2))

  output.set(
    5,
    Object.freeze(
      dct32Bands.map((bands) =>
        Float64Array.from(distanceWeights(32, 32, bands), (weight) => 1 / weight),
      ),
    ),
  )
  const dct8x16 = Object.freeze(
    dct8x16Bands.map((bands) =>
      Float64Array.from(distanceWeights(8, 16, bands), (weight) => 1 / weight),
    ),
  )
  output.set(6, dct8x16)
  output.set(7, dct8x16)

  const addDct = (
    strategies: readonly number[],
    rows: number,
    columns: number,
    bandsByChannel: readonly (readonly number[])[],
  ): void => {
    const tables = Object.freeze(
      bandsByChannel.map((bands) =>
        Float64Array.from(distanceWeights(rows, columns, bands), (weight) => 1 / weight),
      ),
    )
    for (const strategy of strategies) output.set(strategy, tables)
  }
  addDct([4], 16, 16, [
    [8996.873, -1.3000778, -0.4942453, -0.43909377, -0.6350102, -0.9017726, -1.6162099],
    [3191.4836, -0.67424583, -0.80745816, -0.4492584, -0.3586544, -0.3132239, -0.37615025],
    [1157.504, -2.0531423, -1.4, -0.5068713, -0.4270873, -1.4856834, -4.920914],
  ])
  addDct([8, 9], 8, 32, dct8x32Bands)
  addDct([10, 11], 16, 32, dct16x32Bands)
  addDct([18], 64, 64, dct64Bands)
  addDct([19, 20], 32, 64, dct32x64Bands)

  output.set(12, defaultJpegXlDct4x8Dequantization)
  output.set(13, defaultJpegXlDct4x8Dequantization)

  const dct4x4Weights = dct4x4Bands.map((bands) => distanceWeights(4, 4, bands))
  output.set(
    3,
    Object.freeze(
      dct4x4Weights.map((weights) => {
        const table = new Float64Array(64)
        for (let quadrantY = 0; quadrantY < 2; quadrantY += 1) {
          for (let quadrantX = 0; quadrantX < 2; quadrantX += 1) {
            for (let y = 0; y < 4; y += 1) {
              for (let x = 0; x < 4; x += 1) {
                table[(quadrantY + y * 2) * 8 + quadrantX + x * 2] = 1 / (weights[y * 4 + x] ?? 1)
              }
            }
          }
        }
        return table
      }),
    ),
  )
  const afv = afvSpecialWeights.map((special, channel) => {
    const weights = new Float64Array(64)
    weights[0] = 1
    weights[8] = special[0] ?? 1
    weights[1] = special[1] ?? 1
    weights[16] = special[2] ?? 1
    weights[2] = special[3] ?? 1
    weights[18] = special[4] ?? 1
    const bands = [special[5] ?? 1]
    for (let index = 6; index < 9; index += 1) {
      const value = special[index] ?? 0
      bands.push((bands[index - 6] ?? 1) * (value > 0 ? 1 + value : 1 / (1 - value)))
    }
    const lowFrequency = afvFrequencies[2] ?? 0
    const span = (afvFrequencies[15] ?? 1) - lowFrequency + 1e-6
    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 4; x += 1) {
        if (x < 2 && y < 2) continue
        weights[2 * y * 8 + 2 * x] = interpolateBands(
          (afvFrequencies[y * 4 + x] ?? 0) - lowFrequency,
          span,
          bands,
        )
      }
    }
    const weights4x8 = dct4x8Weights[channel]
    const weights4x4 = dct4x4Weights[channel]
    if (!weights4x8 || !weights4x4) throw invalidJpegXlInput('AFV quantization channel is missing')
    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        if (x !== 0 || y !== 0) weights[(2 * y + 1) * 8 + x] = weights4x8[y * 8 + x] ?? 1
      }
      for (let x = 0; x < 4; x += 1) {
        if (x !== 0 || y !== 0) weights[2 * y * 8 + 2 * x + 1] = weights4x4[y * 4 + x] ?? 1
      }
    }
    return Float64Array.from(weights, (weight) => 1 / weight)
  })
  const frozenAfv = Object.freeze(afv)
  for (const strategy of [14, 15, 16, 17]) output.set(strategy, frozenAfv)
  return output
}

const strategyDequantization = makeStrategyDequantization()

/** Normative dequantization matrices for one transform strategy, shared with the encoder. */
export const jpegXlDequantizationMatrices = (strategy: number): readonly Float64Array[] => {
  const tables = strategyDequantization.get(strategy)
  if (!tables) throw invalidJpegXlInput('transform matrix is missing')
  return tables
}

const strategyQuantizationTable = Object.freeze([
  0, 1, 2, 3, 4, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 10, 10, 11, 12, 12, 13, 14, 14, 15, 16, 16,
])

export const jpegXlSupportedVarDctStrategyIds = Object.freeze([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
] as const)

export const supportsJpegXlVarDctStrategy = (strategy: number): boolean =>
  jpegXlSupportedVarDctStrategyIds.includes(
    strategy as (typeof jpegXlSupportedVarDctStrategyIds)[number],
  )

const applySplines = (
  planes: readonly Float32Array[],
  stride: number,
  width: number,
  height: number,
  splines: readonly JpegXlSpline[],
  quantizationAdjustment: number,
  colorCorrelation: Readonly<JpegXlJpegColorCorrelation>,
): void => {
  applyJpegXlSplines(planes, stride, width, height, splines, quantizationAdjustment, {
    colorFactor: colorCorrelation.colorFactor,
    baseCorrelationX: correlationRatio(colorCorrelation, 0, 0),
    baseCorrelationB: correlationRatio(colorCorrelation, 2, 0),
  })
}

const dctBasis = Float64Array.from({ length: 64 }, (_, index) => {
  const frequency = Math.floor(index / 8)
  const position = index & 7
  return (
    0.5 *
    (frequency === 0 ? Math.SQRT1_2 : 1) *
    Math.cos(((2 * position + 1) * frequency * Math.PI) / 16)
  )
})

const rectangularDctBases = new Map<number, Float64Array>()

const rectangularDctBasis = (size: number): Float64Array => {
  const cached = rectangularDctBases.get(size)
  if (cached) return cached
  const basis = Float64Array.from({ length: size * size }, (_, index) => {
    const frequency = Math.floor(index / size)
    const position = index % size
    return (
      Math.sqrt(2 / size) *
      (frequency === 0 ? Math.SQRT1_2 : 1) *
      Math.cos(((2 * position + 1) * frequency * Math.PI) / (2 * size))
    )
  })
  rectangularDctBases.set(size, basis)
  return basis
}

const adjustQuantizationBias = (
  value: number,
  channel: number,
  biases: readonly number[] = defaultQuantBiases,
): number => {
  const absolute = Math.abs(value)
  if (absolute === 0) return 0
  if (absolute === 1) {
    return Math.sign(value) * (biases[channel] ?? 1)
  }
  return value - (biases[3] ?? 0.145) / value
}

const correlationRatio = (
  correlation: Readonly<JpegXlJpegColorCorrelation>,
  channel: 0 | 2,
  local: number,
): number =>
  (channel === 0 ? correlation.baseCorrelationX : correlation.baseCorrelationB) +
  local / correlation.colorFactor

// Both render paths reconstruct X and B from the same luma coefficients.
const restoreColorCorrelation = (
  coefficients: readonly [Float64Array, Float64Array, Float64Array],
  count: number,
  correlation: Readonly<JpegXlJpegColorCorrelation>,
  group: Readonly<JpegXlJpegDcGroup>,
  blockWidth: number,
  blockX: number,
  blockY: number,
): void => {
  const tile = Math.floor(blockY / 8) * Math.ceil(blockWidth / 8) + Math.floor(blockX / 8)
  const localX = group.colorCorrelationX[tile]
  const localB = group.colorCorrelationB[tile]
  if (localX === undefined || localB === undefined)
    throw invalidJpegXlInput('VarDCT color-correlation tile is missing')
  const ratioX = correlationRatio(correlation, 0, localX)
  const ratioB = correlationRatio(correlation, 2, localB)
  const [x, y, b] = coefficients
  for (let i = 0; i < count; i++) {
    const value = y[i] ?? 0
    if (value === 0) continue
    x[i] = (x[i] ?? 0) + value * ratioX
    b[i] = (b[i] ?? 0) + value * ratioB
  }
}

const dcCorrelationRatio = (
  correlation: Readonly<JpegXlJpegColorCorrelation>,
  channel: 0 | 2,
): number =>
  correlationRatio(correlation, channel, channel === 0 ? correlation.yToXDc : correlation.yToBDc)

const smoothDcAt = (
  plane: Float64Array,
  index: number,
  width: number,
  centerWeight: number,
  sideWeight: number,
  cornerWeight: number,
): number =>
  (plane[index] ?? 0) * centerWeight +
  ((plane[index - 1] ?? 0) +
    (plane[index + 1] ?? 0) +
    (plane[index - width] ?? 0) +
    (plane[index + width] ?? 0)) *
    sideWeight +
  ((plane[index - width - 1] ?? 0) +
    (plane[index - width + 1] ?? 0) +
    (plane[index + width - 1] ?? 0) +
    (plane[index + width + 1] ?? 0)) *
    cornerWeight

const applyAdaptiveDcSmoothing = (
  planes: readonly [Float64Array, Float64Array, Float64Array],
  width: number,
  height: number,
  dcFactors: readonly [number, number, number],
): void => {
  if (width <= 2 || height <= 2) return
  const sideWeight = 0.20345139757231578
  const cornerWeight = 0.0334829185968739
  const centerWeight = 1 - 4 * (sideWeight + cornerWeight)
  const factor0 = dcFactors[0]
  const factor1 = dcFactors[1]
  const factor2 = dcFactors[2]
  if (factor0 === 0 || factor1 === 0 || factor2 === 0) {
    throw invalidJpegXlInput('adaptive DC smoothing metadata is invalid')
  }
  const plane0 = planes[0]
  const plane1 = planes[1]
  const plane2 = planes[2]
  const smoothed = [planes[0].slice(), planes[1].slice(), planes[2].slice()] as const
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x
      const center0 = plane0[index] ?? 0
      const center1 = plane1[index] ?? 0
      const center2 = plane2[index] ?? 0
      const smooth0 = smoothDcAt(plane0, index, width, centerWeight, sideWeight, cornerWeight)
      const smooth1 = smoothDcAt(plane1, index, width, centerWeight, sideWeight, cornerWeight)
      const smooth2 = smoothDcAt(plane2, index, width, centerWeight, sideWeight, cornerWeight)
      const gap = Math.max(
        0.5,
        Math.abs((center0 - smooth0) / factor0),
        Math.abs((center1 - smooth1) / factor1),
        Math.abs((center2 - smooth2) / factor2),
      )
      const mix = Math.max(0, 3 - 4 * gap)
      smoothed[0][index] = center0 + (smooth0 - center0) * mix
      smoothed[1][index] = center1 + (smooth1 - center1) * mix
      smoothed[2][index] = center2 + (smooth2 - center2) * mix
    }
  }
  for (let channel = 0; channel < 3; channel += 1) {
    const plane = planes[channel]
    const output = smoothed[channel]
    if (!plane || !output) throw invalidJpegXlInput('adaptive DC smoothing plane is missing')
    plane.set(output)
  }
}

const inverseDct8Native = (
  coefficients: Float64Array,
  intermediate: Float64Array,
  destination: Float32Array,
  destinationWidth: number,
  destinationX: number,
  destinationY: number,
  activeVertical: Uint16Array,
): void => {
  let activeVerticalCount = 0
  for (let vertical = 0; vertical < 8; vertical += 1) {
    const rowOffset = vertical * 8
    let value0 = 0
    let value1 = 0
    let value2 = 0
    let value3 = 0
    let value4 = 0
    let value5 = 0
    let value6 = 0
    let value7 = 0
    let active = false
    for (let horizontal = 0; horizontal < 8; horizontal += 1) {
      const coefficient = coefficients[horizontal * 8 + vertical] ?? 0
      if (coefficient === 0) continue
      active = true
      const basisOffset = horizontal * 8
      value0 += coefficient * (dctBasis[basisOffset] ?? 0)
      value1 += coefficient * (dctBasis[basisOffset + 1] ?? 0)
      value2 += coefficient * (dctBasis[basisOffset + 2] ?? 0)
      value3 += coefficient * (dctBasis[basisOffset + 3] ?? 0)
      value4 += coefficient * (dctBasis[basisOffset + 4] ?? 0)
      value5 += coefficient * (dctBasis[basisOffset + 5] ?? 0)
      value6 += coefficient * (dctBasis[basisOffset + 6] ?? 0)
      value7 += coefficient * (dctBasis[basisOffset + 7] ?? 0)
    }
    if (!active) continue
    activeVertical[activeVerticalCount++] = vertical
    intermediate[rowOffset] = value0
    intermediate[rowOffset + 1] = value1
    intermediate[rowOffset + 2] = value2
    intermediate[rowOffset + 3] = value3
    intermediate[rowOffset + 4] = value4
    intermediate[rowOffset + 5] = value5
    intermediate[rowOffset + 6] = value6
    intermediate[rowOffset + 7] = value7
  }
  for (let y = 0; y < 8; y += 1) {
    let value0 = 0
    let value1 = 0
    let value2 = 0
    let value3 = 0
    let value4 = 0
    let value5 = 0
    let value6 = 0
    let value7 = 0
    for (let activeIndex = 0; activeIndex < activeVerticalCount; activeIndex += 1) {
      const vertical = activeVertical[activeIndex] ?? 0
      const rowOffset = vertical * 8
      const basis = dctBasis[rowOffset + y] ?? 0
      value0 += basis * (intermediate[rowOffset] ?? 0)
      value1 += basis * (intermediate[rowOffset + 1] ?? 0)
      value2 += basis * (intermediate[rowOffset + 2] ?? 0)
      value3 += basis * (intermediate[rowOffset + 3] ?? 0)
      value4 += basis * (intermediate[rowOffset + 4] ?? 0)
      value5 += basis * (intermediate[rowOffset + 5] ?? 0)
      value6 += basis * (intermediate[rowOffset + 6] ?? 0)
      value7 += basis * (intermediate[rowOffset + 7] ?? 0)
    }
    const outputOffset = (destinationY + y) * destinationWidth + destinationX
    destination[outputOffset] = value0 * 8
    destination[outputOffset + 1] = value1 * 8
    destination[outputOffset + 2] = value2 * 8
    destination[outputOffset + 3] = value3 * 8
    destination[outputOffset + 4] = value4 * 8
    destination[outputOffset + 5] = value5 * 8
    destination[outputOffset + 6] = value6 * 8
    destination[outputOffset + 7] = value7 * 8
  }
}

const inverseDctRectangle = (
  coefficients: Float64Array,
  outputWidth: number,
  outputHeight: number,
  intermediate: Float64Array,
  destination: Float32Array,
  destinationWidth: number,
  destinationX: number,
  destinationY: number,
  activeVerticalScratch?: Uint16Array,
): void => {
  const scale = Math.sqrt(outputWidth * outputHeight)
  const horizontalBasis = rectangularDctBasis(outputWidth)
  const verticalBasis = rectangularDctBasis(outputHeight)
  const activeVertical = activeVerticalScratch ?? new Uint16Array(outputHeight)
  let activeVerticalCount = 0
  for (let vertical = 0; vertical < outputHeight; vertical += 1) {
    const intermediateOffset = vertical * outputWidth
    intermediate.fill(0, intermediateOffset, intermediateOffset + outputWidth)
    let active = false
    for (let horizontal = 0; horizontal < outputWidth; horizontal += 1) {
      const coefficientIndex =
        outputHeight >= outputWidth
          ? horizontal * outputHeight + vertical
          : vertical * outputWidth + horizontal
      const coefficient = coefficients[coefficientIndex] ?? 0
      if (coefficient === 0) continue
      active = true
      const basisOffset = horizontal * outputWidth
      for (let x = 0; x < outputWidth; x += 1) {
        intermediate[intermediateOffset + x] =
          (intermediate[intermediateOffset + x] ?? 0) +
          coefficient * (horizontalBasis[basisOffset + x] ?? 0)
      }
    }
    if (active) activeVertical[activeVerticalCount++] = vertical
  }
  for (let y = 0; y < outputHeight; y += 1) {
    let x = 0
    // Adjacent columns use the same active frequencies and vertical basis.
    // Accumulate each column in the original order, with one lookup per four.
    for (; x + 3 < outputWidth; x += 4) {
      let a = 0,
        b = 0,
        c = 0,
        d = 0
      for (let i = 0; i < activeVerticalCount; i++) {
        const vertical = activeVertical[i] ?? 0
        const index = vertical * outputWidth + x
        const basis = verticalBasis[vertical * outputHeight + y] ?? 0
        a += (intermediate[index] ?? 0) * basis
        b += (intermediate[index + 1] ?? 0) * basis
        c += (intermediate[index + 2] ?? 0) * basis
        d += (intermediate[index + 3] ?? 0) * basis
      }
      const target = (destinationY + y) * destinationWidth + destinationX + x
      destination[target] = a * scale
      destination[target + 1] = b * scale
      destination[target + 2] = c * scale
      destination[target + 3] = d * scale
    }
    for (; x < outputWidth; x += 1) {
      let sample = 0
      for (let activeIndex = 0; activeIndex < activeVerticalCount; activeIndex += 1) {
        const vertical = activeVertical[activeIndex] ?? 0
        sample +=
          (intermediate[vertical * outputWidth + x] ?? 0) *
          (verticalBasis[vertical * outputHeight + y] ?? 0)
      }
      destination[(destinationY + y) * destinationWidth + destinationX + x] = sample * scale
    }
  }
}

const lowFrequencyResampleScales = (size: number): Float64Array => {
  const scales = new Float64Array(size)
  const dctSize = size * 8
  for (let frequency = 0; frequency < size; frequency += 1) {
    let downsampleScale = 1
    for (let divisor = dctSize * 2; divisor >= dctSize / 2; divisor /= 2) {
      downsampleScale *= Math.cos((frequency * Math.PI) / divisor)
    }
    scales[frequency] = 1 / downsampleScale
  }
  return scales
}

const lowFrequencyResampleScaleCache = Object.freeze(
  Array.from({ length: 33 }, (_, size) =>
    size === 0 ? new Float64Array() : lowFrequencyResampleScales(size),
  ),
)

const forwardScaledDct = (
  samples: Float64Array,
  width: number,
  height: number,
  coefficients: Float64Array,
): void => {
  const areaScale = Math.sqrt(width * height)
  const horizontalBasis = rectangularDctBasis(width)
  const verticalBasis = rectangularDctBasis(height)
  for (let vertical = 0; vertical < height; vertical += 1) {
    for (let horizontal = 0; horizontal < width; horizontal += 1) {
      let coefficient = 0
      for (let y = 0; y < height; y += 1) {
        const verticalWeight = verticalBasis[vertical * height + y] ?? 0
        for (let x = 0; x < width; x += 1) {
          coefficient +=
            (samples[y * width + x] ?? 0) *
            (horizontalBasis[horizontal * width + x] ?? 0) *
            verticalWeight
        }
      }
      coefficients[vertical * width + horizontal] = coefficient / areaScale
    }
  }
}

const singleBlockBasis = Math.sqrt(2) * Math.SQRT1_2

const populateLowestFrequencies = (
  values: Float64Array,
  dcSamples: Float64Array,
  blockWidth: number,
  blockHeight: number,
  frequencyScratch: Float64Array,
): void => {
  if (blockWidth === 1 && blockHeight === 1) {
    // Keep the two rounded 1x1 basis multiplications used by forwardScaledDct.
    values[0] = (dcSamples[0] ?? 0) * singleBlockBasis * singleBlockBasis
    return
  }
  forwardScaledDct(dcSamples, blockWidth, blockHeight, frequencyScratch)
  const horizontalScales = lowFrequencyResampleScaleCache[blockWidth]
  const verticalScales = lowFrequencyResampleScaleCache[blockHeight]
  if (!horizontalScales || !verticalScales) {
    throw invalidJpegXlInput('low-frequency transform dimension is invalid')
  }
  const outputWidth = blockWidth * 8
  const outputHeight = blockHeight * 8
  for (let vertical = 0; vertical < blockHeight; vertical += 1) {
    for (let horizontal = 0; horizontal < blockWidth; horizontal += 1) {
      const nativeIndex =
        outputHeight >= outputWidth
          ? horizontal * outputHeight + vertical
          : vertical * outputWidth + horizontal
      values[nativeIndex] =
        (frequencyScratch[vertical * blockWidth + horizontal] ?? 0) *
        (horizontalScales[horizontal] ?? 1) *
        (verticalScales[vertical] ?? 1)
    }
  }
}

const inverseDct2TopBlock = (
  coefficients: Float64Array,
  output: Float64Array,
  destination: Float32Array,
  destinationWidth: number,
  destinationX: number,
  destinationY: number,
): void => {
  // Only the top-left quadrant comes from the previous stage. Expand
  // backwards so the writes never overwrite a value we still need.
  output[0] = coefficients[0] ?? 0
  for (let half = 1; half <= 4; half *= 2) {
    for (let y = half - 1; y >= 0; y--) {
      for (let x = half - 1; x >= 0; x--) {
        const c00 = output[y * 8 + x] ?? 0
        const c01 = coefficients[y * 8 + half + x] ?? 0
        const c10 = coefficients[(y + half) * 8 + x] ?? 0
        const c11 = coefficients[(y + half) * 8 + half + x] ?? 0
        output[y * 2 * 8 + x * 2] = c00 + c01 + c10 + c11
        output[y * 2 * 8 + x * 2 + 1] = c00 + c01 - c10 - c11
        output[(y * 2 + 1) * 8 + x * 2] = c00 - c01 + c10 - c11
        output[(y * 2 + 1) * 8 + x * 2 + 1] = c00 - c01 - c10 + c11
      }
    }
  }
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      destination[(destinationY + y) * destinationWidth + destinationX + x] = output[y * 8 + x] ?? 0
    }
  }
}

const inverseHornuss = (
  coefficients: Float64Array,
  intermediate: Float64Array,
  destination: Float32Array,
  destinationWidth: number,
  destinationX: number,
  destinationY: number,
): void => {
  intermediate.set(coefficients.subarray(0, 64), 0)
  const c00 = intermediate[0] ?? 0
  const c01 = intermediate[1] ?? 0
  const c10 = intermediate[8] ?? 0
  const c11 = intermediate[9] ?? 0
  intermediate[0] = c00 + c01 + c10 + c11
  intermediate[1] = c00 + c01 - c10 - c11
  intermediate[8] = c00 - c01 + c10 - c11
  intermediate[9] = c00 - c01 - c10 + c11
  const scratchOffset = 64
  for (let cellY = 0; cellY < 2; cellY += 1) {
    for (let cellX = 0; cellX < 2; cellX += 1) {
      const scratchBase = scratchOffset + (cellY * 2 + cellX) * 16
      let residualSum = 0
      for (let y = 0; y < 4; y += 1) {
        for (let x = 0; x < 4; x += 1) {
          const value = intermediate[(cellY + y * 2) * 8 + cellX + x * 2] ?? 0
          intermediate[scratchBase + y * 4 + x] = value
          if (x !== 0 || y !== 0) residualSum += value
        }
      }
      const average = (intermediate[scratchBase] ?? 0) - residualSum / 16
      intermediate[scratchBase] = intermediate[scratchBase + 5] ?? 0
      intermediate[scratchBase + 5] = 0
      for (let index = 0; index < 16; index += 1) {
        intermediate[scratchBase + index] = (intermediate[scratchBase + index] ?? 0) + average
      }
      for (let y = 0; y < 4; y += 1) {
        for (let x = 0; x < 4; x += 1) {
          destination[
            (destinationY + cellY * 4 + y) * destinationWidth + destinationX + cellX * 4 + x
          ] = intermediate[scratchBase + y * 4 + x] ?? 0
        }
      }
    }
  }
}

const inverseDct8x4 = (
  coefficients: Float64Array,
  intermediate: Float64Array,
  destination: Float32Array,
  destinationWidth: number,
  destinationX: number,
  destinationY: number,
): void => {
  const dc0 = coefficients[0] ?? 0
  const dc1 = coefficients[8] ?? 0
  for (let half = 0; half < 2; half += 1) {
    const block = new Float64Array(32)
    block[0] = half === 0 ? dc0 + dc1 : dc0 - dc1
    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        if (x !== 0 || y !== 0) block[y * 8 + x] = coefficients[(half + y * 2) * 8 + x] ?? 0
      }
    }
    inverseDctRectangle(
      block,
      4,
      8,
      intermediate,
      destination,
      destinationWidth,
      destinationX + half * 4,
      destinationY,
    )
  }
}

const inverseDct4x8 = (
  coefficients: Float64Array,
  intermediate: Float64Array,
  destination: Float32Array,
  destinationWidth: number,
  destinationX: number,
  destinationY: number,
): void => {
  const dc0 = coefficients[0] ?? 0
  const dc1 = coefficients[8] ?? 0
  for (let half = 0; half < 2; half += 1) {
    const block = new Float64Array(32)
    block[0] = half === 0 ? dc0 + dc1 : dc0 - dc1
    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        if (x !== 0 || y !== 0) block[y * 8 + x] = coefficients[(half + y * 2) * 8 + x] ?? 0
      }
    }
    inverseDctRectangle(
      block,
      8,
      4,
      intermediate,
      destination,
      destinationWidth,
      destinationX,
      destinationY + half * 4,
    )
  }
}

const inverseDct4x4 = (
  coefficients: Float64Array,
  coefficientScratch: Float64Array,
  transformScratch: Float64Array,
  destination: Float32Array,
  destinationWidth: number,
  destinationX: number,
  destinationY: number,
): void => {
  const block00 = coefficients[0] ?? 0
  const block01 = coefficients[1] ?? 0
  const block10 = coefficients[8] ?? 0
  const block11 = coefficients[9] ?? 0
  const dc00 = block00 + block01 + block10 + block11
  const dc01 = block00 + block01 - block10 - block11
  const dc10 = block00 - block01 + block10 - block11
  const dc11 = block00 - block01 - block10 + block11
  for (let quadrantY = 0; quadrantY < 2; quadrantY += 1) {
    for (let quadrantX = 0; quadrantX < 2; quadrantX += 1) {
      coefficientScratch[0] =
        quadrantY === 0 ? (quadrantX === 0 ? dc00 : dc01) : quadrantX === 0 ? dc10 : dc11
      for (let y = 0; y < 4; y += 1) {
        for (let x = 0; x < 4; x += 1) {
          if (x !== 0 || y !== 0) {
            coefficientScratch[y * 4 + x] =
              coefficients[(quadrantY + y * 2) * 8 + quadrantX + x * 2] ?? 0
          }
        }
      }
      inverseDctRectangle(
        coefficientScratch,
        4,
        4,
        transformScratch,
        destination,
        destinationWidth,
        destinationX + quadrantX * 4,
        destinationY + quadrantY * 4,
      )
    }
  }
}

const inverseAfv = (
  coefficients: Float64Array,
  kind: number,
  intermediate: Float64Array,
  destination: Float32Array,
  destinationWidth: number,
  destinationX: number,
  destinationY: number,
): void => {
  const afvX = kind & 1
  const afvY = kind >>> 1
  const block00 = coefficients[0] ?? 0
  const block01 = coefficients[1] ?? 0
  const block10 = coefficients[8] ?? 0
  const dc0 = (block00 + block10 + block01) * 4
  const dc1 = block00 + block10 - block01
  const dc2 = block00 - block10

  const afvCoefficients = new Float64Array(16)
  afvCoefficients[0] = dc0
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      if (x !== 0 || y !== 0) afvCoefficients[y * 4 + x] = coefficients[y * 16 + x * 2] ?? 0
    }
  }
  const afvPixels = new Float64Array(16)
  for (let pixel = 0; pixel < 16; pixel += 1) {
    let value = 0
    for (let coefficient = 0; coefficient < 16; coefficient += 1) {
      value += (afvCoefficients[coefficient] ?? 0) * (afvBasis[coefficient * 16 + pixel] ?? 0)
    }
    afvPixels[pixel] = value
  }
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      const sourceY = afvY === 1 ? 3 - y : y
      const sourceX = afvX === 1 ? 3 - x : x
      destination[(destinationY + afvY * 4 + y) * destinationWidth + destinationX + afvX * 4 + x] =
        afvPixels[sourceY * 4 + sourceX] ?? 0
    }
  }

  const dct4 = new Float64Array(16)
  dct4[0] = dc1
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      if (x !== 0 || y !== 0) dct4[y * 4 + x] = coefficients[y * 16 + x * 2 + 1] ?? 0
    }
  }
  inverseDctRectangle(
    dct4,
    4,
    4,
    intermediate,
    destination,
    destinationWidth,
    destinationX + (afvX === 1 ? 0 : 4),
    destinationY + afvY * 4,
  )

  const dct4x8 = new Float64Array(32)
  dct4x8[0] = dc2
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      if (x !== 0 || y !== 0) dct4x8[y * 8 + x] = coefficients[(y * 2 + 1) * 8 + x] ?? 0
    }
  }
  inverseDctRectangle(
    dct4x8,
    8,
    4,
    intermediate,
    destination,
    destinationWidth,
    destinationX,
    destinationY + (afvY === 1 ? 0 : 4),
  )
}

/** Normative inverse transform of one block; coefficients use the decoder's native layout. */
export const inverseJpegXlTransform = (
  strategy: number,
  coefficients: Float64Array,
  intermediate: Float64Array,
  output: Float32Array,
  active: Uint16Array,
  coefficientScratch?: Float64Array,
): void => {
  const bw = jpegXlVarDctStrategyBlockWidths[strategy] ?? 0
  const bh = jpegXlVarDctStrategyBlockHeights[strategy] ?? 0
  const width = bw * 8,
    height = bh * 8
  if (
    width < 8 ||
    height < 8 ||
    coefficients.length !== width * height ||
    output.length !== width * height
  )
    throw invalidJpegXlInput('inverse transform extent differs')
  if (strategy === 0) inverseDct8Native(coefficients, intermediate, output, width, 0, 0, active)
  else if (strategy === 1) inverseHornuss(coefficients, intermediate, output, width, 0, 0)
  else if (strategy === 2) inverseDct2TopBlock(coefficients, intermediate, output, width, 0, 0)
  else if (strategy === 3)
    inverseDct4x4(
      coefficients,
      coefficientScratch ?? new Float64Array(64),
      intermediate,
      output,
      width,
      0,
      0,
    )
  else if (strategy === 12) inverseDct4x8(coefficients, intermediate, output, width, 0, 0)
  else if (strategy === 13) inverseDct8x4(coefficients, intermediate, output, width, 0, 0)
  else if (strategy >= 14 && strategy <= 17)
    inverseAfv(coefficients, strategy - 14, intermediate, output, width, 0, 0)
  else inverseDctRectangle(coefficients, width, height, intermediate, output, width, 0, 0, active)
}

type LoopFilterParameters = Pick<
  JpegXlFrameStructure,
  'gaborishWeights' | 'epfWeights' | 'epfSigma' | 'epfSharpness'
>

const applyDefaultGaborish = (
  frame: Readonly<LoopFilterParameters>,
  planes: readonly Float32Array[],
  stride: number,
  width: number,
  height: number,
  scratch = new Float32Array(stride * height),
): void => {
  for (let channel = 0; channel < planes.length; channel++) {
    const plane = planes[channel]
    if (!plane) throw invalidJpegXlInput('gaborish plane is missing')
    const adjacent = frame.gaborishWeights?.[channel * 2] ?? 1.1 * 0.104699568
    const diagonal = frame.gaborishWeights?.[channel * 2 + 1] ?? 1.1 * 0.055680538
    const normalization = 1 / (1 + 4 * (adjacent + diagonal))
    const centerWeight = normalization
    const adjacentWeight = adjacent * normalization
    const diagonalWeight = diagonal * normalization
    for (let y = 1; y < height - 1; y += 1) {
      const row = y * stride
      const top = row - stride
      const bottom = row + stride
      for (let x = 1; x < width - 1; x += 1) {
        const index = row + x
        scratch[index] =
          (plane[index] ?? 0) * centerWeight +
          ((plane[index - 1] ?? 0) +
            (plane[index + 1] ?? 0) +
            (plane[top + x] ?? 0) +
            (plane[bottom + x] ?? 0)) *
            adjacentWeight +
          ((plane[top + x - 1] ?? 0) +
            (plane[top + x + 1] ?? 0) +
            (plane[bottom + x - 1] ?? 0) +
            (plane[bottom + x + 1] ?? 0)) *
            diagonalWeight
      }
    }
    for (let y = 0; y < height; y += 1) {
      if (y !== 0 && y !== height - 1 && width > 2) {
        const row = y * stride
        const top = row - stride
        const bottom = row + stride
        scratch[row] =
          (plane[row] ?? 0) * centerWeight +
          ((plane[row] ?? 0) + (plane[row + 1] ?? 0) + (plane[top] ?? 0) + (plane[bottom] ?? 0)) *
            adjacentWeight +
          ((plane[top] ?? 0) +
            (plane[top + 1] ?? 0) +
            (plane[bottom] ?? 0) +
            (plane[bottom + 1] ?? 0)) *
            diagonalWeight
        const right = row + width - 1
        scratch[right] =
          (plane[right] ?? 0) * centerWeight +
          ((plane[right - 1] ?? 0) +
            (plane[right] ?? 0) +
            (plane[top + width - 1] ?? 0) +
            (plane[bottom + width - 1] ?? 0)) *
            adjacentWeight +
          ((plane[top + width - 2] ?? 0) +
            (plane[top + width - 1] ?? 0) +
            (plane[bottom + width - 2] ?? 0) +
            (plane[bottom + width - 1] ?? 0)) *
            diagonalWeight
        continue
      }
      const topY = y === 0 ? 0 : y - 1
      const bottomY = y === height - 1 ? height - 1 : y + 1
      for (let x = 0; x < width; x += 1) {
        const leftX = x === 0 ? 0 : x - 1
        const rightX = x === width - 1 ? width - 1 : x + 1
        const index = y * stride + x
        scratch[index] =
          (plane[index] ?? 0) * centerWeight +
          ((plane[y * stride + leftX] ?? 0) +
            (plane[y * stride + rightX] ?? 0) +
            (plane[topY * stride + x] ?? 0) +
            (plane[bottomY * stride + x] ?? 0)) *
            adjacentWeight +
          ((plane[topY * stride + leftX] ?? 0) +
            (plane[topY * stride + rightX] ?? 0) +
            (plane[bottomY * stride + leftX] ?? 0) +
            (plane[bottomY * stride + rightX] ?? 0)) *
            diagonalWeight
      }
    }
    plane.set(scratch.subarray(0, stride * height))
  }
}

const mirroredIndex = (index: number, size: number): number => {
  if (size === 1) return 0
  let mirrored = index
  while (mirrored < 0 || mirrored >= size) {
    if (mirrored < 0) mirrored = -mirrored - 1
    else mirrored = 2 * size - mirrored - 1
  }
  return mirrored
}

const epfSample = (
  plane: Float32Array,
  stride: number,
  width: number,
  height: number,
  x: number,
  y: number,
): number => plane[mirroredIndex(y, height) * stride + mirroredIndex(x, width)] ?? 0

const epfPatchOffsets = Object.freeze([
  Object.freeze([0, 0]),
  Object.freeze([-1, 0]),
  Object.freeze([0, -1]),
  Object.freeze([1, 0]),
  Object.freeze([0, 1]),
])

const epfCandidateCoordinates = Object.freeze({
  0: new Int8Array([
    -2, 0, -1, -1, -1, 0, -1, 1, 0, -2, 0, -1, 0, 1, 0, 2, 1, -1, 1, 0, 1, 1, 2, 0,
  ]),
  1: new Int8Array([-1, 0, 0, -1, 0, 1, 1, 0]),
  2: new Int8Array([-1, 0, 0, -1, 0, 1, 1, 0]),
})

const applyDefaultEpfStage1EdgePixel = (
  planes: readonly [Float32Array, Float32Array, Float32Array],
  output: readonly [Float32Array, Float32Array, Float32Array],
  stride: number,
  width: number,
  height: number,
  blockWidth: number,
  inverseSigmas: Float64Array<ArrayBufferLike>,
  blockRowOffset: number,
  x: number,
  y: number,
): void => {
  const coordinates = epfCandidateCoordinates[1]
  const scales = [40, 5, 3.5] as const
  const centerIndex = y * stride + x
  const inverseSigma = inverseSigmas[(blockRowOffset + (y >>> 3)) * blockWidth + (x >>> 3)] ?? 0
  if (inverseSigma < -3.9052429175127) {
    output[0][centerIndex] = planes[0][centerIndex] ?? 0
    output[1][centerIndex] = planes[1][centerIndex] ?? 0
    output[2][centerIndex] = planes[2][centerIndex] ?? 0
    return
  }
  const scaledInverseSigma =
    inverseSigma *
    1.65 *
    ((y & 7) === 0 || (y & 7) === 7 || (x & 7) === 0 || (x & 7) === 7 ? 2 / 3 : 1)
  let sum0 = planes[0][centerIndex] ?? 0
  let sum1 = planes[1][centerIndex] ?? 0
  let sum2 = planes[2][centerIndex] ?? 0
  let totalWeight = 1
  for (let coordinate = 0; coordinate < coordinates.length; coordinate += 2) {
    const offsetY = coordinates[coordinate] ?? 0
    const offsetX = coordinates[coordinate + 1] ?? 0
    let sad = 0
    for (let channel = 0; channel < 3; channel += 1) {
      const plane = channel === 0 ? planes[0] : channel === 1 ? planes[1] : planes[2]
      let channelSad = 0
      for (const patchOffset of epfPatchOffsets) {
        const patchY = patchOffset[0] ?? 0
        const patchX = patchOffset[1] ?? 0
        channelSad += Math.abs(
          epfSample(plane, stride, width, height, x + patchX, y + patchY) -
            epfSample(plane, stride, width, height, x + offsetX + patchX, y + offsetY + patchY),
        )
      }
      sad += channelSad * (scales[channel] ?? 0)
    }
    const weight = Math.max(0, 1 + sad * scaledInverseSigma)
    if (weight === 0) continue
    totalWeight += weight
    sum0 += weight * epfSample(planes[0], stride, width, height, x + offsetX, y + offsetY)
    sum1 += weight * epfSample(planes[1], stride, width, height, x + offsetX, y + offsetY)
    sum2 += weight * epfSample(planes[2], stride, width, height, x + offsetX, y + offsetY)
  }
  output[0][centerIndex] = sum0 / totalWeight
  output[1][centerIndex] = sum1 / totalWeight
  output[2][centerIndex] = sum2 / totalWeight
}

const applyDefaultEpfStage1InteriorRow = (
  planes: readonly [Float32Array, Float32Array, Float32Array],
  output: readonly [Float32Array, Float32Array, Float32Array],
  stride: number,
  width: number,
  blockWidth: number,
  inverseSigmas: Float64Array<ArrayBufferLike>,
  blockRowOffset: number,
  y: number,
  horizontalDifferences: Float32Array,
  verticalDifferences: Float32Array,
): void => {
  const plane0 = planes[0]
  const plane1 = planes[1]
  const plane2 = planes[2]
  const output0 = output[0]
  const output1 = output[1]
  const output2 = output[2]
  const row = y * stride
  const blockRow = (blockRowOffset + (y >>> 3)) * blockWidth
  const yBorder = (y & 7) === 0 || (y & 7) === 7
  for (let x = 2; x < width - 2; x += 1) {
    const inverseSigma = inverseSigmas[blockRow + (x >>> 3)] ?? 0
    const centerIndex = row + x
    if (inverseSigma < -3.9052429175127) {
      const end = Math.min(width - 2, x + 8 - (x & 7))
      for (let copyX = x; copyX < end; copyX += 1) {
        const index = row + copyX
        output0[index] = plane0[index] ?? 0
        output1[index] = plane1[index] ?? 0
        output2[index] = plane2[index] ?? 0
      }
      x = end - 1
      continue
    }
    const xBorder = (x & 7) === 0 || (x & 7) === 7
    const scaledInverseSigma = inverseSigma * 1.65 * (yBorder || xBorder ? 2 / 3 : 1)
    const left = centerIndex - 1
    const right = centerIndex + 1
    const top = centerIndex - stride
    const bottom = centerIndex + stride
    const sadLeft =
      (horizontalDifferences[left] ?? 0) +
      (horizontalDifferences[left - 1] ?? 0) +
      (horizontalDifferences[top - 1] ?? 0) +
      (horizontalDifferences[centerIndex] ?? 0) +
      (horizontalDifferences[bottom - 1] ?? 0)
    const sadTop =
      (verticalDifferences[top] ?? 0) +
      (verticalDifferences[top - 1] ?? 0) +
      (verticalDifferences[top - stride] ?? 0) +
      (verticalDifferences[top + 1] ?? 0) +
      (verticalDifferences[centerIndex] ?? 0)
    const sadRight =
      (horizontalDifferences[centerIndex] ?? 0) +
      (horizontalDifferences[left] ?? 0) +
      (horizontalDifferences[top] ?? 0) +
      (horizontalDifferences[right] ?? 0) +
      (horizontalDifferences[bottom] ?? 0)
    const sadBottom =
      (verticalDifferences[centerIndex] ?? 0) +
      (verticalDifferences[left] ?? 0) +
      (verticalDifferences[top] ?? 0) +
      (verticalDifferences[right] ?? 0) +
      (verticalDifferences[bottom] ?? 0)
    const weightLeft = Math.max(0, 1 + sadLeft * scaledInverseSigma)
    const weightTop = Math.max(0, 1 + sadTop * scaledInverseSigma)
    const weightRight = Math.max(0, 1 + sadRight * scaledInverseSigma)
    const weightBottom = Math.max(0, 1 + sadBottom * scaledInverseSigma)
    const totalWeight = 1 + weightLeft + weightTop + weightRight + weightBottom
    output0[centerIndex] =
      ((plane0[centerIndex] ?? 0) +
        weightLeft * (plane0[centerIndex - 1] ?? 0) +
        weightTop * (plane0[centerIndex - stride] ?? 0) +
        weightRight * (plane0[centerIndex + 1] ?? 0) +
        weightBottom * (plane0[centerIndex + stride] ?? 0)) /
      totalWeight
    output1[centerIndex] =
      ((plane1[centerIndex] ?? 0) +
        weightLeft * (plane1[centerIndex - 1] ?? 0) +
        weightTop * (plane1[centerIndex - stride] ?? 0) +
        weightRight * (plane1[centerIndex + 1] ?? 0) +
        weightBottom * (plane1[centerIndex + stride] ?? 0)) /
      totalWeight
    output2[centerIndex] =
      ((plane2[centerIndex] ?? 0) +
        weightLeft * (plane2[centerIndex - 1] ?? 0) +
        weightTop * (plane2[centerIndex - stride] ?? 0) +
        weightRight * (plane2[centerIndex + 1] ?? 0) +
        weightBottom * (plane2[centerIndex + stride] ?? 0)) /
      totalWeight
  }
}

const applyDefaultEpfStage1 = (
  planes: readonly [Float32Array, Float32Array, Float32Array],
  stride: number,
  width: number,
  height: number,
  blockWidth: number,
  inverseSigmas: Float64Array<ArrayBufferLike>,
  blockRowOffset: number,
  output: readonly [Float32Array, Float32Array, Float32Array],
  differences: readonly [Float32Array, Float32Array],
  imageHeight: number,
): void => {
  const horizontalDifferences = differences[0]
  const verticalDifferences = differences[1]
  const requiredLength = stride * height
  if (
    horizontalDifferences.length < requiredLength ||
    verticalDifferences.length < requiredLength
  ) {
    throw invalidJpegXlInput('EPF difference scratch is too small')
  }
  const plane0 = planes[0]
  const plane1 = planes[1]
  const plane2 = planes[2]
  for (let y = 0; y < height - 1; y += 1) {
    const row = y * stride
    for (let x = 0; x < width - 1; x += 1) {
      const index = row + x
      const right = index + 1
      const bottom = index + stride
      horizontalDifferences[index] =
        Math.abs((plane0[index] ?? 0) - (plane0[right] ?? 0)) * 40 +
        Math.abs((plane1[index] ?? 0) - (plane1[right] ?? 0)) * 5 +
        Math.abs((plane2[index] ?? 0) - (plane2[right] ?? 0)) * 3.5
      verticalDifferences[index] =
        Math.abs((plane0[index] ?? 0) - (plane0[bottom] ?? 0)) * 40 +
        Math.abs((plane1[index] ?? 0) - (plane1[bottom] ?? 0)) * 5 +
        Math.abs((plane2[index] ?? 0) - (plane2[bottom] ?? 0)) * 3.5
    }
    const last = row + width - 1
    verticalDifferences[last] =
      Math.abs((plane0[last] ?? 0) - (plane0[last + stride] ?? 0)) * 40 +
      Math.abs((plane1[last] ?? 0) - (plane1[last + stride] ?? 0)) * 5 +
      Math.abs((plane2[last] ?? 0) - (plane2[last + stride] ?? 0)) * 3.5
  }
  const lastRow = (height - 1) * stride
  for (let x = 0; x < width - 1; x += 1) {
    const index = lastRow + x
    horizontalDifferences[index] =
      Math.abs((plane0[index] ?? 0) - (plane0[index + 1] ?? 0)) * 40 +
      Math.abs((plane1[index] ?? 0) - (plane1[index + 1] ?? 0)) * 5 +
      Math.abs((plane2[index] ?? 0) - (plane2[index + 1] ?? 0)) * 3.5
  }
  for (let y = 0; y < height; y += 1) {
    if (y < 2 || y >= height - 2) {
      const imageY = blockRowOffset * 8 + y
      if (imageY >= 2 && imageY < imageHeight - 2) {
        const row = y * stride
        output[0].set(planes[0].subarray(row, row + width), row)
        output[1].set(planes[1].subarray(row, row + width), row)
        output[2].set(planes[2].subarray(row, row + width), row)
        continue
      }
    }
    if (y >= 2 && y < height - 2 && width > 4) {
      applyDefaultEpfStage1InteriorRow(
        planes,
        output,
        stride,
        width,
        blockWidth,
        inverseSigmas,
        blockRowOffset,
        y,
        horizontalDifferences,
        verticalDifferences,
      )
      applyDefaultEpfStage1EdgePixel(
        planes,
        output,
        stride,
        width,
        height,
        blockWidth,
        inverseSigmas,
        blockRowOffset,
        0,
        y,
      )
      applyDefaultEpfStage1EdgePixel(
        planes,
        output,
        stride,
        width,
        height,
        blockWidth,
        inverseSigmas,
        blockRowOffset,
        1,
        y,
      )
      applyDefaultEpfStage1EdgePixel(
        planes,
        output,
        stride,
        width,
        height,
        blockWidth,
        inverseSigmas,
        blockRowOffset,
        width - 2,
        y,
      )
      applyDefaultEpfStage1EdgePixel(
        planes,
        output,
        stride,
        width,
        height,
        blockWidth,
        inverseSigmas,
        blockRowOffset,
        width - 1,
        y,
      )
      continue
    }
    for (let x = 0; x < width; x += 1) {
      applyDefaultEpfStage1EdgePixel(
        planes,
        output,
        stride,
        width,
        height,
        blockWidth,
        inverseSigmas,
        blockRowOffset,
        x,
        y,
      )
    }
  }
}

const applyDefaultEpfStage2 = (
  planes: readonly [Float32Array, Float32Array, Float32Array],
  stride: number,
  width: number,
  height: number,
  blockWidth: number,
  inverseSigmas: Float64Array<ArrayBufferLike>,
  blockRowOffset: number,
  output: readonly [Float32Array, Float32Array, Float32Array],
  imageHeight: number,
): void => {
  const coordinates = epfCandidateCoordinates[2]
  const stageScale = 6.5 * 1.65
  const plane0 = planes[0]
  const plane1 = planes[1]
  const plane2 = planes[2]
  const output0 = output[0]
  const output1 = output[1]
  const output2 = output[2]
  for (let y = 0; y < height; y += 1) {
    if (y === 0 || y === height - 1) {
      const imageY = blockRowOffset * 8 + y
      if (imageY > 0 && imageY < imageHeight - 1) {
        const row = y * stride
        output0.set(plane0.subarray(row, row + width), row)
        output1.set(plane1.subarray(row, row + width), row)
        output2.set(plane2.subarray(row, row + width), row)
        continue
      }
    }
    const blockRow = (blockRowOffset + (y >>> 3)) * blockWidth
    const yBorder = (y & 7) === 0 || (y & 7) === 7
    for (let x = 0; x < width; x += 1) {
      const inverseSigma = inverseSigmas[blockRow + (x >>> 3)] ?? 0
      const outputIndex = y * stride + x
      const centerIndex = y * stride + x
      const center0 = plane0[centerIndex] ?? 0
      const center1 = plane1[centerIndex] ?? 0
      const center2 = plane2[centerIndex] ?? 0
      if (inverseSigma < -3.9052429175127) {
        const end = Math.min(width, x + 8 - (x & 7))
        for (let copyX = x; copyX < end; copyX += 1) {
          const sourceIndex = y * stride + copyX
          const targetIndex = y * stride + copyX
          output0[targetIndex] = plane0[sourceIndex] ?? 0
          output1[targetIndex] = plane1[sourceIndex] ?? 0
          output2[targetIndex] = plane2[sourceIndex] ?? 0
        }
        x = end - 1
        continue
      }
      const xBorder = (x & 7) === 0 || (x & 7) === 7
      const scaledInverseSigma = inverseSigma * stageScale * (yBorder || xBorder ? 2 / 3 : 1)
      const interior = x > 0 && x < width - 1 && y > 0 && y < height - 1
      if (interior) {
        const top = centerIndex - stride
        const left = centerIndex - 1
        const right = centerIndex + 1
        const bottom = centerIndex + stride
        const weightTop = Math.max(
          0,
          1 +
            (Math.abs((plane0[top] ?? 0) - center0) * 40 +
              Math.abs((plane1[top] ?? 0) - center1) * 5 +
              Math.abs((plane2[top] ?? 0) - center2) * 3.5) *
              scaledInverseSigma,
        )
        const weightLeft = Math.max(
          0,
          1 +
            (Math.abs((plane0[left] ?? 0) - center0) * 40 +
              Math.abs((plane1[left] ?? 0) - center1) * 5 +
              Math.abs((plane2[left] ?? 0) - center2) * 3.5) *
              scaledInverseSigma,
        )
        const weightRight = Math.max(
          0,
          1 +
            (Math.abs((plane0[right] ?? 0) - center0) * 40 +
              Math.abs((plane1[right] ?? 0) - center1) * 5 +
              Math.abs((plane2[right] ?? 0) - center2) * 3.5) *
              scaledInverseSigma,
        )
        const weightBottom = Math.max(
          0,
          1 +
            (Math.abs((plane0[bottom] ?? 0) - center0) * 40 +
              Math.abs((plane1[bottom] ?? 0) - center1) * 5 +
              Math.abs((plane2[bottom] ?? 0) - center2) * 3.5) *
              scaledInverseSigma,
        )
        const totalWeight = 1 + weightTop + weightLeft + weightRight + weightBottom
        output0[outputIndex] =
          (center0 +
            weightTop * (plane0[top] ?? 0) +
            weightLeft * (plane0[left] ?? 0) +
            weightRight * (plane0[right] ?? 0) +
            weightBottom * (plane0[bottom] ?? 0)) /
          totalWeight
        output1[outputIndex] =
          (center1 +
            weightTop * (plane1[top] ?? 0) +
            weightLeft * (plane1[left] ?? 0) +
            weightRight * (plane1[right] ?? 0) +
            weightBottom * (plane1[bottom] ?? 0)) /
          totalWeight
        output2[outputIndex] =
          (center2 +
            weightTop * (plane2[top] ?? 0) +
            weightLeft * (plane2[left] ?? 0) +
            weightRight * (plane2[right] ?? 0) +
            weightBottom * (plane2[bottom] ?? 0)) /
          totalWeight
        continue
      }
      let sum0 = center0
      let sum1 = center1
      let sum2 = center2
      let totalWeight = 1
      for (let coordinate = 0; coordinate < coordinates.length; coordinate += 2) {
        const offsetY = coordinates[coordinate] ?? 0
        const offsetX = coordinates[coordinate + 1] ?? 0
        const candidateIndex = centerIndex + offsetY * stride + offsetX
        const candidate0 = interior
          ? (plane0[candidateIndex] ?? 0)
          : epfSample(plane0, stride, width, height, x + offsetX, y + offsetY)
        const candidate1 = interior
          ? (plane1[candidateIndex] ?? 0)
          : epfSample(plane1, stride, width, height, x + offsetX, y + offsetY)
        const candidate2 = interior
          ? (plane2[candidateIndex] ?? 0)
          : epfSample(plane2, stride, width, height, x + offsetX, y + offsetY)
        const sad =
          Math.abs(candidate0 - center0) * 40 +
          Math.abs(candidate1 - center1) * 5 +
          Math.abs(candidate2 - center2) * 3.5
        const weight = Math.max(0, 1 + sad * scaledInverseSigma)
        if (weight === 0) continue
        totalWeight += weight
        sum0 += weight * candidate0
        sum1 += weight * candidate1
        sum2 += weight * candidate2
      }
      output0[outputIndex] = sum0 / totalWeight
      output1[outputIndex] = sum1 / totalWeight
      output2[outputIndex] = sum2 / totalWeight
    }
  }
}

const applyCustomEpfStage = (
  frame: Readonly<LoopFilterParameters>,
  planes: readonly [Float32Array, Float32Array, Float32Array],
  output: readonly [Float32Array, Float32Array, Float32Array],
  stride: number,
  width: number,
  height: number,
  blockWidth: number,
  inverseSigmas: Float64Array<ArrayBufferLike>,
  stage: 0 | 1 | 2,
  blockRowOffset: number,
): void => {
  const scale0 = frame.epfWeights?.[0] ?? 40
  const scale1 = frame.epfWeights?.[1] ?? 5
  const scale2 = frame.epfWeights?.[2] ?? 3.5
  const stageScale =
    1.65 *
    (stage === 0 ? (frame.epfSigma?.[1] ?? 0.9) : stage === 2 ? (frame.epfSigma?.[2] ?? 6.5) : 1)
  const borderScale = frame.epfSigma?.[3] ?? 2 / 3
  const patch = stage === 2 ? [[0, 0]] : epfPatchOffsets
  const coordinates = epfCandidateCoordinates[stage]
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const centerIndex = y * stride + x
      const inverseSigma = inverseSigmas[(blockRowOffset + (y >>> 3)) * blockWidth + (x >>> 3)] ?? 0
      if (inverseSigma < -3.9052429175127) {
        output[0][centerIndex] = planes[0][centerIndex] ?? 0
        output[1][centerIndex] = planes[1][centerIndex] ?? 0
        output[2][centerIndex] = planes[2][centerIndex] ?? 0
        continue
      }
      const blockBorder = (x & 7) === 0 || (x & 7) === 7 || (y & 7) === 0 || (y & 7) === 7
      const scaledInverseSigma = inverseSigma * stageScale * (blockBorder ? borderScale : 1)
      let sum0 = planes[0][centerIndex] ?? 0
      let sum1 = planes[1][centerIndex] ?? 0
      let sum2 = planes[2][centerIndex] ?? 0
      let totalWeight = 1
      for (let coordinate = 0; coordinate < coordinates.length; coordinate += 2) {
        const offsetY = coordinates[coordinate] ?? 0
        const offsetX = coordinates[coordinate + 1] ?? 0
        let sad = 0
        for (let channel = 0; channel < 3; channel += 1) {
          const plane = channel === 0 ? planes[0] : channel === 1 ? planes[1] : planes[2]
          const scale = channel === 0 ? scale0 : channel === 1 ? scale1 : scale2
          let channelSad = 0
          for (const patchOffset of patch) {
            const patchY = patchOffset[0] ?? 0
            const patchX = patchOffset[1] ?? 0
            channelSad += Math.abs(
              epfSample(plane, stride, width, height, x + patchX, y + patchY) -
                epfSample(plane, stride, width, height, x + offsetX + patchX, y + offsetY + patchY),
            )
          }
          sad += channelSad * scale
        }
        const weight = Math.max(0, 1 + sad * scaledInverseSigma)
        if (weight === 0) continue
        totalWeight += weight
        sum0 += weight * epfSample(planes[0], stride, width, height, x + offsetX, y + offsetY)
        sum1 += weight * epfSample(planes[1], stride, width, height, x + offsetX, y + offsetY)
        sum2 += weight * epfSample(planes[2], stride, width, height, x + offsetX, y + offsetY)
      }
      output[0][centerIndex] = sum0 / totalWeight
      output[1][centerIndex] = sum1 / totalWeight
      output[2][centerIndex] = sum2 / totalWeight
    }
  }
}

const applyDefaultEpfStage0EdgePixel = (
  planes: readonly [Float32Array, Float32Array, Float32Array],
  output: readonly [Float32Array, Float32Array, Float32Array],
  stride: number,
  width: number,
  height: number,
  blockWidth: number,
  inverseSigmas: Float64Array<ArrayBufferLike>,
  blockRowOffset: number,
  x: number,
  y: number,
): void => {
  const centerIndex = y * stride + x
  const inverseSigma = inverseSigmas[(blockRowOffset + (y >>> 3)) * blockWidth + (x >>> 3)] ?? 0
  if (inverseSigma < -3.9052429175127) {
    output[0][centerIndex] = planes[0][centerIndex] ?? 0
    output[1][centerIndex] = planes[1][centerIndex] ?? 0
    output[2][centerIndex] = planes[2][centerIndex] ?? 0
    return
  }
  const blockBorder = (x & 7) === 0 || (x & 7) === 7 || (y & 7) === 0 || (y & 7) === 7
  const scaledInverseSigma = inverseSigma * 0.9 * 1.65 * (blockBorder ? 2 / 3 : 1)
  let sum0 = planes[0][centerIndex] ?? 0
  let sum1 = planes[1][centerIndex] ?? 0
  let sum2 = planes[2][centerIndex] ?? 0
  let totalWeight = 1
  const coordinates = epfCandidateCoordinates[0]
  for (let coordinate = 0; coordinate < coordinates.length; coordinate += 2) {
    const offsetY = coordinates[coordinate] ?? 0
    const offsetX = coordinates[coordinate + 1] ?? 0
    let sad = 0
    for (let channel = 0; channel < 3; channel += 1) {
      const plane = channel === 0 ? planes[0] : channel === 1 ? planes[1] : planes[2]
      const scale = channel === 0 ? 40 : channel === 1 ? 5 : 3.5
      let channelSad = 0
      for (const patchOffset of epfPatchOffsets) {
        const patchY = patchOffset[0] ?? 0
        const patchX = patchOffset[1] ?? 0
        channelSad += Math.abs(
          epfSample(plane, stride, width, height, x + patchX, y + patchY) -
            epfSample(plane, stride, width, height, x + offsetX + patchX, y + offsetY + patchY),
        )
      }
      sad += channelSad * scale
    }
    const weight = Math.max(0, 1 + sad * scaledInverseSigma)
    if (weight === 0) continue
    totalWeight += weight
    sum0 += weight * epfSample(planes[0], stride, width, height, x + offsetX, y + offsetY)
    sum1 += weight * epfSample(planes[1], stride, width, height, x + offsetX, y + offsetY)
    sum2 += weight * epfSample(planes[2], stride, width, height, x + offsetX, y + offsetY)
  }
  output[0][centerIndex] = sum0 / totalWeight
  output[1][centerIndex] = sum1 / totalWeight
  output[2][centerIndex] = sum2 / totalWeight
}

const applyDefaultEpfStage0 = (
  planes: readonly [Float32Array, Float32Array, Float32Array],
  stride: number,
  width: number,
  height: number,
  blockWidth: number,
  inverseSigmas: Float64Array<ArrayBufferLike>,
  blockRowOffset: number,
  output: readonly [Float32Array, Float32Array, Float32Array],
  scratch: readonly [Float32Array, Float32Array],
  imageHeight: number,
): void => {
  const requiredLength = stride * height
  const differences = scratch[0]
  const totalWeights = scratch[1]
  if (differences.length < requiredLength || totalWeights.length < requiredLength) {
    throw invalidJpegXlInput('EPF difference scratch is too small')
  }
  const plane0 = planes[0]
  const plane1 = planes[1]
  const plane2 = planes[2]
  const output0 = output[0]
  const output1 = output[1]
  const output2 = output[2]
  output0.set(plane0.subarray(0, requiredLength))
  output1.set(plane1.subarray(0, requiredLength))
  output2.set(plane2.subarray(0, requiredLength))
  totalWeights.fill(1, 0, requiredLength)
  const coordinates = epfCandidateCoordinates[0]
  for (let coordinate = 0; coordinate < coordinates.length; coordinate += 2) {
    const offsetY = coordinates[coordinate] ?? 0
    const offsetX = coordinates[coordinate + 1] ?? 0
    const startY = Math.max(0, -offsetY)
    const endY = Math.min(height, height - offsetY)
    const startX = Math.max(0, -offsetX)
    const endX = Math.min(width, width - offsetX)
    for (let y = startY; y < endY; y += 1) {
      let index = y * stride + startX
      let candidateIndex = (y + offsetY) * stride + startX + offsetX
      for (let x = startX; x < endX; x += 1) {
        differences[index] =
          Math.abs((plane0[index] ?? 0) - (plane0[candidateIndex] ?? 0)) * 40 +
          Math.abs((plane1[index] ?? 0) - (plane1[candidateIndex] ?? 0)) * 5 +
          Math.abs((plane2[index] ?? 0) - (plane2[candidateIndex] ?? 0)) * 3.5
        index += 1
        candidateIndex += 1
      }
    }
    for (let y = 3; y < height - 3; y += 1) {
      const row = y * stride
      const blockRow = (blockRowOffset + (y >>> 3)) * blockWidth
      const yBorder = (y & 7) === 0 || (y & 7) === 7
      for (let x = 3; x < width - 3; x += 1) {
        const inverseSigma = inverseSigmas[blockRow + (x >>> 3)] ?? 0
        if (inverseSigma < -3.9052429175127) continue
        const centerIndex = row + x
        const sad =
          (differences[centerIndex] ?? 0) +
          (differences[centerIndex - 1] ?? 0) +
          (differences[centerIndex + 1] ?? 0) +
          (differences[centerIndex - stride] ?? 0) +
          (differences[centerIndex + stride] ?? 0)
        const xBorder = (x & 7) === 0 || (x & 7) === 7
        const scaledInverseSigma = inverseSigma * 0.9 * 1.65 * (yBorder || xBorder ? 2 / 3 : 1)
        const weight = Math.max(0, 1 + sad * scaledInverseSigma)
        if (weight === 0) continue
        const candidateIndex = centerIndex + offsetY * stride + offsetX
        totalWeights[centerIndex] = (totalWeights[centerIndex] ?? 0) + weight
        output0[centerIndex] = (output0[centerIndex] ?? 0) + weight * (plane0[candidateIndex] ?? 0)
        output1[centerIndex] = (output1[centerIndex] ?? 0) + weight * (plane1[candidateIndex] ?? 0)
        output2[centerIndex] = (output2[centerIndex] ?? 0) + weight * (plane2[candidateIndex] ?? 0)
      }
    }
  }
  for (let y = 3; y < height - 3; y += 1) {
    const row = y * stride
    for (let x = 3; x < width - 3; x += 1) {
      const index = row + x
      const weight = totalWeights[index] ?? 0
      output0[index] = (output0[index] ?? 0) / weight
      output1[index] = (output1[index] ?? 0) / weight
      output2[index] = (output2[index] ?? 0) / weight
    }
  }
  for (let y = 0; y < height; y += 1) {
    if (y < 3 || y >= height - 3 || width <= 6) {
      const imageY = blockRowOffset * 8 + y
      if (width > 6 && imageY >= 3 && imageY < imageHeight - 3) continue
      for (let x = 0; x < width; x += 1) {
        applyDefaultEpfStage0EdgePixel(
          planes,
          output,
          stride,
          width,
          height,
          blockWidth,
          inverseSigmas,
          blockRowOffset,
          x,
          y,
        )
      }
      continue
    }
    for (let x = 0; x < 3; x += 1) {
      applyDefaultEpfStage0EdgePixel(
        planes,
        output,
        stride,
        width,
        height,
        blockWidth,
        inverseSigmas,
        blockRowOffset,
        x,
        y,
      )
    }
    for (let x = width - 3; x < width; x += 1) {
      applyDefaultEpfStage0EdgePixel(
        planes,
        output,
        stride,
        width,
        height,
        blockWidth,
        inverseSigmas,
        blockRowOffset,
        x,
        y,
      )
    }
  }
}

const applyDefaultEpfStage = (
  frame: Readonly<LoopFilterParameters>,
  planes: readonly [Float32Array, Float32Array, Float32Array],
  stride: number,
  width: number,
  height: number,
  blockWidth: number,
  inverseSigmas: Float64Array<ArrayBufferLike>,
  stage: 0 | 1 | 2,
  blockRowOffset = 0,
  output: readonly [Float32Array, Float32Array, Float32Array] = [
    new Float32Array(stride * height),
    new Float32Array(stride * height),
    new Float32Array(stride * height),
  ],
  stage1Differences?: readonly [Float32Array, Float32Array],
  imageHeight = height,
): void => {
  const requiredOutputLength = stride * height
  if (output.some((plane) => plane.length < requiredOutputLength)) {
    throw invalidJpegXlInput('EPF output scratch is too small')
  }
  if (frame.epfWeights || frame.epfSigma) {
    applyCustomEpfStage(
      frame,
      planes,
      output,
      stride,
      width,
      height,
      blockWidth,
      inverseSigmas,
      stage,
      blockRowOffset,
    )
    planes[0].set(output[0].subarray(0, requiredOutputLength))
    planes[1].set(output[1].subarray(0, requiredOutputLength))
    planes[2].set(output[2].subarray(0, requiredOutputLength))
    return
  }
  if (stage === 0) {
    applyDefaultEpfStage0(
      planes,
      stride,
      width,
      height,
      blockWidth,
      inverseSigmas,
      blockRowOffset,
      output,
      stage1Differences ?? [new Float32Array(stride * height), new Float32Array(stride * height)],
      imageHeight,
    )
    planes[0].set(output[0].subarray(0, requiredOutputLength))
    planes[1].set(output[1].subarray(0, requiredOutputLength))
    planes[2].set(output[2].subarray(0, requiredOutputLength))
    return
  }
  if (stage === 1) {
    applyDefaultEpfStage1(
      planes,
      stride,
      width,
      height,
      blockWidth,
      inverseSigmas,
      blockRowOffset,
      output,
      stage1Differences ?? [new Float32Array(stride * height), new Float32Array(stride * height)],
      imageHeight,
    )
  } else if (stage === 2) {
    applyDefaultEpfStage2(
      planes,
      stride,
      width,
      height,
      blockWidth,
      inverseSigmas,
      blockRowOffset,
      output,
      imageHeight,
    )
  }
  for (let channel = 0; channel < 3; channel += 1) {
    const plane = planes[channel]
    const filtered = output[channel]
    if (!plane || !filtered) throw invalidJpegXlInput('EPF output plane is missing')
    plane.set(filtered.subarray(0, stride * height))
  }
}

const makeEpfInverseSigmas = (
  frame: Readonly<LoopFilterParameters>,
  quantization: Int32Array<ArrayBufferLike>,
  sharpness: Int32Array<ArrayBufferLike>,
  globalScale: number,
): Float64Array => {
  const quantScale = globalScale / 65_536
  const inverseSigmas = new Float64Array(quantization.length)
  for (let blockIndex = 0; blockIndex < quantization.length; blockIndex += 1) {
    const quant = quantization[blockIndex]
    const sharp = sharpness[blockIndex]
    if (quant === undefined || sharp === undefined || quant < 1 || sharp < 0 || sharp > 7) {
      throw invalidJpegXlInput('EPF block metadata is invalid')
    }
    const sigma = Math.min(
      -1e-4,
      ((frame.epfSigma?.[0] ?? 0.46) / (quantScale * quant * -1.17157287525381)) *
        (frame.epfSharpness?.[sharp] ?? sharp / 7),
    )
    inverseSigmas[blockIndex] = 1 / sigma
  }
  return inverseSigmas
}

const uint64Mask = (1n << 64n) - 1n

const splitMix64 = (value: bigint): bigint => {
  let mixed = value & uint64Mask
  mixed = ((mixed ^ (mixed >> 30n)) * 0xbf58476d1ce4e5b9n) & uint64Mask
  mixed = ((mixed ^ (mixed >> 27n)) * 0x94d049bb133111ebn) & uint64Mask
  return (mixed ^ (mixed >> 31n)) & uint64Mask
}

class JpegXlNoiseRandom {
  readonly #state0 = new Array<bigint>(8)
  readonly #state1 = new Array<bigint>(8)

  constructor(seed1: number, seed2: number, seed3: number, seed4: number) {
    const firstSeed = (BigInt(seed1 >>> 0) << 32n) + BigInt(seed2 >>> 0)
    const secondSeed = (BigInt(seed3 >>> 0) << 32n) + BigInt(seed4 >>> 0)
    this.#state0[0] = splitMix64(firstSeed + 0x9e3779b97f4a7c15n)
    this.#state1[0] = splitMix64(secondSeed + 0x9e3779b97f4a7c15n)
    for (let index = 1; index < 8; index += 1) {
      this.#state0[index] = splitMix64(this.#state0[index - 1] ?? 0n)
      this.#state1[index] = splitMix64(this.#state1[index - 1] ?? 0n)
    }
  }

  fillFloats(output: Float32Array): void {
    for (let index = 0; index < 8; index += 1) {
      let state1 = this.#state0[index] ?? 0n
      const state0 = this.#state1[index] ?? 0n
      const bits = (state1 + state0) & uint64Mask
      this.#state0[index] = state0
      state1 = (state1 ^ ((state1 << 23n) & uint64Mask)) & uint64Mask
      state1 = (state1 ^ state0 ^ (state1 >> 18n) ^ (state0 >> 5n)) & uint64Mask
      this.#state1[index] = state1
      const low = Number(bits & 0xffff_ffffn) >>> 0
      const high = Number(bits >> 32n) >>> 0
      output[index * 2] = 1 + (low >>> 9) / 8_388_608
      output[index * 2 + 1] = 1 + (high >>> 9) / 8_388_608
    }
  }
}

const fillNoiseRectangle = (
  random: JpegXlNoiseRandom,
  output: Float32Array,
  stride: number,
  left: number,
  top: number,
  width: number,
  height: number,
  batch: Float32Array,
): void => {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x += batch.length) {
      random.fillFloats(batch)
      const count = Math.min(batch.length, width - x)
      output.set(batch.subarray(0, count), (top + y) * stride + left + x)
    }
  }
}

const convolveNoisePlane = (plane: Float32Array, width: number, height: number): void => {
  const output = new Float32Array(width * height)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let others = 0
      for (let offsetY = -2; offsetY <= 2; offsetY += 1) {
        const sourceY = mirroredIndex(y + offsetY, height)
        for (let offsetX = -2; offsetX <= 2; offsetX += 1) {
          if (offsetX === 0 && offsetY === 0) continue
          const sourceX = mirroredIndex(x + offsetX, width)
          others = Math.fround(others + (plane[sourceY * width + sourceX] ?? 0))
        }
      }
      output[y * width + x] = Math.fround(
        Math.fround(others * 0.16) + Math.fround((plane[y * width + x] ?? 0) * -3.84),
      )
    }
  }
  plane.set(output)
}

const noiseStrength = (lut: readonly number[], value: number): number => {
  const scaled = Math.max(0, Math.fround(value * 6))
  const lowIndex = scaled >= 7 ? 6 : Math.floor(scaled)
  const fraction = scaled >= 7 ? 1 : Math.fround(scaled - lowIndex)
  const low = lut[lowIndex] ?? 0
  const high = lut[lowIndex + 1] ?? low
  return Math.max(0, Math.min(1, Math.fround(Math.fround(high - low) * fraction + low)))
}

const applyNoise = (
  frame: Readonly<JpegXlFrameStructure>,
  planes: readonly [Float32Array, Float32Array, Float32Array],
  stride: number,
  width: number,
  height: number,
  lut: readonly number[],
  correlation: Readonly<JpegXlJpegColorCorrelation>,
): void => {
  if (lut.length !== 8 || !lut.some((value) => value !== 0)) return
  const noise = [
    new Float32Array(width * height),
    new Float32Array(width * height),
    new Float32Array(width * height),
  ] as const
  const batch = new Float32Array(16)
  // Each 256-pixel noise tile has its own coordinate-derived random stream.
  for (let top = 0; top < height; top += 256) {
    for (let left = 0; left < width; left += 256) {
      const random = new JpegXlNoiseRandom(
        frame.visibleFrameIndex ?? 1,
        frame.nonvisibleFrameIndex ?? 0,
        left,
        top,
      )
      for (const plane of noise)
        fillNoiseRectangle(
          random,
          plane,
          width,
          left,
          top,
          Math.min(256, width - left),
          Math.min(256, height - top),
          batch,
        )
    }
  }
  for (const plane of noise) convolveNoisePlane(plane, width, height)
  const yToX = correlation.baseCorrelationX
  const yToB = correlation.baseCorrelationB
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const planeIndex = y * stride + x
      const noiseIndex = y * width + x
      const opsinX = planes[0][planeIndex] ?? 0
      const opsinY = planes[1][planeIndex] ?? 0
      const greenStrength = noiseStrength(lut, Math.fround((opsinY - opsinX) * 0.5))
      const redStrength = noiseStrength(lut, Math.fround((opsinY + opsinX) * 0.5))
      const randomRed = Math.fround((noise[0][noiseIndex] ?? 0) * 0.22)
      const randomGreen = Math.fround((noise[1][noiseIndex] ?? 0) * 0.22)
      const randomCorrelated = Math.fround((noise[2][noiseIndex] ?? 0) * 0.22)
      const redNoise = Math.fround(
        redStrength * Math.fround(randomRed * 0.0078125 + randomCorrelated * 0.9921875),
      )
      const greenNoise = Math.fround(
        greenStrength * Math.fround(randomGreen * 0.0078125 + randomCorrelated * 0.9921875),
      )
      const combined = Math.fround(redNoise + greenNoise)
      planes[0][planeIndex] = Math.fround(
        opsinX + Math.fround(yToX * combined + redNoise - greenNoise),
      )
      planes[1][planeIndex] = Math.fround(opsinY + combined)
      planes[2][planeIndex] = Math.fround(
        (planes[2][planeIndex] ?? 0) + Math.fround(yToB * combined),
      )
    }
  }
}

const srgbByteThresholds = Float64Array.from({ length: 255 }, (_, byte) => {
  const encoded = (byte + 0.5) / 255
  return encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4
})

const linearByteLut = Uint8Array.from({ length: 65_537 }, (_, index) => {
  const value = index / 65_536
  let low = 0
  let high = 255
  while (low + 1 < high) {
    const middle = (low + high) >>> 1
    if (value < (srgbByteThresholds[middle] ?? 1)) high = middle
    else low = middle
  }
  return high
})

const defaultUpsampling2Weights = Float64Array.from([
  -0.017162, -0.03452303, -0.04022174, -0.02921014, -0.00624645, 0.14111091, 0.28896755, 0.00278718,
  -0.01610267, 0.5666155, 0.03777607, -0.01986694, -0.03144731, -0.01185068, -0.00213539,
])

const defaultUpsampling4Weights = Float64Array.from([
  -0.02419067, -0.03491987, -0.03693351, -0.03094285, -0.00529785, -0.01663432, -0.03556863,
  -0.03888905, -0.0351685, -0.00989469, 0.23651958, 0.33392945, -0.01073543, -0.01313181,
  -0.03556694, 0.13048175, 0.40103025, 0.0395115, -0.02077584, 0.46914198, -0.0020927, -0.01484589,
  -0.04064806, 0.1894253, 0.56279892, 0.066744, -0.02335494, -0.03551682, -0.0075483, -0.02267919,
  -0.02363578, 0.00315804, -0.03399098, -0.01359519, -0.00091653, -0.00335467, -0.01163294,
  -0.01610294, -0.00974088, -0.00191622, -0.01095446, -0.03198464, -0.04455121, -0.0279979,
  -0.00645912, 0.06390599, 0.22963888, 0.00630981, -0.01897349, 0.67537268, 0.08483369, -0.02534994,
  -0.02205197, -0.01667999, -0.00384443,
])

const defaultUpsampling8Weights = Float64Array.from([
  -0.02928613, -0.03706353, -0.03783812, -0.03324558, -0.00447632, -0.02519406, -0.03752601,
  -0.03901508, -0.03663285, -0.00646649, -0.02066407, -0.03838633, -0.04002101, -0.03900035,
  -0.00901973, -0.01626393, -0.03954148, -0.0404662, -0.03979621, -0.01224485, 0.29895328,
  0.35757708, -0.02447552, -0.01081748, -0.04314594, 0.23903219, 0.41119301, -0.00573046,
  -0.01450239, -0.04246845, 0.17567618, 0.45220643, 0.02287757, -0.01936783, -0.03583255,
  0.11572472, 0.47416733, 0.0628444, -0.02685066, 0.4272005, -0.02248939, -0.01155273, -0.04562755,
  0.28689496, 0.49093869, -0.00007891, -0.01545926, -0.04562659, 0.2123892, 0.53980934, 0.03369474,
  -0.02070211, -0.03866988, 0.1422955, 0.56593398, 0.08045181, -0.02888298, -0.03680918,
  -0.00542229, -0.02920477, -0.02788574, -0.0211818, -0.03942402, -0.00775547, -0.02433614,
  -0.03193943, -0.02030828, -0.04044014, -0.01074016, -0.01930822, -0.03620399, -0.01974125,
  -0.03919545, -0.01456093, -0.00045072, -0.0036011, -0.01020207, -0.01231907, -0.00638988,
  -0.00071592, -0.00279122, -0.00957115, -0.01288327, -0.00730937, -0.00107783, -0.00210156,
  -0.00890705, -0.01317668, -0.00813895, -0.00153491, -0.02128481, -0.04173044, -0.04831487,
  -0.0329319, -0.0052526, -0.01720322, -0.04052736, -0.05045706, -0.03607317, -0.0073803,
  -0.01341764, -0.03965629, -0.05151616, -0.03814886, -0.01005819, 0.18968273, 0.33063684,
  -0.01300105, -0.0137295, -0.04017465, 0.13727832, 0.36402234, 0.0102789, -0.01832107, -0.03365072,
  0.08734506, 0.38194295, 0.04338228, -0.02525993, 0.56408126, 0.00458352, -0.01648227, -0.04887868,
  0.24585519, 0.62026135, 0.04314807, -0.02213737, -0.04158014, 0.16637289, 0.65027023, 0.09621636,
  -0.03101388, -0.04082742, -0.00904519, -0.02790922, -0.02117818, 0.00798662, -0.03995711,
  -0.01243427, -0.02231705, -0.02946266, 0.00992055, -0.03600283, -0.0168492, -0.00111684,
  -0.00411204, -0.0129713, -0.01723725, -0.01022545, -0.00165306, -0.0031311, -0.01218016,
  -0.01763266, -0.0112562, -0.00231663, -0.01374149, -0.0379762, -0.05142937, -0.03117307,
  -0.00581914, -0.01064003, -0.03608089, -0.05272168, -0.0337567, -0.00795586, 0.09628104,
  0.27129991, -0.00353779, -0.01734151, -0.03153981, 0.0568623, 0.28500998, 0.02230594, -0.02374955,
  0.68214326, 0.05018048, -0.02320852, -0.04383616, 0.18459474, 0.71517975, 0.10805613, -0.03263677,
  -0.03637639, -0.01394373, -0.02511203, -0.01728636, 0.05407331, -0.02867568, -0.01893131,
  -0.00240854, -0.00446511, -0.01636187, -0.02377053, -0.01522848, -0.00333334, -0.00819975,
  -0.02964169, -0.04499287, -0.0274535, -0.00612408, 0.02727416, 0.194466, 0.00159832, -0.02232473,
  0.74982506, 0.1145262, -0.03348048, -0.01605681, -0.02070339, -0.00458223,
])

const makeUpsamplingKernel = (factor: 2 | 4 | 8, weights: Float64Array): Float64Array => {
  const kernel = new Float64Array(factor * factor * 25)
  const half = factor / 2
  for (let kernelY = 0; kernelY < half; kernelY += 1) {
    for (let kernelX = 0; kernelX < half; kernelX += 1) {
      for (let sourceY = 0; sourceY < 5; sourceY += 1) {
        for (let sourceX = 0; sourceX < 5; sourceX += 1) {
          const first = 5 * kernelY + sourceY
          const second = 5 * kernelX + sourceX
          const low = Math.min(first, second)
          const high = Math.max(first, second)
          const weight = weights[5 * half * low - (low * (low - 1)) / 2 + high - low] ?? 0
          const topLeft = (kernelY * factor + kernelX) * 25
          const topRight = (kernelY * factor + factor - 1 - kernelX) * 25
          const bottomLeft = ((factor - 1 - kernelY) * factor + kernelX) * 25
          const bottomRight = ((factor - 1 - kernelY) * factor + factor - 1 - kernelX) * 25
          kernel[topLeft + sourceY * 5 + sourceX] = weight
          kernel[topRight + sourceY * 5 + 4 - sourceX] = weight
          kernel[bottomLeft + (4 - sourceY) * 5 + sourceX] = weight
          kernel[bottomRight + (4 - sourceY) * 5 + 4 - sourceX] = weight
        }
      }
    }
  }
  return kernel
}

const upsamplingKernels = Object.freeze({
  2: makeUpsamplingKernel(2, defaultUpsampling2Weights),
  4: makeUpsamplingKernel(4, defaultUpsampling4Weights),
  8: makeUpsamplingKernel(8, defaultUpsampling8Weights),
})
const frameUpsamplingKernels = (
  frame: Readonly<JpegXlFrameStructure>,
): typeof upsamplingKernels => {
  const weights = frame.upsamplingWeights
  if (!weights) return upsamplingKernels
  return {
    2: weights[2] ? makeUpsamplingKernel(2, Float64Array.from(weights[2])) : upsamplingKernels[2],
    4: weights[4] ? makeUpsamplingKernel(4, Float64Array.from(weights[4])) : upsamplingKernels[4],
    8: weights[8] ? makeUpsamplingKernel(8, Float64Array.from(weights[8])) : upsamplingKernels[8],
  }
}

const upsampleSample = (
  plane: Float32Array,
  stride: number,
  width: number,
  height: number,
  x: number,
  y: number,
  factor: 1 | 2 | 4 | 8,
  kernels: typeof upsamplingKernels,
): number => {
  if (factor === 1) return plane[y * stride + x] ?? 0
  const sourceX = Math.floor(x / factor)
  const sourceY = Math.floor(y / factor)
  const kernelOffset = ((y % factor) * factor + (x % factor)) * 25
  const kernel = kernels[factor]
  let sum = 0
  let minimum = Infinity
  let maximum = -Infinity
  let weightIndex = kernelOffset
  for (let offsetY = -2; offsetY <= 2; offsetY += 1) {
    const row = mirroredIndex(sourceY + offsetY, height) * stride
    for (let offsetX = -2; offsetX <= 2; offsetX += 1) {
      const sample = plane[row + mirroredIndex(sourceX + offsetX, width)] ?? 0
      minimum = Math.min(minimum, sample)
      maximum = Math.max(maximum, sample)
      sum += sample * (kernel[weightIndex] ?? 0)
      weightIndex += 1
    }
  }
  return Math.max(minimum, Math.min(maximum, sum))
}

const byteFromLinear = (value: number): number => {
  if (!(value > 0)) return 0
  if (value >= 1) return 255
  // The clamped, positive sample rounds to a 0..65536 table index.
  return linearByteLut[(value * 65_536 + 0.5) | 0] ?? 0
}

// Keep the per-frame inverse opsin constants and plane references out of the pixel loop.
const writeSrgbRow = (
  planes: readonly [Float32Array, Float32Array, Float32Array],
  start: number,
  output: Uint8Array,
  target: number,
  width: number,
  channels: 1 | 3 | 4,
  opsin: ResolvedOpsin,
): void => {
  const [planeX, planeY, planeB] = planes
  const [rootR = 0, rootG = 0, rootB = 0] = opsin.roots
  const [biasR = 0, biasG = 0, biasB = 0] = opsin.biases
  const [rr = 0, rg = 0, rb = 0, gr = 0, gg = 0, gb = 0, br = 0, bg = 0, bb = 0] = opsin.matrix
  for (let i = start; i < start + width; i++, target += channels) {
    const x = planeX[i] ?? 0
    const luma = planeY[i] ?? 0
    const gammaRed = luma + x + rootR
    const gammaGreen = luma - x + rootG
    const gammaBlue = (planeB[i] ?? 0) + rootB
    const r = gammaRed * gammaRed * gammaRed + biasR
    const g = gammaGreen * gammaGreen * gammaGreen + biasG
    const b = gammaBlue * gammaBlue * gammaBlue + biasB
    output[target] = byteFromLinear(rr * r + rg * g + rb * b)
    if (channels !== 1) {
      output[target + 1] = byteFromLinear(gr * r + gg * g + gb * b)
      output[target + 2] = byteFromLinear(br * r + bg * g + bb * b)
    }
  }
}

// Match the full-plane renderer's power and rounding at native sample depth.
const writeWideSrgbRow = (
  planes: readonly [Float32Array, Float32Array, Float32Array],
  start: number,
  view: DataView,
  target: number,
  width: number,
  channels: 1 | 3 | 4,
  opsin: ResolvedOpsin,
  maximum: number,
): void => {
  const [planeX, planeY, planeB] = planes
  const [rootR = 0, rootG = 0, rootB = 0] = opsin.roots
  const [biasR = 0, biasG = 0, biasB = 0] = opsin.biases
  const [rr = 0, rg = 0, rb = 0, gr = 0, gg = 0, gb = 0, br = 0, bg = 0, bb = 0] = opsin.matrix
  for (let i = start; i < start + width; i++, target += channels * 2) {
    const x = planeX[i] ?? 0
    const luma = planeY[i] ?? 0
    const r = (luma + x + rootR) ** 3 + biasR
    const g = (luma - x + rootG) ** 3 + biasG
    const b = ((planeB[i] ?? 0) + rootB) ** 3 + biasB
    view.setUint16(target, wideSrgbSample(rr * r + rg * g + rb * b, maximum), false)
    if (channels !== 1) {
      view.setUint16(target + 2, wideSrgbSample(gr * r + gg * g + gb * b, maximum), false)
      view.setUint16(target + 4, wideSrgbSample(br * r + bg * g + bb * b, maximum), false)
    }
  }
}

const wideSrgbSample = (linear: number, maximum: number) =>
  Math.round(Math.max(0, Math.min(1, linearToSrgb(linear))) * maximum)

const writeRgb = (
  output: Uint8Array,
  offset: number,
  opsinX: number,
  opsinY: number,
  opsinB: number,
  opsin: ResolvedOpsin = defaultOpsin,
): void => {
  const gammaRed = opsinY + opsinX + (opsin.roots[0] ?? 0)
  const gammaGreen = opsinY - opsinX + (opsin.roots[1] ?? 0)
  const gammaBlue = opsinB + (opsin.roots[2] ?? 0)
  const mixedRed = gammaRed * gammaRed * gammaRed + (opsin.biases[0] ?? 0)
  const mixedGreen = gammaGreen * gammaGreen * gammaGreen + (opsin.biases[1] ?? 0)
  const mixedBlue = gammaBlue * gammaBlue * gammaBlue + (opsin.biases[2] ?? 0)
  output[offset] = byteFromLinear(
    (opsin.matrix[0] ?? 0) * mixedRed +
      (opsin.matrix[1] ?? 0) * mixedGreen +
      (opsin.matrix[2] ?? 0) * mixedBlue,
  )
  output[offset + 1] = byteFromLinear(
    (opsin.matrix[3] ?? 0) * mixedRed +
      (opsin.matrix[4] ?? 0) * mixedGreen +
      (opsin.matrix[5] ?? 0) * mixedBlue,
  )
  output[offset + 2] = byteFromLinear(
    (opsin.matrix[6] ?? 0) * mixedRed +
      (opsin.matrix[7] ?? 0) * mixedGreen +
      (opsin.matrix[8] ?? 0) * mixedBlue,
  )
}

const mergeProgressiveAcGroup = (
  target: Readonly<JpegXlJpegAcGroup>,
  additional: Readonly<JpegXlJpegAcGroup>,
): void => {
  if (target.vardctCoefficientOffsets.length !== additional.vardctCoefficientOffsets.length) {
    throw invalidJpegXlInput('progressive AC block count is inconsistent')
  }
  for (let index = 0; index < target.vardctCoefficientOffsets.length; index += 1) {
    if (target.vardctCoefficientOffsets[index] !== additional.vardctCoefficientOffsets[index]) {
      throw invalidJpegXlInput('progressive AC coefficient layout is inconsistent')
    }
  }
  for (let channel = 0; channel < 3; channel += 1) {
    const targetCoefficients = target.vardctCoefficientArenas[channel]
    const additionalCoefficients = additional.vardctCoefficientArenas[channel]
    if (
      !targetCoefficients ||
      !additionalCoefficients ||
      targetCoefficients.length !== additionalCoefficients.length
    ) {
      throw invalidJpegXlInput('progressive AC coefficient plane is inconsistent')
    }
    for (let position = 0; position < targetCoefficients.length; position += 1) {
      const coefficient =
        (targetCoefficients[position] ?? 0) + (additionalCoefficients[position] ?? 0)
      if (coefficient < -2_147_483_648 || coefficient > 2_147_483_647) {
        throw invalidJpegXlInput('progressive AC coefficient exceeds the signed 32-bit range')
      }
      targetCoefficients[position] = coefficient
    }
  }
}

const copyPlaneRegion = (
  source: ArrayLike<number>,
  sourceWidth: number,
  destination: Float64Array | Int32Array | Uint8Array,
  destinationWidth: number,
  destinationX: number,
  destinationY: number,
  width: number,
  height: number,
): void => {
  for (let y = 0; y < height; y += 1) {
    const sourceOffset = y * sourceWidth
    const destinationOffset = (destinationY + y) * destinationWidth + destinationX
    for (let x = 0; x < width; x += 1) {
      const value = source[sourceOffset + x]
      if (value === undefined) throw invalidJpegXlInput('VarDCT LF group plane is truncated')
      destination[destinationOffset + x] = value
    }
  }
}

const decodeJpegXlVarDctDcGroups = (
  sections: readonly Uint8Array[],
  frame: Readonly<JpegXlFrameStructure>,
  lfGlobal: ReturnType<typeof decodeJpegXlJpegLfGlobal>,
  blockWidth: number,
  blockHeight: number,
  separatedSections: boolean,
  memory: JpegXlVarDctMemoryLedger,
  globalSectionEnd: number,
  externalDcPlanes?: readonly [Float64Array, Float64Array, Float64Array],
  extraChannels?: JpegXlGroupedModularPlanes,
): Readonly<{ group: JpegXlJpegDcGroup; lease: JpegXlVarDctMemoryLease }> => {
  if (!separatedSections) {
    const decoded = decodeJpegXlJpegDcGroup(
      sections[0] ?? new Uint8Array(),
      {
        blockWidth,
        blockHeight,
        chromaSubsampling: frame.chromaSubsampling,
        groupId: 0,
        dcGroupCount: 1,
      },
      lfGlobal.globalModularCode,
      globalSectionEnd,
      false,
      externalDcPlanes,
      extraChannels
        ? (position) =>
            extraChannels.decodeGroup(
              sections[0] ?? new Uint8Array(),
              position,
              1 + frame.dcGroupCount,
              0,
              0,
              frame.groupDimension * 8,
              3,
              1024,
              false,
            )
        : undefined,
    )
    return Object.freeze({
      group: decoded,
      lease: memory.retain(
        'jpegxl-vardct-dc-planes-and-metadata',
        retainedTypedArrayBytes(decoded) -
          (externalDcPlanes?.reduce((total, plane) => total + plane.byteLength, 0) ?? 0),
      ),
    })
  }

  const dcGroupBlockDimension = frame.groupDimension
  const dcGroupsAcross = Math.ceil(blockWidth / dcGroupBlockDimension)
  const expectedDcGroups = dcGroupsAcross * Math.ceil(blockHeight / dcGroupBlockDimension)
  if (expectedDcGroups !== frame.dcGroupCount) {
    throw invalidJpegXlInput('VarDCT LF group geometry is inconsistent')
  }
  const blockCount = blockWidth * blockHeight
  const correlationWidth = Math.ceil(blockWidth / 8)
  const correlationHeight = Math.ceil(blockHeight / 8)
  const assembled: JpegXlJpegDcGroup = {
    blockWidth,
    blockHeight,
    dcCoefficients: Object.freeze([
      new Float64Array(blockCount),
      new Float64Array(blockCount),
      new Float64Array(blockCount),
    ]),
    extraPrecision: 0,
    strategies: new Uint8Array(blockCount),
    strategyFirstBlocks: new Uint8Array(blockCount),
    quantization: new Int32Array(blockCount),
    sharpness: new Int32Array(blockCount),
    colorCorrelationX: new Int32Array(correlationWidth * correlationHeight),
    colorCorrelationB: new Int32Array(correlationWidth * correlationHeight),
    endingBitPosition: 0,
  }
  const assembledLease = memory.retain(
    'jpegxl-vardct-dc-planes-and-metadata',
    retainedTypedArrayBytes(assembled),
  )
  for (let groupId = 0; groupId < frame.dcGroupCount; groupId += 1) {
    const groupX = (groupId % dcGroupsAcross) * dcGroupBlockDimension
    const groupY = Math.floor(groupId / dcGroupsAcross) * dcGroupBlockDimension
    const groupWidth = Math.min(dcGroupBlockDimension, blockWidth - groupX)
    const groupHeight = Math.min(dcGroupBlockDimension, blockHeight - groupY)
    const groupSection = sections[1 + groupId]
    if (!groupSection) throw invalidJpegXlInput('VarDCT LF group section is missing')
    let externalGroupPlanes: readonly [Float64Array, Float64Array, Float64Array] | undefined
    if (externalDcPlanes) {
      const slices = externalDcPlanes.map((plane) => {
        const output = new Float64Array(groupWidth * groupHeight)
        for (let y = 0; y < groupHeight; y += 1) {
          output.set(
            plane.subarray(
              (groupY + y) * blockWidth + groupX,
              (groupY + y) * blockWidth + groupX + groupWidth,
            ),
            y * groupWidth,
          )
        }
        return output
      })
      const first = slices[0]
      const second = slices[1]
      const third = slices[2]
      if (!first || !second || !third) {
        throw invalidJpegXlInput('external DC frame plane is missing')
      }
      externalGroupPlanes = Object.freeze([first, second, third])
    }
    const decoded = decodeJpegXlJpegDcGroup(
      groupSection,
      {
        blockWidth: groupWidth,
        blockHeight: groupHeight,
        chromaSubsampling: frame.chromaSubsampling,
        groupId,
        dcGroupCount: frame.dcGroupCount,
      },
      lfGlobal.globalModularCode,
      0,
      true,
      externalGroupPlanes,
      extraChannels
        ? (position) =>
            extraChannels.decodeGroup(
              groupSection,
              position,
              1 + frame.dcGroupCount + groupId,
              groupX * 8,
              groupY * 8,
              frame.groupDimension * 8,
              3,
              1024,
              false,
            )
        : undefined,
    )
    const decodedLease = memory.retain(
      `jpegxl-vardct-lf-group-${groupId}`,
      retainedTypedArrayBytes(decoded),
    )
    for (let channel = 0; channel < 3; channel += 1) {
      const source = decoded.dcCoefficients[channel]
      const destination = assembled.dcCoefficients[channel]
      if (!source || !destination) throw invalidJpegXlInput('VarDCT DC plane is missing')
      copyPlaneRegion(
        source,
        groupWidth,
        destination,
        blockWidth,
        groupX,
        groupY,
        groupWidth,
        groupHeight,
      )
    }
    copyPlaneRegion(
      decoded.strategies,
      groupWidth,
      assembled.strategies,
      blockWidth,
      groupX,
      groupY,
      groupWidth,
      groupHeight,
    )
    copyPlaneRegion(
      decoded.strategyFirstBlocks,
      groupWidth,
      assembled.strategyFirstBlocks,
      blockWidth,
      groupX,
      groupY,
      groupWidth,
      groupHeight,
    )
    copyPlaneRegion(
      decoded.quantization,
      groupWidth,
      assembled.quantization,
      blockWidth,
      groupX,
      groupY,
      groupWidth,
      groupHeight,
    )
    copyPlaneRegion(
      decoded.sharpness,
      groupWidth,
      assembled.sharpness,
      blockWidth,
      groupX,
      groupY,
      groupWidth,
      groupHeight,
    )
    const localCorrelationWidth = Math.ceil(groupWidth / 8)
    const localCorrelationHeight = Math.ceil(groupHeight / 8)
    const correlationX = Math.floor(groupX / 8)
    const correlationY = Math.floor(groupY / 8)
    copyPlaneRegion(
      decoded.colorCorrelationX,
      localCorrelationWidth,
      assembled.colorCorrelationX,
      correlationWidth,
      correlationX,
      correlationY,
      localCorrelationWidth,
      localCorrelationHeight,
    )
    copyPlaneRegion(
      decoded.colorCorrelationB,
      localCorrelationWidth,
      assembled.colorCorrelationB,
      correlationWidth,
      correlationX,
      correlationY,
      localCorrelationWidth,
      localCorrelationHeight,
    )
    decodedLease.release()
  }
  return Object.freeze({ group: Object.freeze(assembled), lease: assembledLease })
}

const prepareRenderDcPlanes = (
  frame: Readonly<JpegXlFrameStructure>,
  lfGlobal: Readonly<JpegXlJpegLfGlobal>,
  dcGroup: Readonly<JpegXlJpegDcGroup>,
  memory: JpegXlVarDctMemoryLedger,
  externalDcPlanes?: readonly [Float64Array, Float64Array, Float64Array],
): Readonly<{
  planes: readonly [Float64Array, Float64Array, Float64Array]
  lease: JpegXlVarDctMemoryLease | undefined
}> => {
  const blockWidth = Math.ceil(frame.codedWidth / 8)
  const blockHeight = Math.ceil(frame.codedHeight / 8)
  const inverseGlobalScale = 65_536 / lfGlobal.globalScale
  const dcFactors = [
    (inverseGlobalScale * (lfGlobal.dcQuantization[0] ?? 1)) / lfGlobal.quantDc,
    (inverseGlobalScale * (lfGlobal.dcQuantization[1] ?? 1)) / lfGlobal.quantDc,
    (inverseGlobalScale * (lfGlobal.dcQuantization[2] ?? 1)) / lfGlobal.quantDc,
  ] as const
  const rawDcPlanes = [
    dcGroup.dcCoefficients[1],
    dcGroup.dcCoefficients[0],
    dcGroup.dcCoefficients[2],
  ] as const
  if (((frame.frameFlags & 32) !== 0) !== (externalDcPlanes !== undefined)) {
    throw invalidJpegXlInput('VarDCT external DC frame dependency is inconsistent')
  }
  const renderDcLease = externalDcPlanes
    ? undefined
    : memory.retain('jpegxl-vardct-render-dc-planes', blockWidth * blockHeight * 3 * 8)
  const dcPlanes: readonly [Float64Array, Float64Array, Float64Array] = externalDcPlanes ?? [
    new Float64Array(blockWidth * blockHeight),
    new Float64Array(blockWidth * blockHeight),
    new Float64Array(blockWidth * blockHeight),
  ]
  if (!externalDcPlanes) {
    for (let channel = 0; channel < 3; channel += 1) {
      const source = rawDcPlanes[channel]
      const destination = dcPlanes[channel]
      const factor = dcFactors[channel]
      if (!source || !destination || factor === undefined) {
        throw invalidJpegXlInput('VarDCT DC coefficient plane is missing')
      }
      for (let index = 0; index < destination.length; index += 1) {
        destination[index] = (source[index] ?? 0) * factor
      }
    }
    const yDcPlane = dcPlanes[1]
    for (const channel of [0, 2] as const) {
      const destination = dcPlanes[channel]
      const ratio = dcCorrelationRatio(lfGlobal.colorCorrelation, channel)
      for (let index = 0; index < destination.length; index += 1) {
        destination[index] = (destination[index] ?? 0) + (yDcPlane[index] ?? 0) * ratio
      }
    }
    if ((frame.frameFlags & 128) === 0) {
      applyAdaptiveDcSmoothing(dcPlanes, blockWidth, blockHeight, dcFactors)
    }
  }

  return { planes: dcPlanes, lease: renderDcLease }
}

/** Session-owned entropy state. It is tied to the parsed frame and its memory ledger. */
export interface JpegXlVarDctLowFrequencyState {
  readonly frame: Readonly<JpegXlFrameStructure>
  readonly memory: JpegXlVarDctMemoryLedger
  readonly lfGlobal: Readonly<JpegXlJpegLfGlobal>
  readonly dcGroup: Readonly<JpegXlJpegDcGroup>
  readonly dcPlanes: readonly [Float64Array, Float64Array, Float64Array]
  readonly nativeExtraPlanes: readonly Int32Array[] | undefined
  readonly extraChannels?: JpegXlGroupedModularPlanes
  readonly decodedExtraGroups: Set<number>
  readonly released: boolean
  release(): void
}

export const prepareJpegXlVarDctLowFrequency = (
  sections: readonly Uint8Array[],
  frame: Readonly<JpegXlFrameStructure>,
  memory: JpegXlVarDctMemoryLedger,
  externalDcPlanes?: readonly [Float64Array, Float64Array, Float64Array],
): JpegXlVarDctLowFrequencyState => {
  if (frame.encoding !== 'vardct' || frame.colorTransform !== 'xyb')
    throw unsupportedOperation('JPEG XL reusable LF state requires XYB VarDCT')
  const section = sections[0]
  if (!section) throw invalidJpegXlInput('LF global section is missing')
  const rollback = memory.checkpoint()
  const separated = frame.sections.length > 1
  const lfGlobal = decodeJpegXlJpegLfGlobal(
    section,
    0,
    separated && frame.extraChannels.length === 0,
    frame.frameFlags,
    frame.codedWidth,
    frame.codedHeight,
    frame.extraChannels.length,
  )
  const lfLease = memory.retain('jpegxl-vardct-lf-metadata', retainedTypedArrayBytes(lfGlobal))
  let dcLease: JpegXlVarDctMemoryLease | undefined
  let planesLease: JpegXlVarDctMemoryLease | undefined
  let extraLease: JpegXlVarDctMemoryLease | undefined
  try {
    const extraLayouts = frame.extraChannels.map((channel, index) => {
      const factor = (frame.extraChannelUpsampling[index] ?? 1) * 2 ** channel.dimShift
      return {
        width: Math.ceil(frame.codedWidth / factor),
        height: Math.ceil(frame.codedHeight / factor),
        hshift: Math.log2(factor),
        vshift: Math.log2(factor),
      }
    })
    const extraBytes = extraLayouts.reduce(
      (sum, layout) => sum + layout.width * layout.height * 16,
      0,
    )
    if (extraBytes > 0)
      extraLease = memory.retain('jpegxl-vardct-selective-extra-planes', extraBytes)
    const extraChannels =
      extraLayouts.length > 0
        ? new JpegXlGroupedModularPlanes(
            section,
            lfGlobal.endingBitPosition,
            extraLayouts,
            frame.groupDimension,
            extraBytes,
            Math.max(...frame.extraChannels.map((channel) => channel.bitDepth.bits)),
            lfGlobal.globalModularCode,
          )
        : undefined
    const decoded = decodeJpegXlVarDctDcGroups(
      sections,
      frame,
      lfGlobal,
      Math.ceil(frame.codedWidth / 8),
      Math.ceil(frame.codedHeight / 8),
      separated,
      memory,
      extraChannels?.endingBitPosition ?? lfGlobal.endingBitPosition,
      externalDcPlanes,
      extraChannels,
    )
    dcLease = decoded.lease
    const prepared = prepareRenderDcPlanes(frame, lfGlobal, decoded.group, memory, externalDcPlanes)
    planesLease = prepared.lease
    let released = false
    return Object.freeze({
      frame,
      memory,
      lfGlobal,
      dcGroup: decoded.group,
      dcPlanes: prepared.planes,
      ...(extraChannels ? { extraChannels } : {}),
      get nativeExtraPlanes(): readonly Int32Array[] | undefined {
        return extraChannels?.finish()
      },
      decodedExtraGroups: new Set<number>(),
      get released(): boolean {
        return released
      },
      release(): void {
        if (released) return
        released = true
        planesLease?.release()
        dcLease?.release()
        extraLease?.release()
        lfLease.release()
      },
    })
  } catch (error) {
    planesLease?.release()
    dcLease?.release()
    extraLease?.release()
    lfLease.release()
    rollback()
    throw error
  }
}

/** Read alpha trailers without reconstructing the color coefficients that precede them. */
export const prepareJpegXlVarDctAlphaGroups = async (
  state: JpegXlVarDctLowFrequencyState,
  sections: readonly Uint8Array[],
  sectionIds: readonly number[],
  signal: AbortSignal,
): Promise<void> => {
  const extra = state.extraChannels
  if (!extra?.hasGroups) return
  const { frame, memory, lfGlobal, dcGroup } = state
  const firstAcSection = 2 + frame.dcGroupCount
  const pending = sectionIds.filter(
    (id) => id >= firstAcSection && !state.decodedExtraGroups.has(id),
  )
  if (pending.length === 0) return
  const hfSection = sections[1 + frame.dcGroupCount]
  if (!hfSection) throw invalidJpegXlInput('alpha dependency lacks HF global data')
  const groupCount = frame.groupsAcross * frame.groupsDown
  // The parser constructs every pass's coefficient orders even for a DC-only request.
  const orderLease = memory.retain(
    'jpegxl-selective-alpha-hf-order-preflight',
    frame.passCount * jpegXlHfCoefficientOrderBytesPerPass,
  )
  let hfGlobal: JpegXlJpegHfGlobal
  try {
    hfGlobal = decodeJpegXlJpegHfGlobal(
      hfSection,
      { dcGroupCount: frame.dcGroupCount, groupCount, passCount: frame.passCount },
      lfGlobal,
      0,
      true,
    )
  } finally {
    orderLease.release()
  }
  const hfLease = memory.retain(
    'jpegxl-selective-alpha-hf-metadata',
    retainedTypedArrayBytes(hfGlobal),
  )
  let deadline = performance.now() + 8
  try {
    for (const id of pending) {
      throwIfAborted(signal)
      const passIndex = Math.floor((id - firstAcSection) / groupCount)
      const groupId = (id - firstAcSection) % groupCount
      const shifts = extra.groupedShifts.filter(
        (shift) => jpegXlExtraChannelPass(frame, shift) === passIndex,
      )
      if (shifts.length === 0) continue
      const pass = hfGlobal.passes[passIndex]
      const section = sections[id]
      if (!pass || !section) throw invalidJpegXlInput('alpha dependency section is missing')
      const blockDimension = frame.groupDimension / 8
      const blockX = (groupId % frame.groupsAcross) * blockDimension
      const blockY = Math.floor(groupId / frame.groupsAcross) * blockDimension
      const blockWidth = Math.min(blockDimension, Math.ceil(frame.codedWidth / 8) - blockX)
      const blockHeight = Math.min(blockDimension, Math.ceil(frame.codedHeight / 8) - blockY)
      // Three coefficient arenas, offsets, nonzero counters and full DC context scratch.
      const coefficientLease = memory.retain(
        'jpegxl-selective-alpha-coefficient-scratch',
        blockWidth * blockHeight * (3 * 64 + 4) * 4 + dcGroup.blockWidth * dcGroup.blockHeight,
      )
      try {
        const decoded = decodeJpegXlJpegAcGroup(
          section,
          {
            blockX,
            blockY,
            blockWidth,
            blockHeight,
            chromaSubsampling: frame.chromaSubsampling,
            histogramCount: hfGlobal.histogramCount,
            colorTransform: 'none',
          },
          lfGlobal,
          pass,
          dcGroup,
          0,
          false,
          false,
          frame.passShifts[passIndex] ?? 0,
        )
        extra.decodeGroup(
          section,
          decoded.endingBitPosition,
          1 + 3 * frame.dcGroupCount + 17 + passIndex * groupCount + groupId,
          blockX * 8,
          blockY * 8,
          frame.groupDimension,
          Math.min(...shifts),
          Math.max(...shifts),
        )
        state.decodedExtraGroups.add(id)
      } finally {
        coefficientLease.release()
      }
      if (performance.now() >= deadline) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        deadline = performance.now() + 8
      }
    }
    throwIfAborted(signal)
  } finally {
    hfLease.release()
  }
}

/** Sample the complete DC preview in restoration bands, without a full-resolution image. */
const renderJpegXlVarDctLowFrequencySteps = function* (
  state: JpegXlVarDctLowFrequencyState,
  scaleDenominator: 1 | 2 | 4 | 8 = 8,
  request: Readonly<JpegXlProgressiveRequest> = {},
): Generator<void, JpegXlVarDctPixels | undefined> {
  const { frame, memory, lfGlobal } = state
  const opsin = resolveOpsin(frame.opsinInverse, jpegXlSrgbIntensity(frame))
  if (state.released) throw invalidJpegXlInput('LF state has been released')
  if (
    frame.upsampling !== 1 ||
    lfGlobal.patches.length > 0 ||
    lfGlobal.splines.length > 0 ||
    lfGlobal.noiseLut !== undefined
  )
    throw unsupportedOperation(
      'JPEG XL DC preview requires no upsampling, patches, splines or noise',
    )
  const blockWidth = Math.ceil(frame.codedWidth / 8)
  const blockHeight = Math.ceil(frame.codedHeight / 8)
  const stride = blockWidth * 8
  const plan = planJpegXlProgressive(frame, { ...request, until: 'dc', scaleDenominator }, state)
  const region = plan.outputRegion
  const orientation = plan.coordinateSpace === 'display' ? frame.orientation : 1
  const transpose = orientation >= 5
  const width = Math.ceil(region.width / scaleDenominator)
  const height = Math.ceil(region.height / scaleDenominator)
  const linearOutput = jpegXlXybOutputIsLinear(frame)
  const highDepth = Math.max(frame.bitDepth, frame.alphaBitDepth ?? 0) > 8
  const selectedAlpha = frame.selectedAlphaChannel
  const alphaDescriptor =
    selectedAlpha === undefined ? undefined : frame.extraChannels[selectedAlpha]
  const alphaPlane =
    selectedAlpha === undefined ? undefined : state.nativeExtraPlanes?.[selectedAlpha]
  if (alphaDescriptor && !alphaPlane)
    throw invalidJpegXlInput('selective alpha plane is unavailable')
  const alphaFactorValue = alphaDescriptor
    ? (frame.extraChannelUpsampling[selectedAlpha ?? 0] ?? 1) * 2 ** alphaDescriptor.dimShift
    : 1
  if (
    alphaFactorValue !== 1 &&
    alphaFactorValue !== 2 &&
    alphaFactorValue !== 4 &&
    alphaFactorValue !== 8
  )
    throw unsupportedOperation('JPEG XL selective alpha upsampling factor exceeds eight')
  const alphaFactor = alphaFactorValue
  const alphaWidth = Math.ceil(frame.codedWidth / alphaFactor)
  const alphaHeight = Math.ceil(frame.codedHeight / alphaFactor)
  const channels = alphaDescriptor ? 4 : linearOutput ? 3 : frame.colorChannels
  const bytesPerSample = linearOutput ? 4 : highDepth ? 2 : 1
  const outputLease = memory.retain(
    'jpegxl-vardct-dc-preview-output',
    width * height * channels * bytesPerSample,
  )
  let scratchLease: JpegXlVarDctMemoryLease | undefined
  try {
    const bandRows = 32
    const maximumRows = Math.min(frame.height, bandRows + 16)
    scratchLease = memory.retain(
      'jpegxl-vardct-dc-preview-restoration',
      blockWidth * blockHeight * (3 * 4 + 8) +
        stride * maximumRows * 8 * 4 +
        (width + height) * 4 +
        75 * 4,
    )
    const encodedXs = new Int32Array(transpose ? height : width)
    const encodedYs = new Int32Array(transpose ? width : height)
    const half = Math.floor(scaleDenominator / 2)
    for (let index = 0; index < encodedXs.length; index += 1) {
      const x = transpose
        ? region.x
        : region.x + Math.min(region.width - 1, index * scaleDenominator + half)
      const y = transpose
        ? region.y + Math.min(region.height - 1, index * scaleDenominator + half)
        : region.y
      encodedXs[index] = jpegXlEncodedPoint(x, y, frame.width, frame.height, orientation)[0]
    }
    for (let index = 0; index < encodedYs.length; index += 1) {
      const x = transpose
        ? region.x + Math.min(region.width - 1, index * scaleDenominator + half)
        : region.x
      const y = transpose
        ? region.y
        : region.y + Math.min(region.height - 1, index * scaleDenominator + half)
      encodedYs[index] = jpegXlEncodedPoint(x, y, frame.width, frame.height, orientation)[1]
    }
    const lowPlanes = [
      Float32Array.from(state.dcPlanes[0]),
      Float32Array.from(state.dcPlanes[1]),
      Float32Array.from(state.dcPlanes[2]),
    ] as const
    const inverseSigmas = makeEpfInverseSigmas(
      frame,
      state.dcGroup.quantization,
      state.dcGroup.sharpness,
      lfGlobal.globalScale,
    )
    const output = new Uint8Array(width * height * channels * bytesPerSample)
    const view = new DataView(output.buffer)
    const grayScratch = new Uint8Array(3)
    const alphaFloat = alphaPlane ? jpegXlAlphaSamples(alphaPlane, frame) : undefined
    const alphaMaximum = jpegXlAlphaMaximum(frame)
    const alphaKernels = alphaFloat ? frameUpsamplingKernels(frame) : undefined
    const colorMaximum = 2 ** frame.bitDepth - 1
    const linearScale =
      frame.colorSemanticsTransfer.kind === 'pq' || frame.colorSemanticsTransfer.kind === 'hlg'
        ? 255 / 203
        : 1
    const planes = [
      new Float32Array(stride * maximumRows),
      new Float32Array(stride * maximumRows),
      new Float32Array(stride * maximumRows),
    ] as const
    const gaborishScratch = new Float32Array(stride * maximumRows)
    const epfScratch = [
      new Float32Array(stride * maximumRows),
      new Float32Array(stride * maximumRows),
      new Float32Array(stride * maximumRows),
    ] as const
    const differenceScratch = [gaborishScratch, new Float32Array(stride * maximumRows)] as const
    const neighborhood = new Float32Array(75)
    const kernel = upsamplingKernels[8]
    const endRegionY = plan.encodedRegion.y + plan.encodedRegion.height
    for (
      let bandY = Math.floor(plan.encodedRegion.y / bandRows) * bandRows;
      bandY < endRegionY;
      bandY += bandRows
    ) {
      const firstY = Math.max(0, bandY - 8)
      const endY = Math.min(frame.height, bandY + bandRows + 8)
      const rows = endY - firstY
      // All 64 output phases use the same source neighborhood and anti-ringing bounds.
      // Gather and bound it once, retaining the original 25-term accumulation order.
      for (let sourceY = Math.floor(firstY / 8); sourceY * 8 < endY; sourceY++) {
        for (let sourceX = 0; sourceX < blockWidth; sourceX++) {
          let minimumX = Infinity,
            minimumY = Infinity,
            minimumB = Infinity
          let maximumX = -Infinity,
            maximumY = -Infinity,
            maximumB = -Infinity
          let tap = 0
          for (let dy = -2; dy <= 2; dy++) {
            const row = mirroredIndex(sourceY + dy, blockHeight) * blockWidth
            for (let dx = -2; dx <= 2; dx++) {
              const index = row + mirroredIndex(sourceX + dx, blockWidth)
              const x = lowPlanes[0][index] ?? 0,
                y = lowPlanes[1][index] ?? 0,
                b = lowPlanes[2][index] ?? 0
              neighborhood[tap++] = x
              neighborhood[tap++] = y
              neighborhood[tap++] = b
              minimumX = Math.min(minimumX, x)
              maximumX = Math.max(maximumX, x)
              minimumY = Math.min(minimumY, y)
              maximumY = Math.max(maximumY, y)
              minimumB = Math.min(minimumB, b)
              maximumB = Math.max(maximumB, b)
            }
          }
          const firstPhaseY = Math.max(0, firstY - sourceY * 8)
          const endPhaseY = Math.min(8, endY - sourceY * 8)
          const endPhaseX = Math.min(8, frame.width - sourceX * 8)
          for (let phaseY = firstPhaseY; phaseY < endPhaseY; phaseY++) {
            const row = (sourceY * 8 + phaseY - firstY) * stride + sourceX * 8
            for (let phaseX = 0; phaseX < endPhaseX; phaseX++) {
              const weights = (phaseY * 8 + phaseX) * 25
              let sumX = 0,
                sumY = 0,
                sumB = 0
              for (let sample = 0; sample < 25; sample++) {
                const weight = kernel[weights + sample] ?? 0
                sumX += (neighborhood[sample * 3] ?? 0) * weight
                sumY += (neighborhood[sample * 3 + 1] ?? 0) * weight
                sumB += (neighborhood[sample * 3 + 2] ?? 0) * weight
              }
              planes[0][row + phaseX] = Math.max(minimumX, Math.min(maximumX, sumX))
              planes[1][row + phaseX] = Math.max(minimumY, Math.min(maximumY, sumY))
              planes[2][row + phaseX] = Math.max(minimumB, Math.min(maximumB, sumB))
            }
          }
        }
        yield
      }
      if (frame.gaborish)
        applyDefaultGaborish(frame, planes, stride, frame.width, rows, gaborishScratch)
      for (const stage of [0, 1, 2] as const) {
        const enabled =
          stage === 0
            ? frame.epfIterations >= 3
            : stage === 1
              ? frame.epfIterations >= 1
              : frame.epfIterations >= 2
        if (enabled)
          applyDefaultEpfStage(
            frame,
            planes,
            stride,
            frame.width,
            rows,
            blockWidth,
            inverseSigmas,
            stage,
            firstY / 8,
            epfScratch,
            differenceScratch,
            frame.height,
          )
      }
      for (let y = 0; y < encodedYs.length; y += 1) {
        const absoluteY = encodedYs[y]
        if (absoluteY === undefined || absoluteY < bandY || absoluteY >= bandY + bandRows) continue
        const sampleY = absoluteY - firstY
        for (let x = 0; x < encodedXs.length; x += 1) {
          const sampleX = encodedXs[x]
          if (sampleX === undefined) throw invalidJpegXlInput('DC sample coordinate is missing')
          const source = sampleY * stride + sampleX
          const offset = (transpose ? x * width + y : y * width + x) * channels * bytesPerSample
          const opsinX = planes[0][source] ?? 0
          const opsinY = planes[1][source] ?? 0
          const opsinB = planes[2][source] ?? 0
          if (!highDepth && !linearOutput) {
            writeRgb(
              channels === 1 ? grayScratch : output,
              channels === 1 ? 0 : offset,
              opsinX,
              opsinY,
              opsinB,
              opsin,
            )
            if (channels === 1) output[offset] = grayScratch[0] ?? 0
          } else {
            const gammaRed = opsinY + opsinX + (opsin.roots[0] ?? 0)
            const gammaGreen = opsinY - opsinX + (opsin.roots[1] ?? 0)
            const gammaBlue = opsinB + (opsin.roots[2] ?? 0)
            const mixedRed = gammaRed ** 3 + (opsin.biases[0] ?? 0)
            const mixedGreen = gammaGreen ** 3 + (opsin.biases[1] ?? 0)
            const mixedBlue = gammaBlue ** 3 + (opsin.biases[2] ?? 0)
            for (let channel = 0; channel < (channels === 1 ? 1 : 3); channel++) {
              const linear =
                (opsin.matrix[channel * 3] ?? 0) * mixedRed +
                (opsin.matrix[channel * 3 + 1] ?? 0) * mixedGreen +
                (opsin.matrix[channel * 3 + 2] ?? 0) * mixedBlue
              if (linearOutput) view.setFloat32(offset + channel * 4, linear * linearScale, false)
              else
                view.setUint16(
                  offset + channel * 2,
                  Math.round(Math.max(0, Math.min(1, linearToSrgb(linear))) * colorMaximum),
                  false,
                )
            }
          }
          if (alphaFloat && alphaKernels) {
            const alpha = upsampleSample(
              alphaFloat,
              alphaWidth,
              alphaWidth,
              alphaHeight,
              sampleX,
              absoluteY,
              alphaFactor,
              alphaKernels,
            )
            if (linearOutput) view.setFloat32(offset + 12, alpha / alphaMaximum, false)
            else if (highDepth)
              view.setUint16(
                offset + 6,
                Math.max(0, Math.min(alphaMaximum, Math.round(alpha))),
                false,
              )
            else output[offset + 3] = Math.max(0, Math.min(255, Math.round(alpha)))
          }
        }
      }
    }
    return Object.freeze({
      width,
      height,
      format: linearOutput
        ? alphaDescriptor
          ? 'rgbaf32'
          : 'rgbf32'
        : alphaDescriptor
          ? highDepth
            ? 'rgba16'
            : 'rgba8'
          : channels === 1
            ? highDepth
              ? 'gray16'
              : 'gray8'
            : highDepth
              ? 'rgb16'
              : 'rgb8',
      data: output,
      managedPeakBytes: memory.peakBytes,
      release: outputLease.release,
    })
  } catch (error) {
    outputLease.release()
    throw error
  } finally {
    scratchLease?.release()
  }
}

const borrowedLowFrequencyLease: JpegXlVarDctMemoryLease = Object.freeze({ release(): void {} })

interface JpegXlVarDctBand {
  readonly blockY: number
  readonly pixelY: number
  readonly height: number
  readonly planes: readonly [Float32Array, Float32Array, Float32Array]
  readonly topEdges: readonly [Float32Array, Float32Array, Float32Array]
  readonly bottomEdges: readonly [Float32Array, Float32Array, Float32Array]
  readonly lease: JpegXlVarDctMemoryLease
}

/** Large transforms allocate only when their strategy map requires them. */
const prepareTransformScratch = (strategies: Uint8Array, memory: JpegXlVarDctMemoryLedger) => {
  let samples = 4_096
  let dimension = 64
  let tableBytes = 0
  const largeStrategies = new Set<number>()
  for (let index = 0; index < strategies.length; index++) {
    const strategy = strategies[index] ?? 0
    const width = (jpegXlVarDctStrategyBlockWidths[strategy] ?? 0) * 8
    const height = (jpegXlVarDctStrategyBlockHeights[strategy] ?? 0) * 8
    samples = Math.max(samples, width * height)
    dimension = Math.max(dimension, width, height)
    if (strategy >= 21 && strategy <= 26 && !largeStrategies.has(strategy)) {
      largeStrategies.add(strategy)
      tableBytes += width * height * 3 * 8
    }
  }
  const blocks = samples / 64
  const lease = memory.retain(
    'jpegxl-vardct-transform-scratch',
    4 * samples * 8 +
      4 * blocks * 8 +
      dimension * 2 +
      tableBytes +
      (largeStrategies.size === 0 ? 0 : dimension * dimension * 2 * 8),
  )
  const dequantization =
    largeStrategies.size === 0 ? strategyDequantization : new Map(strategyDequantization)
  if (dequantization instanceof Map) {
    for (const strategy of largeStrategies) {
      const square = strategy === 21 || strategy === 24
      const factor = strategy >= 24 ? (square ? 3.6 : 2.6) : square ? 1.8 : 1.3
      const bands = commonLargeDctBands(
        Math.fround(factor * (square ? 26629.073922049844 : 23629.073922049844)),
        Math.fround(factor * (square ? 9311.323871001005 : 8611.323871001005)),
        Math.fround(factor * (square ? 4992.248644553864 : 4492.248644553864)),
      )
      const width = (jpegXlVarDctStrategyBlockWidths[strategy] ?? 0) * 8
      const height = (jpegXlVarDctStrategyBlockHeights[strategy] ?? 0) * 8
      dequantization.set(
        strategy,
        Object.freeze(
          bands.map((parameters) =>
            Float64Array.from(
              distanceWeights(Math.min(width, height), Math.max(width, height), parameters),
              (weight) => 1 / weight,
            ),
          ),
        ),
      )
    }
  }
  return {
    lease,
    dequantization,
    coefficients: [
      new Float64Array(samples),
      new Float64Array(samples),
      new Float64Array(samples),
    ] as const,
    intermediate: new Float64Array(samples),
    dc: [new Float64Array(blocks), new Float64Array(blocks), new Float64Array(blocks)] as const,
    frequencies: new Float64Array(blocks),
    activeVertical: new Uint16Array(dimension),
  }
}

/** Half-open group rows. Edge bands supply restoration samples only. */
export interface JpegXlVarDctBandRange {
  readonly start: number
  readonly end: number
  readonly firstInput: number
  readonly endInput: number
  /** The calling thread can render straight into its own slice of the final image. */
  readonly destination?: Uint8Array
}

const decodeJpegXlDct8Striped = function* (
  allSections: readonly Uint8Array[],
  frame: Readonly<JpegXlFrameStructure>,
  memory: JpegXlVarDctMemoryLedger,
  lfGlobal: Readonly<JpegXlJpegLfGlobal>,
  hfGlobal: Readonly<JpegXlJpegHfGlobal>,
  dcGroup: Readonly<JpegXlJpegDcGroup>,
  lfGlobalLease: JpegXlVarDctMemoryLease,
  hfGlobalLease: JpegXlVarDctMemoryLease,
  dcGroupLease: JpegXlVarDctMemoryLease,
  maximumPasses: number,
  preparedLowFrequency: JpegXlVarDctLowFrequencyState | undefined,
  selectedGroups: ReadonlySet<number> | undefined,
  range: JpegXlVarDctBandRange | undefined,
  alpha: ReturnType<typeof prepareJpegXlBandAlpha> | undefined,
): Generator<void, JpegXlVarDctPixels | undefined> {
  const opsin = resolveOpsin(frame.opsinInverse, jpegXlSrgbIntensity(frame))
  const codedWidth = frame.codedWidth
  const codedHeight = frame.codedHeight
  const blockWidth = Math.ceil(codedWidth / 8)
  const blockHeight = Math.ceil(codedHeight / 8)
  const paddedWidth = blockWidth * 8
  const groupCount = frame.groupsAcross * frame.groupsDown
  const groupBlockDimension = frame.groupDimension / 8
  const outputChannels = alpha ? 4 : frame.colorChannels === 1 ? 1 : 3
  const wide = Math.max(frame.bitDepth, frame.alphaBitDepth ?? 0) > 8
  const colorMaximum = 2 ** frame.bitDepth - 1
  const alphaMaximum = jpegXlAlphaMaximum(frame)
  const alphaPass = alpha ? jpegXlExtraChannelPass(frame, 0) : undefined
  if (alpha && alphaPass === undefined) throw invalidJpegXlInput('Missing alpha pass')
  const outputBytesPerPixel = outputChannels * (wide ? 2 : 1)
  const outputStartY = range ? range.start * frame.groupDimension : 0
  const outputHeight = range
    ? Math.min(frame.height, range.end * frame.groupDimension) - outputStartY
    : frame.height
  const outputLease = memory.retain(
    'jpegxl-vardct-output-pixels',
    frame.width * outputHeight * outputBytesPerPixel,
  )
  const output =
    range?.destination ?? new Uint8Array(frame.width * outputHeight * outputBytesPerPixel)
  const view = wide ? new DataView(output.buffer, output.byteOffset, output.byteLength) : undefined
  const writeRow = (
    planes: readonly [Float32Array, Float32Array, Float32Array],
    source: number,
    pixel: number,
    width: number,
  ) => {
    const target = pixel * outputBytesPerPixel
    if (view)
      writeWideSrgbRow(planes, source, view, target, width, outputChannels, opsin, colorMaximum)
    else writeSrgbRow(planes, source, output, target, width, outputChannels, opsin)
  }
  const scratch = prepareTransformScratch(dcGroup.strategies, memory)
  const transformScratchLease = scratch.lease
  const blockCoefficients = scratch.coefficients
  const transformIntermediate = scratch.intermediate
  const dcSamples = scratch.dc
  const dcFrequencyScratch = scratch.frequencies
  const activeVerticalScratch = scratch.activeVertical
  const inverseSigmas = makeEpfInverseSigmas(
    frame,
    dcGroup.quantization,
    dcGroup.sharpness,
    lfGlobal.globalScale,
  )
  // Without either restoration filter each group can render straight into its
  // final rectangle. Keep just one group's XYB planes, even on very wide images.
  const direct = !frame.gaborish && frame.epfIterations === 0 && !selectedGroups
  const planeStride = direct ? Math.min(paddedWidth, frame.groupDimension) : paddedWidth
  const restorationHalo = direct ? 0 : 8
  const maximumCombinedHeight = direct ? 0 : Math.min(codedHeight, frame.groupDimension + 16)
  const gaborishScratch = new Float32Array(paddedWidth * maximumCombinedHeight)
  const epfScratch: readonly [Float32Array, Float32Array, Float32Array] = [
    new Float32Array(paddedWidth * maximumCombinedHeight),
    new Float32Array(paddedWidth * maximumCombinedHeight),
    new Float32Array(paddedWidth * maximumCombinedHeight),
  ]
  const epfDifferenceScratch: readonly [Float32Array, Float32Array] = [
    gaborishScratch,
    new Float32Array(paddedWidth * maximumCombinedHeight),
  ]
  const restorationScratchLease = memory.retain(
    'jpegxl-vardct-restoration-band-scratch',
    paddedWidth * maximumCombinedHeight * 5 * 4,
  )
  const inverseGlobalScale = 65_536 / lfGlobal.globalScale
  const channelMultipliers = [
    (1 / 1.25) ** (frame.xQuantizationScale - 2),
    1,
    (1 / 1.25) ** (frame.bQuantizationScale - 2),
  ] as const
  const { planes: dcPlanes, lease: renderDcLease } = preparedLowFrequency
    ? { planes: preparedLowFrequency.dcPlanes, lease: undefined }
    : prepareRenderDcPlanes(frame, lfGlobal, dcGroup, memory)

  const renderBand = function* (groupY: number): Generator<void, JpegXlVarDctBand | undefined> {
    const bandBlockY = groupY * groupBlockDimension
    const bandBlockHeight = Math.min(groupBlockDimension, blockHeight - bandBlockY)
    const bandHeight = Math.min(bandBlockHeight * 8, codedHeight - bandBlockY * 8)
    const edgeRows = Math.min(restorationHalo, bandHeight)
    const lease = memory.retain(
      `jpegxl-vardct-restoration-band-${groupY}`,
      planeStride * (bandBlockHeight * 8 + restorationHalo * 2 + edgeRows * 2) * 3 * 4,
    )
    const planes = [
      new Float32Array(planeStride * (bandBlockHeight * 8 + restorationHalo * 2)),
      new Float32Array(planeStride * (bandBlockHeight * 8 + restorationHalo * 2)),
      new Float32Array(planeStride * (bandBlockHeight * 8 + restorationHalo * 2)),
    ] as const
    try {
      for (let groupX = 0; groupX < frame.groupsAcross; groupX += 1) {
        const groupId = groupY * frame.groupsAcross + groupX
        if (selectedGroups && !selectedGroups.has(groupId)) continue
        const groupBlockX = groupX * groupBlockDimension
        const groupBlockWidth = Math.min(groupBlockDimension, blockWidth - groupBlockX)
        let acGroup: JpegXlJpegAcGroup | undefined
        let acGroupLease: JpegXlVarDctMemoryLease | undefined
        for (let passIndex = 0; passIndex < maximumPasses; passIndex += 1) {
          const pass = hfGlobal.passes[passIndex]
          const acSection = allSections[2 + frame.dcGroupCount + passIndex * groupCount + groupId]
          if (!pass || !acSection) throw invalidJpegXlInput('VarDCT pass group is missing')
          const decoded = decodeJpegXlJpegAcGroup(
            acSection,
            {
              blockX: groupBlockX,
              blockY: bandBlockY,
              blockWidth: groupBlockWidth,
              blockHeight: bandBlockHeight,
              chromaSubsampling: frame.chromaSubsampling,
              histogramCount: hfGlobal.histogramCount,
              colorTransform: 'none',
            },
            lfGlobal,
            pass,
            dcGroup,
            0,
            passIndex !== alphaPass,
            false,
            frame.passShifts[passIndex] ?? 0,
          )
          if (alpha && passIndex === alphaPass) {
            const x = groupBlockX * 8
            const y = bandBlockY * 8 - outputStartY
            const width = Math.min(groupBlockWidth * 8, frame.width - x)
            const samples = alpha.decode(
              acSection,
              decoded.endingBitPosition,
              1 + 3 * frame.dcGroupCount + 17 + passIndex * groupCount + groupId,
              width,
              bandHeight,
            )
            // The halo contributes only color to the adjoining band's filters.
            if (y >= 0 && y < outputHeight) {
              for (let row = 0; row < bandHeight; row++) {
                const start = (y + row) * frame.width + x
                if (view) {
                  for (let i = 0; i < width; i++)
                    view.setUint16(
                      (start + i) * 8 + 6,
                      Math.max(0, Math.min(alphaMaximum, samples[row * width + i] ?? 0)),
                      false,
                    )
                } else {
                  for (let i = 0; i < width; i++)
                    output[(start + i) * 4 + 3] = Math.max(
                      0,
                      Math.min(255, samples[row * width + i] ?? 0),
                    )
                }
              }
            }
          }
          const decodedLease = memory.retain(
            `jpegxl-vardct-coefficients-group-${groupId}-pass-${passIndex}`,
            decoded.retainedBytes,
          )
          if (acGroup) {
            mergeProgressiveAcGroup(acGroup, decoded)
            decodedLease.release()
          } else {
            acGroup = decoded
            acGroupLease = decodedLease
          }
        }
        if (!acGroup) throw invalidJpegXlInput('VarDCT AC group is missing')
        for (let blockY = bandBlockY; blockY < bandBlockY + bandBlockHeight; blockY += 1) {
          for (let blockX = groupBlockX; blockX < groupBlockX + groupBlockWidth; blockX += 1) {
            const blockIndex = blockY * blockWidth + blockX
            const strategy = dcGroup.strategies[blockIndex]
            const firstBlock = dcGroup.strategyFirstBlocks[blockIndex]
            const quantization = dcGroup.quantization[blockIndex]
            const table = strategy === undefined ? undefined : strategyQuantizationTable[strategy]
            const dequantization =
              table === undefined
                ? undefined
                : (hfGlobal.quantizationTables[table] ?? scratch.dequantization.get(strategy ?? -1))
            if (
              strategy === undefined ||
              firstBlock === undefined ||
              quantization === undefined ||
              quantization < 1
            ) {
              throw invalidJpegXlInput('VarDCT block quantization is invalid')
            }
            if (firstBlock === 0) continue
            if (!supportsJpegXlVarDctStrategy(strategy) || !dequantization) {
              throw unsupportedOperation(
                `Common VarDCT transform strategy ${strategy} is not supported yet`,
              )
            }
            const localBlockIndex = (blockY - bandBlockY) * groupBlockWidth + (blockX - groupBlockX)
            const coefficientOffset = acGroup.vardctCoefficientOffsets[localBlockIndex]
            if (coefficientOffset === undefined || coefficientOffset < 0) {
              throw invalidJpegXlInput('VarDCT coefficient block is missing')
            }
            const strategyBlockWidth = jpegXlVarDctStrategyBlockWidths[strategy] ?? 0
            const strategyBlockHeight = jpegXlVarDctStrategyBlockHeights[strategy] ?? 0
            const coefficientCount = strategyBlockWidth * strategyBlockHeight * 64
            for (let channel = 0; channel < 3; channel += 1) {
              const coefficients = acGroup.vardctCoefficientArenas[channel]
              const dc = dcPlanes[channel]
              const matrix = dequantization[channel]
              const values = blockCoefficients[channel]
              const channelDc = dcSamples[channel]
              if (!coefficients || !dc || !matrix || !values || !channelDc) {
                throw invalidJpegXlInput('VarDCT channel data is missing')
              }
              values.fill(0, 0, coefficientCount)
              for (let localY = 0; localY < strategyBlockHeight; localY += 1) {
                for (let localX = 0; localX < strategyBlockWidth; localX += 1) {
                  channelDc[localY * strategyBlockWidth + localX] =
                    dc[(blockY + localY) * blockWidth + blockX + localX] ?? 0
                }
              }
              const coefficientScale =
                (inverseGlobalScale * (channelMultipliers[channel] ?? 1)) / quantization
              for (let position = 0; position < coefficientCount; position += 1) {
                const coefficient = coefficients[coefficientOffset + position] ?? 0
                if (coefficient !== 0) {
                  values[position] =
                    adjustQuantizationBias(
                      coefficient,
                      channel,
                      frame.opsinInverse?.quantizationBiases,
                    ) *
                    coefficientScale *
                    (matrix[position] ?? 1)
                }
              }
            }
            restoreColorCorrelation(
              blockCoefficients,
              coefficientCount,
              lfGlobal.colorCorrelation,
              dcGroup,
              blockWidth,
              blockX,
              blockY,
            )
            const destinationX = (direct ? blockX - groupBlockX : blockX) * 8
            const destinationY = (blockY - bandBlockY) * 8 + restorationHalo
            for (let channel = 0; channel < 3; channel += 1) {
              const values = blockCoefficients[channel]
              const channelDc = dcSamples[channel]
              const plane = planes[channel]
              if (!values || !channelDc || !plane)
                throw invalidJpegXlInput('VarDCT render plane is missing')
              populateLowestFrequencies(
                values,
                channelDc,
                strategyBlockWidth,
                strategyBlockHeight,
                dcFrequencyScratch,
              )
              if (strategy === 0) {
                inverseDct8Native(
                  values,
                  transformIntermediate,
                  plane,
                  planeStride,
                  destinationX,
                  destinationY,
                  activeVerticalScratch,
                )
              } else if (strategy === 1) {
                inverseHornuss(
                  values,
                  transformIntermediate,
                  plane,
                  planeStride,
                  destinationX,
                  destinationY,
                )
              } else if (strategy === 2) {
                inverseDct2TopBlock(
                  values,
                  transformIntermediate,
                  plane,
                  planeStride,
                  destinationX,
                  destinationY,
                )
              } else if (strategy === 3) {
                inverseDct4x4(
                  values,
                  dcFrequencyScratch,
                  transformIntermediate,
                  plane,
                  planeStride,
                  destinationX,
                  destinationY,
                )
              } else if ((strategy >= 4 && strategy <= 11) || (strategy >= 18 && strategy <= 26)) {
                inverseDctRectangle(
                  values,
                  strategyBlockWidth * 8,
                  strategyBlockHeight * 8,
                  transformIntermediate,
                  plane,
                  planeStride,
                  destinationX,
                  destinationY,
                  activeVerticalScratch,
                )
              } else if (strategy === 12) {
                inverseDct4x8(
                  values,
                  transformIntermediate,
                  plane,
                  planeStride,
                  destinationX,
                  destinationY,
                )
              } else if (strategy === 13) {
                inverseDct8x4(
                  values,
                  transformIntermediate,
                  plane,
                  planeStride,
                  destinationX,
                  destinationY,
                )
              } else if (strategy >= 14 && strategy <= 17) {
                inverseAfv(
                  values,
                  strategy - 14,
                  transformIntermediate,
                  plane,
                  planeStride,
                  destinationX,
                  destinationY,
                )
              }
            }
          }
        }
        acGroupLease?.release()
        if (direct) {
          const x = groupBlockX * 8
          const width = Math.min(groupBlockWidth * 8, frame.width - x)
          for (let row = 0; row < bandHeight; row++) {
            const y = bandBlockY * 8 - outputStartY + row
            writeRow(planes, row * planeStride, y * frame.width + x, width)
          }
        }
        yield
      }
      if (direct) {
        lease.release()
        return undefined
      }
      const topStart = restorationHalo * paddedWidth
      const bottomStart =
        (restorationHalo + Math.max(0, bandHeight - restorationHalo)) * paddedWidth
      const edgeLength = Math.min(restorationHalo, bandHeight) * paddedWidth
      const topEdges: readonly [Float32Array, Float32Array, Float32Array] = [
        planes[0].slice(topStart, topStart + edgeLength),
        planes[1].slice(topStart, topStart + edgeLength),
        planes[2].slice(topStart, topStart + edgeLength),
      ]
      const bottomEdges: readonly [Float32Array, Float32Array, Float32Array] = [
        planes[0].slice(bottomStart, bottomStart + edgeLength),
        planes[1].slice(bottomStart, bottomStart + edgeLength),
        planes[2].slice(bottomStart, bottomStart + edgeLength),
      ]
      return Object.freeze({
        blockY: bandBlockY,
        pixelY: bandBlockY * 8,
        height: bandHeight,
        planes,
        topEdges: Object.freeze(topEdges),
        bottomEdges: Object.freeze(bottomEdges),
        lease,
      })
    } catch (error) {
      lease.release()
      throw error
    }
  }

  const processBand = (
    center: JpegXlVarDctBand,
    before: JpegXlVarDctBand | undefined,
    next: JpegXlVarDctBand | undefined,
  ): void => {
    const restorationHalo = 8
    const topRows = before ? before.bottomEdges[0].length / paddedWidth : 0
    const bottomRows = next ? next.topEdges[0].length / paddedWidth : 0
    for (let channel = 0; channel < 3; channel += 1) {
      const plane = center.planes[channel]
      if (!plane) throw invalidJpegXlInput('restoration-band plane is missing')
      if (before) plane.set(before.bottomEdges[channel] ?? new Float32Array(), 0)
      if (next) {
        plane.set(
          next.topEdges[channel] ?? new Float32Array(),
          (restorationHalo + center.height) * paddedWidth,
        )
      }
    }
    const workingStart = (restorationHalo - topRows) * paddedWidth
    const workingLength = (topRows + center.height + bottomRows) * paddedWidth
    const combined = [
      center.planes[0].subarray(workingStart, workingStart + workingLength),
      center.planes[1].subarray(workingStart, workingStart + workingLength),
      center.planes[2].subarray(workingStart, workingStart + workingLength),
    ] as const
    const combinedHeight = topRows + center.height + bottomRows
    const combinedStart = center.pixelY - topRows
    if (frame.gaborish) {
      applyDefaultGaborish(
        frame,
        combined,
        paddedWidth,
        codedWidth,
        combinedHeight,
        gaborishScratch,
      )
    }
    const blockRowOffset = combinedStart >>> 3
    for (const stage of [0, 1, 2] as const) {
      const enabled =
        stage === 0
          ? frame.epfIterations >= 3
          : stage === 1
            ? frame.epfIterations >= 1
            : frame.epfIterations >= 2
      if (!enabled) continue
      applyDefaultEpfStage(
        frame,
        combined,
        paddedWidth,
        codedWidth,
        combinedHeight,
        blockWidth,
        inverseSigmas,
        stage,
        blockRowOffset,
        epfScratch,
        epfDifferenceScratch,
        frame.codedHeight,
      )
    }
    for (let y = 0; y < center.height; y++) {
      writeRow(
        combined,
        (topRows + y) * paddedWidth,
        (center.pixelY - outputStartY + y) * frame.width,
        frame.width,
      )
    }
  }

  let before: JpegXlVarDctBand | undefined
  let center: JpegXlVarDctBand | undefined
  try {
    const endInput = range?.endInput ?? frame.groupsDown
    for (let groupY = range?.firstInput ?? 0; groupY < endInput; groupY += 1) {
      const next = yield* renderBand(groupY)
      if (!next) continue
      if (!center) {
        center = next
        continue
      }
      if (center.pixelY >= outputStartY) processBand(center, before, next)
      before?.lease.release()
      before = center
      center = next
    }
    if (center && center.pixelY < outputStartY + outputHeight)
      processBand(center, before, undefined)
  } finally {
    before?.lease.release()
    center?.lease.release()
    transformScratchLease.release()
    restorationScratchLease.release()
    renderDcLease?.release()
    hfGlobalLease.release()
    dcGroupLease.release()
    lfGlobalLease.release()
  }
  const result = Object.freeze({
    width: frame.width,
    height: outputHeight,
    format: jpegXlDecodedPixelFormat(frame),
    data: output,
    managedPeakBytes: memory.peakBytes,
    release: outputLease.release,
  })
  return result
}

const decodeJpegXlDct8Steps = function* (
  section: Uint8Array,
  frame: Readonly<JpegXlFrameStructure>,
  limits: Readonly<ImageLimits>,
  memory: JpegXlVarDctMemoryLedger,
  continuationSections?: readonly Uint8Array[],
  externalDcPlanes?: readonly [Float64Array, Float64Array, Float64Array],
  returnDcPlanes = false,
  references: ReadonlyMap<number, Readonly<JpegXlVarDctReference>> = new Map(),
  preparedLowFrequency?: JpegXlVarDctLowFrequencyState,
  maximumPasses = frame.passCount,
  selectedGroups?: ReadonlySet<number>,
  range?: JpegXlVarDctBandRange,
): Generator<void, JpegXlVarDctPixels | undefined> {
  const kernels = frameUpsamplingKernels(frame)
  let colorUpsampling = frame.upsampling
  const opsin = resolveOpsin(frame.opsinInverse, jpegXlSrgbIntensity(frame))
  if (!Number.isSafeInteger(maximumPasses) || maximumPasses < 1 || maximumPasses > frame.passCount)
    throw invalidJpegXlInput('requested pass count is invalid')
  if (
    preparedLowFrequency &&
    (preparedLowFrequency.frame !== frame ||
      preparedLowFrequency.memory !== memory ||
      preparedLowFrequency.released)
  )
    throw invalidJpegXlInput('LF state does not belong to this live frame and memory ledger')
  const separatedSections = continuationSections !== undefined
  if (
    frame.encoding !== 'vardct' ||
    frame.colorTransform !== 'xyb' ||
    (frame.bitDepth > 16 && frame.sampleFormat !== 'floating-point') ||
    (frame.alphaBitDepth !== undefined &&
      frame.alphaBitDepth > 16 &&
      frame.extraChannels[frame.selectedAlphaChannel ?? 0]?.bitDepth.sampleFormat !==
        'floating-point') ||
    (separatedSections
      ? continuationSections.length + 1 !==
        2 + frame.dcGroupCount + frame.groupsAcross * frame.groupsDown * frame.passCount
      : frame.passCount !== 1 || frame.sections.length !== 1)
  ) {
    throw unsupportedOperation(
      'Common VarDCT decode requires bounded XYB groups with up to 16-bit integer or legal floating color and alpha',
    )
  }
  const alphaLayouts = frame.extraChannels.map((channel, index) => {
    const factor = (frame.extraChannelUpsampling[index] ?? 1) * 2 ** channel.dimShift
    if (factor !== 1 && factor !== 2 && factor !== 4 && factor !== 8)
      throw unsupportedOperation('JPEG XL alpha upsampling factor exceeds eight')
    return {
      width: Math.ceil(frame.frameWidth / factor),
      height: Math.ceil(frame.frameHeight / factor),
      factor,
    } as const
  })
  const selectedAlpha =
    frame.selectedAlphaChannel === undefined ? undefined : alphaLayouts[frame.selectedAlphaChannel]
  let alphaUpsampling = selectedAlpha?.factor ?? 1
  let alphaWidth = selectedAlpha?.width ?? frame.codedWidth
  let alphaHeight = selectedAlpha?.height ?? frame.codedHeight
  let codedWidth = frame.codedWidth
  let codedHeight = frame.codedHeight
  const blockWidth = Math.ceil(codedWidth / 8)
  const blockHeight = Math.ceil(codedHeight / 8)
  let paddedWidth = blockWidth * 8
  const paddedHeight = blockHeight * 8
  const planeBytes = BigInt(paddedWidth) * BigInt(paddedHeight) * 3n * 4n
  const linearOutput = jpegXlXybOutputIsLinear(frame)
  const outputChannels =
    frame.alphaBitDepth === undefined ? (frame.colorChannels === 1 && !linearOutput ? 1 : 3) : 4
  const highDepth = Math.max(frame.bitDepth, frame.alphaBitDepth ?? 0) > 8
  const bytesPerSample = linearOutput ? 4 : highDepth ? 2 : 1
  const outputBytes =
    BigInt(frame.width) * BigInt(frame.height) * BigInt(outputChannels * bytesPerSample)
  if (planeBytes + outputBytes > BigInt(limits.maxDecodedBytes)) {
    throw limitExceeded(
      `JPEG XL VarDCT working data requires ${planeBytes + outputBytes} bytes; maxDecodedBytes is ${limits.maxDecodedBytes}`,
    )
  }

  const alphaWorkingBytes =
    range && alphaLayouts.length
      ? frame.groupDimension ** 2 * 32
      : alphaLayouts.reduce((total, layout) => total + layout.width * layout.height * 16, 0)
  const alphaLease = preparedLowFrequency?.extraChannels
    ? borrowedLowFrequencyLease
    : memory.retain('jpegxl-alpha-working-planes', alphaWorkingBytes)
  const allSections = separatedSections ? [section, ...continuationSections] : [section]
  const lfGlobal =
    preparedLowFrequency?.lfGlobal ??
    decodeJpegXlJpegLfGlobal(
      section,
      0,
      separatedSections && frame.extraChannels.length === 0,
      frame.frameFlags,
      frame.codedWidth,
      frame.codedHeight,
      frame.extraChannels.length,
    )
  const lfGlobalLease = preparedLowFrequency
    ? borrowedLowFrequencyLease
    : memory.retain('jpegxl-vardct-lf-metadata', retainedTypedArrayBytes(lfGlobal))
  if (
    selectedGroups &&
    (frame.upsampling !== 1 ||
      lfGlobal.patches.length !== 0 ||
      lfGlobal.splines.length !== 0 ||
      lfGlobal.noiseLut !== undefined)
  )
    throw unsupportedOperation(
      'JPEG XL selected groups require a complete dependency plan without extra channels, upsampling, patches, splines or noise',
    )
  let globalSectionEnd = lfGlobal.endingBitPosition
  let alphaPlane: Int32Array<ArrayBufferLike> | Float64Array | undefined
  let groupedAlphaPlanes: JpegXlGroupedModularPlanes | undefined
  let nativeExtraPlanes: readonly Int32Array[] | undefined
  let groupedAlpha = false
  const bandAlpha =
    range && frame.extraChannels.length
      ? prepareJpegXlBandAlpha(section, globalSectionEnd, frame, lfGlobal.globalModularCode)
      : undefined
  if (bandAlpha) globalSectionEnd = bandAlpha.endingBitPosition
  else if (frame.extraChannels.length > 0) {
    groupedAlphaPlanes =
      preparedLowFrequency?.extraChannels ??
      new JpegXlGroupedModularPlanes(
        section,
        globalSectionEnd,
        alphaLayouts.map((layout) => ({
          width: layout.width,
          height: layout.height,
          hshift: Math.log2(layout.factor / frame.upsampling),
          vshift: Math.log2(layout.factor / frame.upsampling),
        })),
        frame.groupDimension,
        limits.maxDecodedBytes - memory.liveBytes + alphaWorkingBytes,
        Math.max(...frame.extraChannels.map((channel) => channel.bitDepth.bits)),
        lfGlobal.globalModularCode,
      )
    globalSectionEnd = groupedAlphaPlanes.endingBitPosition
    groupedAlpha = groupedAlphaPlanes.hasGroups
    if (
      (maximumPasses !== frame.passCount || selectedGroups) &&
      groupedAlpha &&
      !preparedLowFrequency
    )
      throw unsupportedOperation('JPEG XL selective passes require complete early alpha planes')
  }
  const { group: dcGroup, lease: dcGroupLease } = preparedLowFrequency
    ? { group: preparedLowFrequency.dcGroup, lease: borrowedLowFrequencyLease }
    : decodeJpegXlVarDctDcGroups(
        allSections,
        frame,
        lfGlobal,
        blockWidth,
        blockHeight,
        separatedSections,
        memory,
        globalSectionEnd,
        externalDcPlanes,
        groupedAlpha ? groupedAlphaPlanes : undefined,
      )
  const hfSection = separatedSections ? allSections[1 + frame.dcGroupCount] : section
  if (!hfSection) throw invalidJpegXlInput('VarDCT HF global section is missing')
  const hfGlobal = decodeJpegXlJpegHfGlobal(
    hfSection,
    {
      dcGroupCount: frame.dcGroupCount,
      groupCount: frame.groupsAcross * frame.groupsDown,
      passCount: frame.passCount,
    },
    lfGlobal,
    separatedSections ? 0 : dcGroup.endingBitPosition,
    separatedSections,
  )
  const hfGlobalLease = memory.retain(
    'jpegxl-vardct-hf-metadata',
    retainedTypedArrayBytes(hfGlobal),
  )
  if (
    separatedSections &&
    !returnDcPlanes &&
    (frame.extraChannels.length === 0 || bandAlpha) &&
    (!highDepth || range) &&
    !linearOutput &&
    frame.groupsDown > 1 &&
    (frame.alphaBitDepth === undefined || bandAlpha) &&
    frame.upsampling === 1 &&
    externalDcPlanes === undefined &&
    references.size === 0 &&
    lfGlobal.patches.length === 0 &&
    lfGlobal.splines.length === 0 &&
    lfGlobal.noiseLut === undefined
  ) {
    const pixels = yield* decodeJpegXlDct8Striped(
      allSections,
      frame,
      memory,
      lfGlobal,
      hfGlobal,
      dcGroup,
      lfGlobalLease,
      hfGlobalLease,
      dcGroupLease,
      maximumPasses,
      preparedLowFrequency,
      selectedGroups,
      range,
      bandAlpha,
    )
    alphaLease.release()
    return pixels
  }
  if (range) throw unsupportedOperation('JPEG XL band decoding requires independent striped output')
  const primaryPlanesLease = memory.retain(
    'jpegxl-vardct-primary-float32-planes',
    paddedWidth * paddedHeight * 3 * 4,
  )
  let planes = [
    new Float32Array(paddedWidth * paddedHeight),
    new Float32Array(paddedWidth * paddedHeight),
    new Float32Array(paddedWidth * paddedHeight),
  ] as const
  const scratch = prepareTransformScratch(dcGroup.strategies, memory)
  const transformScratchLease = scratch.lease
  const blockCoefficients = scratch.coefficients
  const transformIntermediate = scratch.intermediate
  const dcSamples = scratch.dc
  const dcFrequencyScratch = scratch.frequencies
  const activeVerticalScratch = scratch.activeVertical
  const inverseGlobalScale = 65_536 / lfGlobal.globalScale
  const channelMultipliers = [
    (1 / 1.25) ** (frame.xQuantizationScale - 2),
    1,
    (1 / 1.25) ** (frame.bQuantizationScale - 2),
  ] as const
  const { planes: dcPlanes, lease: renderDcLease } = preparedLowFrequency
    ? { planes: preparedLowFrequency.dcPlanes, lease: undefined }
    : prepareRenderDcPlanes(frame, lfGlobal, dcGroup, memory, externalDcPlanes)

  const alphaPassMinimum = new Int8Array(frame.passCount),
    alphaPassMaximum = new Int8Array(frame.passCount)
  alphaPassMinimum.fill(3)
  alphaPassMaximum.fill(-1)
  for (let shift = 0; shift < 3; shift++) {
    const pass = jpegXlExtraChannelPass(frame, shift)
    if (pass === undefined) continue
    alphaPassMinimum[pass] = Math.min(alphaPassMinimum[pass] ?? 3, shift)
    alphaPassMaximum[pass] = Math.max(alphaPassMaximum[pass] ?? -1, shift)
  }
  const groupCount = frame.groupsAcross * frame.groupsDown
  const groupBlockDimension = frame.groupDimension / 8
  for (let groupId = 0; groupId < groupCount; groupId += 1) {
    if (selectedGroups && !selectedGroups.has(groupId)) continue
    const groupBlockX = (groupId % frame.groupsAcross) * groupBlockDimension
    const groupBlockY = Math.floor(groupId / frame.groupsAcross) * groupBlockDimension
    const groupBlockWidth = Math.min(groupBlockDimension, blockWidth - groupBlockX)
    const groupBlockHeight = Math.min(groupBlockDimension, blockHeight - groupBlockY)
    let acGroup: JpegXlJpegAcGroup | undefined
    let acGroupLease: JpegXlVarDctMemoryLease | undefined
    for (let passIndex = 0; passIndex < maximumPasses; passIndex += 1) {
      const pass = hfGlobal.passes[passIndex]
      const acSection = separatedSections
        ? allSections[2 + frame.dcGroupCount + passIndex * groupCount + groupId]
        : section
      if (!pass || !acSection) throw invalidJpegXlInput('VarDCT pass group is missing')
      const decoded = decodeJpegXlJpegAcGroup(
        acSection,
        {
          blockX: groupBlockX,
          blockY: groupBlockY,
          blockWidth: groupBlockWidth,
          blockHeight: groupBlockHeight,
          chromaSubsampling: frame.chromaSubsampling,
          histogramCount: hfGlobal.histogramCount,
          colorTransform: 'none',
        },
        lfGlobal,
        pass,
        dcGroup,
        separatedSections ? 0 : hfGlobal.endingBitPosition,
        separatedSections && !groupedAlpha,
        false,
        frame.passShifts[passIndex] ?? 0,
      )
      if (
        groupedAlpha &&
        !preparedLowFrequency?.decodedExtraGroups.has(
          2 + frame.dcGroupCount + passIndex * groupCount + groupId,
        )
      ) {
        if (!groupedAlphaPlanes) throw invalidJpegXlInput('grouped alpha state is missing')
        groupedAlphaPlanes.decodeGroup(
          acSection,
          decoded.endingBitPosition,
          1 + 3 * frame.dcGroupCount + 17 + passIndex * groupCount + groupId,
          groupBlockX * 8,
          groupBlockY * 8,
          frame.groupDimension,
          alphaPassMinimum[passIndex] ?? 0,
          alphaPassMaximum[passIndex] ?? 2,
        )
      }
      const decodedLease = memory.retain(
        groupCount === 1
          ? `jpegxl-vardct-coefficients-pass-${passIndex}`
          : `jpegxl-vardct-coefficients-group-${groupId}-pass-${passIndex}`,
        decoded.retainedBytes,
      )
      if (acGroup) {
        mergeProgressiveAcGroup(acGroup, decoded)
        decodedLease.release()
      } else {
        acGroup = decoded
        acGroupLease = decodedLease
      }
    }
    if (!acGroup) throw invalidJpegXlInput('VarDCT AC group is missing')
    for (let blockY = groupBlockY; blockY < groupBlockY + groupBlockHeight; blockY += 1) {
      for (let blockX = groupBlockX; blockX < groupBlockX + groupBlockWidth; blockX += 1) {
        const blockIndex = blockY * blockWidth + blockX
        const strategy = dcGroup.strategies[blockIndex]
        const firstBlock = dcGroup.strategyFirstBlocks[blockIndex]
        const quantization = dcGroup.quantization[blockIndex]
        const quantizationTable =
          strategy === undefined ? undefined : strategyQuantizationTable[strategy]
        const dequantizationForStrategy =
          quantizationTable === undefined
            ? undefined
            : (hfGlobal.quantizationTables[quantizationTable] ??
              scratch.dequantization.get(strategy ?? -1))
        if (
          strategy === undefined ||
          firstBlock === undefined ||
          quantization === undefined ||
          quantization < 1
        ) {
          throw invalidJpegXlInput('VarDCT block quantization is invalid')
        }
        if (firstBlock === 0) continue
        if (!supportsJpegXlVarDctStrategy(strategy) || !dequantizationForStrategy) {
          throw unsupportedOperation(
            `Common VarDCT transform strategy ${strategy} is not supported yet`,
          )
        }
        const localBlockIndex = (blockY - groupBlockY) * groupBlockWidth + (blockX - groupBlockX)
        const coefficientOffset = acGroup.vardctCoefficientOffsets[localBlockIndex]
        if (coefficientOffset === undefined || coefficientOffset < 0) {
          throw invalidJpegXlInput('VarDCT coefficient block is missing')
        }
        const strategyBlockWidth = jpegXlVarDctStrategyBlockWidths[strategy] ?? 0
        const strategyBlockHeight = jpegXlVarDctStrategyBlockHeights[strategy] ?? 0
        const coveredBlocks = strategyBlockWidth * strategyBlockHeight
        const coefficientCount = coveredBlocks * 64
        for (let channel = 0; channel < 3; channel += 1) {
          const coefficients = acGroup.vardctCoefficientArenas[channel]
          const dc = dcPlanes[channel]
          const dequantization = dequantizationForStrategy[channel]
          const values = blockCoefficients[channel]
          const channelDc = dcSamples[channel]
          if (!coefficients || !dc || !dequantization || !values || !channelDc) {
            throw invalidJpegXlInput('VarDCT channel data is missing')
          }
          values.fill(0, 0, coefficientCount)
          for (let localY = 0; localY < strategyBlockHeight; localY += 1) {
            for (let localX = 0; localX < strategyBlockWidth; localX += 1) {
              const value = dc[(blockY + localY) * blockWidth + blockX + localX]
              if (value === undefined) throw invalidJpegXlInput('VarDCT DC coefficient is missing')
              channelDc[localY * strategyBlockWidth + localX] = value
            }
          }
          const coefficientScale =
            (inverseGlobalScale * (channelMultipliers[channel] ?? 1)) / quantization
          for (let position = 0; position < coefficientCount; position += 1) {
            const coefficient = coefficients[coefficientOffset + position] ?? 0
            if (coefficient !== 0) {
              values[position] =
                adjustQuantizationBias(
                  coefficient,
                  channel,
                  frame.opsinInverse?.quantizationBiases,
                ) *
                coefficientScale *
                (dequantization[position] ?? 1)
            }
          }
        }

        restoreColorCorrelation(
          blockCoefficients,
          coefficientCount,
          lfGlobal.colorCorrelation,
          dcGroup,
          blockWidth,
          blockX,
          blockY,
        )
        for (let channel = 0; channel < 3; channel += 1) {
          const values = blockCoefficients[channel]
          const channelDc = dcSamples[channel]
          const plane = planes[channel]
          if (!values || !channelDc || !plane) {
            throw invalidJpegXlInput('VarDCT render plane is missing')
          }
          populateLowestFrequencies(
            values,
            channelDc,
            strategyBlockWidth,
            strategyBlockHeight,
            dcFrequencyScratch,
          )
          if (strategy === 0) {
            inverseDct8Native(
              values,
              transformIntermediate,
              plane,
              paddedWidth,
              blockX * 8,
              blockY * 8,
              activeVerticalScratch,
            )
          } else if (strategy === 1) {
            inverseHornuss(
              values,
              transformIntermediate,
              plane,
              paddedWidth,
              blockX * 8,
              blockY * 8,
            )
          } else if (strategy === 2) {
            inverseDct2TopBlock(
              values,
              transformIntermediate,
              plane,
              paddedWidth,
              blockX * 8,
              blockY * 8,
            )
          } else if (strategy === 3) {
            inverseDct4x4(
              values,
              dcFrequencyScratch,
              transformIntermediate,
              plane,
              paddedWidth,
              blockX * 8,
              blockY * 8,
            )
          } else if ((strategy >= 4 && strategy <= 11) || (strategy >= 18 && strategy <= 26)) {
            inverseDctRectangle(
              values,
              strategyBlockWidth * 8,
              strategyBlockHeight * 8,
              transformIntermediate,
              plane,
              paddedWidth,
              blockX * 8,
              blockY * 8,
              activeVerticalScratch,
            )
          } else if (strategy === 12) {
            inverseDct4x8(values, transformIntermediate, plane, paddedWidth, blockX * 8, blockY * 8)
          } else if (strategy === 13) {
            inverseDct8x4(values, transformIntermediate, plane, paddedWidth, blockX * 8, blockY * 8)
          } else if (strategy >= 14 && strategy <= 17) {
            inverseAfv(
              values,
              strategy - 14,
              transformIntermediate,
              plane,
              paddedWidth,
              blockX * 8,
              blockY * 8,
            )
          } else {
            throw unsupportedOperation(
              `Common VarDCT transform strategy ${strategy} is not supported yet`,
            )
          }
        }
      }
    }
    acGroupLease?.release()
    yield
  }

  if (groupedAlphaPlanes) {
    nativeExtraPlanes = groupedAlphaPlanes.finish()
    if (frame.selectedAlphaChannel !== undefined) {
      alphaPlane = nativeExtraPlanes[frame.selectedAlphaChannel]
      if (!alphaPlane) throw invalidJpegXlInput('reconstructed alpha plane is missing')
    }
  }
  if (frame.gaborish) {
    const scratch = memory.retain('jpegxl-vardct-gaborish-scratch', paddedWidth * codedHeight * 4)
    applyDefaultGaborish(frame, planes, paddedWidth, codedWidth, codedHeight)
    scratch.release()
  }
  const inverseSigmas = makeEpfInverseSigmas(
    frame,
    dcGroup.quantization,
    dcGroup.sharpness,
    lfGlobal.globalScale,
  )
  if (frame.epfIterations >= 3) {
    const scratch = memory.retain(
      'jpegxl-vardct-epf-stage-0-output',
      paddedWidth * codedHeight * 3 * 4,
    )
    applyDefaultEpfStage(
      frame,
      planes,
      paddedWidth,
      codedWidth,
      codedHeight,
      blockWidth,
      inverseSigmas,
      0,
    )
    scratch.release()
  }
  if (frame.epfIterations >= 1) {
    const scratch = memory.retain(
      'jpegxl-vardct-epf-stage-1-output',
      paddedWidth * codedHeight * 3 * 4,
    )
    applyDefaultEpfStage(
      frame,
      planes,
      paddedWidth,
      codedWidth,
      codedHeight,
      blockWidth,
      inverseSigmas,
      1,
    )
    scratch.release()
  }
  if (frame.epfIterations >= 2) {
    const scratch = memory.retain(
      'jpegxl-vardct-epf-stage-2-output',
      paddedWidth * codedHeight * 3 * 4,
    )
    applyDefaultEpfStage(
      frame,
      planes,
      paddedWidth,
      codedWidth,
      codedHeight,
      blockWidth,
      inverseSigmas,
      2,
    )
    scratch.release()
  }
  const patchLease = lfGlobal.patches.length
    ? memory.retain(
        'jpegxl-patch-alpha-and-row',
        (alphaPlane ? paddedWidth * codedHeight * 24 : 0) +
          codedWidth * (3 + frame.extraChannels.length) * 8,
      )
    : undefined
  let referenceAlpha: Float64Array | undefined
  if (lfGlobal.patches.length > 0) {
    const alphaScale = 1 / jpegXlAlphaMaximum(frame)
    const alpha = alphaPlane ? new Float64Array(paddedWidth * codedHeight) : undefined
    if (alpha && alphaPlane) {
      const factor = alphaWidth === codedWidth && alphaHeight === codedHeight ? 1 : alphaUpsampling
      if (factor !== 1 && frame.upsampling !== 1)
        throw unsupportedOperation(
          'JPEG XL patch channels need compatible reconstruction resolutions',
        )
      const input = jpegXlAlphaSamples(alphaPlane, frame)
      for (let y = 0; y < codedHeight; y++)
        for (let x = 0; x < codedWidth; x++)
          alpha[y * paddedWidth + x] =
            upsampleSample(input, alphaWidth, alphaWidth, alphaHeight, x, y, factor, kernels) *
            alphaScale
      alphaWidth = codedWidth
      alphaHeight = codedHeight
      alphaUpsampling = frame.upsampling
    }
    const target = alpha ? [...planes, alpha] : planes
    for (const patch of lfGlobal.patches) {
      const reference = references.get(patch.referenceId)
      if (!reference) throw invalidJpegXlInput('patch reference is missing')
      if (
        frame.extraChannels.length > 1 &&
        (patch.blendMode >= 4 || patch.blending?.slice(1).some((blend) => blend.mode !== 0))
      )
        throw unsupportedOperation(
          'JPEG XL multiple patch extra channels require native composition',
        )
      applyJpegXlPatch(
        target,
        paddedWidth,
        reference.alpha ? [...reference.planes, reference.alpha] : reference.planes,
        reference.width,
        reference.height,
        3,
        frame.extraChannels,
        patch,
      )
      yield
    }
    if (alpha) {
      referenceAlpha = new Float64Array(codedWidth * codedHeight)
      const scaledAlpha = new Float64Array(referenceAlpha.length)
      for (let y = 0; y < codedHeight; y++)
        for (let x = 0; x < codedWidth; x++) {
          const value = alpha[y * paddedWidth + x] ?? 0
          referenceAlpha[y * codedWidth + x] = value
          scaledAlpha[y * codedWidth + x] = value / alphaScale
        }
      alphaPlane = scaledAlpha
    }
  }

  if (lfGlobal.splines.length > 0) {
    applySplines(
      planes,
      paddedWidth,
      codedWidth,
      codedHeight,
      lfGlobal.splines,
      lfGlobal.splineQuantizationAdjustment,
      lfGlobal.colorCorrelation,
    )
  }
  const expandedLease =
    frame.upsampling !== 1 && (returnDcPlanes || lfGlobal.noiseLut)
      ? memory.retain('jpegxl-upsampled-native-xyb', frame.width * frame.height * 12)
      : undefined
  if (expandedLease) {
    const expanded = [
      new Float32Array(frame.width * frame.height),
      new Float32Array(frame.width * frame.height),
      new Float32Array(frame.width * frame.height),
    ] as const
    for (let c = 0; c < 3; c++) {
      const target = expanded[c],
        source = planes[c]
      if (!target || !source) throw invalidJpegXlInput('upsampled XYB plane is missing')
      for (let y = 0; y < frame.height; y++) {
        if ((y & 63) === 0) yield
        for (let x = 0; x < frame.width; x++)
          target[y * frame.width + x] = upsampleSample(
            source,
            paddedWidth,
            codedWidth,
            codedHeight,
            x,
            y,
            frame.upsampling,
            kernels,
          )
      }
    }
    planes = expanded
    codedWidth = frame.width
    codedHeight = frame.height
    paddedWidth = frame.width
    colorUpsampling = 1
    primaryPlanesLease.release()
  }
  if (lfGlobal.noiseLut) {
    const scratch = memory.retain(
      'jpegxl-vardct-synthetic-noise-and-convolution',
      codedWidth * codedHeight * 4 * 4,
    )
    applyNoise(
      frame,
      planes,
      paddedWidth,
      codedWidth,
      codedHeight,
      lfGlobal.noiseLut,
      lfGlobal.colorCorrelation,
    )
    scratch.release()
  }

  if (returnDcPlanes) {
    const referenceAlphaLease = alphaPlane
      ? memory.retain(
          'jpegxl-reference-alpha-reconstruction',
          codedWidth * codedHeight * 8 + alphaPlane.byteLength,
        )
      : undefined
    if (alphaPlane) {
      const input = jpegXlAlphaSamples(alphaPlane, frame)
      const scale = 1 / jpegXlAlphaMaximum(frame)
      referenceAlpha = new Float64Array(codedWidth * codedHeight)
      for (let y = 0; y < codedHeight; y++) {
        if ((y & 63) === 0) yield
        for (let x = 0; x < codedWidth; x++)
          referenceAlpha[y * codedWidth + x] =
            upsampleSample(
              input,
              alphaWidth,
              alphaWidth,
              alphaHeight,
              x,
              y,
              alphaUpsampling,
              kernels,
            ) * scale
      }
    }
    const nativeOutputLease = memory.retain(
      'jpegxl-native-xyb-output',
      (referenceAlpha?.byteLength ?? 0) +
        codedWidth * codedHeight * 24 +
        (nativeExtraPlanes?.reduce((sum, plane) => sum + plane.byteLength, 0) ?? 0),
    )
    const copied = planes.map((plane) => {
      const output = new Float64Array(codedWidth * codedHeight)
      for (let y = 0; y < codedHeight; y += 1) {
        for (let x = 0; x < codedWidth; x += 1) {
          output[y * codedWidth + x] = plane[y * paddedWidth + x] ?? 0
        }
      }
      return output
    })
    const first = copied[0]
    const second = copied[1]
    const third = copied[2]
    if (!first || !second || !third) throw invalidJpegXlInput('VarDCT DC frame plane is missing')
    const dcPlanes = Object.freeze([first, second, third] as const)
    primaryPlanesLease.release()
    transformScratchLease.release()
    renderDcLease?.release()
    hfGlobalLease.release()
    dcGroupLease.release()
    lfGlobalLease.release()
    alphaLease.release()
    patchLease?.release()
    expandedLease?.release()
    referenceAlphaLease?.release()
    return Object.freeze({
      width: codedWidth,
      height: codedHeight,
      format: 'rgb8',
      data: new Uint8Array(),
      dcPlanes,
      ...(nativeExtraPlanes ? { nativeExtraPlanes } : {}),
      ...(referenceAlpha ? { referenceAlpha } : {}),
      managedPeakBytes: memory.peakBytes,
      release: (): void => {
        nativeOutputLease.release()
      },
    })
  }

  const format = linearOutput
    ? outputChannels === 4
      ? 'rgbaf32'
      : 'rgbf32'
    : frame.alphaBitDepth !== undefined
      ? highDepth
        ? 'rgba16'
        : 'rgba8'
      : frame.colorChannels === 1
        ? highDepth
          ? 'gray16'
          : 'gray8'
        : highDepth
          ? 'rgb16'
          : 'rgb8'
  const outputLease = memory.retain(
    'jpegxl-vardct-output-pixels',
    frame.width * frame.height * outputChannels * bytesPerSample,
  )
  const output = new Uint8Array(frame.width * frame.height * outputChannels * bytesPerSample)
  if (highDepth || linearOutput) {
    const view = new DataView(output.buffer)
    const maximum = 2 ** frame.bitDepth - 1
    const linearScale =
      frame.colorSemanticsTransfer.kind === 'pq' || frame.colorSemanticsTransfer.kind === 'hlg'
        ? 255 / 203
        : 1
    const alphaMaximum = jpegXlAlphaMaximum(frame)
    const alphaFloat = alphaPlane === undefined ? undefined : jpegXlAlphaSamples(alphaPlane, frame)
    for (let y = 0; y < frame.height; y += 1) {
      for (let x = 0; x < frame.width; x += 1) {
        const index = y * paddedWidth + x
        const opsinX =
          colorUpsampling === 1
            ? (planes[0][index] ?? 0)
            : upsampleSample(
                planes[0],
                paddedWidth,
                codedWidth,
                codedHeight,
                x,
                y,
                colorUpsampling,
                kernels,
              )
        const opsinY =
          colorUpsampling === 1
            ? (planes[1][index] ?? 0)
            : upsampleSample(
                planes[1],
                paddedWidth,
                codedWidth,
                codedHeight,
                x,
                y,
                colorUpsampling,
                kernels,
              )
        const opsinB =
          colorUpsampling === 1
            ? (planes[2][index] ?? 0)
            : upsampleSample(
                planes[2],
                paddedWidth,
                codedWidth,
                codedHeight,
                x,
                y,
                colorUpsampling,
                kernels,
              )
        const gammaRed = opsinY + opsinX + (opsin.roots[0] ?? 0)
        const gammaGreen = opsinY - opsinX + (opsin.roots[1] ?? 0)
        const gammaBlue = opsinB + (opsin.roots[2] ?? 0)
        const mixedRed = gammaRed ** 3 + (opsin.biases[0] ?? 0)
        const mixedGreen = gammaGreen ** 3 + (opsin.biases[1] ?? 0)
        const mixedBlue = gammaBlue ** 3 + (opsin.biases[2] ?? 0)
        const offset = (y * frame.width + x) * outputChannels * bytesPerSample
        for (let channel = 0; channel < (outputChannels === 1 ? 1 : 3); channel += 1) {
          const linear =
            (opsin.matrix[channel * 3] ?? 0) * mixedRed +
            (opsin.matrix[channel * 3 + 1] ?? 0) * mixedGreen +
            (opsin.matrix[channel * 3 + 2] ?? 0) * mixedBlue
          if (linearOutput) view.setFloat32(offset + channel * 4, linear * linearScale, false)
          else view.setUint16(offset + channel * 2, wideSrgbSample(linear, maximum), false)
        }
        if (alphaFloat) {
          const alpha = upsampleSample(
            alphaFloat,
            alphaWidth,
            alphaWidth,
            alphaHeight,
            x,
            y,
            alphaUpsampling,
            kernels,
          )
          if (linearOutput) view.setFloat32(offset + 12, alpha / alphaMaximum, false)
          else
            view.setUint16(
              offset + 6,
              Math.max(0, Math.min(alphaMaximum, Math.round(alpha))),
              false,
            )
        }
      }
    }
  } else if ((format === 'gray8' || format === 'rgb8') && colorUpsampling === 1) {
    const channels = format === 'gray8' ? 1 : 3
    for (let y = 0; y < frame.height; y += 1) {
      writeSrgbRow(
        planes,
        y * paddedWidth,
        output,
        y * frame.width * channels,
        frame.width,
        channels,
        opsin,
      )
    }
  } else if (format === 'gray8') {
    const rgb = new Uint8Array(3)
    for (let y = 0; y < frame.height; y += 1) {
      for (let x = 0; x < frame.width; x += 1) {
        writeRgb(
          rgb,
          0,
          upsampleSample(
            planes[0],
            paddedWidth,
            codedWidth,
            codedHeight,
            x,
            y,
            colorUpsampling,
            kernels,
          ),
          upsampleSample(
            planes[1],
            paddedWidth,
            codedWidth,
            codedHeight,
            x,
            y,
            colorUpsampling,
            kernels,
          ),
          upsampleSample(
            planes[2],
            paddedWidth,
            codedWidth,
            codedHeight,
            x,
            y,
            colorUpsampling,
            kernels,
          ),
          opsin,
        )
        output[y * frame.width + x] = rgb[0] ?? 0
      }
    }
  } else if (format === 'rgb8') {
    for (let y = 0; y < frame.height; y += 1) {
      let outputIndex = y * frame.width * 3
      for (let x = 0; x < frame.width; x += 1) {
        writeRgb(
          output,
          outputIndex,
          upsampleSample(
            planes[0],
            paddedWidth,
            codedWidth,
            codedHeight,
            x,
            y,
            colorUpsampling,
            kernels,
          ),
          upsampleSample(
            planes[1],
            paddedWidth,
            codedWidth,
            codedHeight,
            x,
            y,
            colorUpsampling,
            kernels,
          ),
          upsampleSample(
            planes[2],
            paddedWidth,
            codedWidth,
            codedHeight,
            x,
            y,
            colorUpsampling,
            kernels,
          ),
          opsin,
        )
        outputIndex += 3
      }
    }
  } else if (colorUpsampling === 1 && alphaUpsampling === 1) {
    if (!alphaPlane) throw invalidJpegXlInput('VarDCT alpha plane is missing')
    for (let y = 0; y < frame.height; y += 1) {
      let outputIndex = y * frame.width * 4
      let planeIndex = y * paddedWidth
      let alphaIndex = y * codedWidth
      for (let x = 0; x < frame.width; x += 1) {
        writeRgb(
          output,
          outputIndex,
          planes[0][planeIndex] ?? 0,
          planes[1][planeIndex] ?? 0,
          planes[2][planeIndex] ?? 0,
          opsin,
        )
        output[outputIndex + 3] = Math.max(0, Math.min(255, alphaPlane[alphaIndex] ?? 0))
        outputIndex += 4
        planeIndex += 1
        alphaIndex += 1
      }
    }
  } else {
    if (!alphaPlane) throw invalidJpegXlInput('VarDCT alpha plane is missing')
    const alphaFloat = jpegXlAlphaSamples(alphaPlane, frame)
    for (let y = 0; y < frame.height; y += 1) {
      let outputIndex = y * frame.width * 4
      for (let x = 0; x < frame.width; x += 1) {
        writeRgb(
          output,
          outputIndex,
          upsampleSample(
            planes[0],
            paddedWidth,
            codedWidth,
            codedHeight,
            x,
            y,
            colorUpsampling,
            kernels,
          ),
          upsampleSample(
            planes[1],
            paddedWidth,
            codedWidth,
            codedHeight,
            x,
            y,
            colorUpsampling,
            kernels,
          ),
          upsampleSample(
            planes[2],
            paddedWidth,
            codedWidth,
            codedHeight,
            x,
            y,
            colorUpsampling,
            kernels,
          ),
          opsin,
        )
        output[outputIndex + 3] = Math.max(
          0,
          Math.min(
            255,
            Math.round(
              upsampleSample(
                alphaFloat,
                alphaWidth,
                alphaWidth,
                alphaHeight,
                x,
                y,
                alphaUpsampling,
                kernels,
              ),
            ),
          ),
        )
        outputIndex += 4
      }
    }
  }
  primaryPlanesLease.release()
  transformScratchLease.release()
  renderDcLease?.release()
  hfGlobalLease.release()
  dcGroupLease.release()
  lfGlobalLease.release()
  alphaLease.release()
  patchLease?.release()
  expandedLease?.release()
  return Object.freeze({
    width: frame.width,
    height: frame.height,
    format,
    data: output,
    managedPeakBytes: memory.peakBytes,
    release: outputLease.release,
  })
}

const finishJpegXlSteps = (
  steps: Generator<void, JpegXlVarDctPixels | undefined>,
  memory: JpegXlVarDctMemoryLedger,
): JpegXlVarDctPixels => {
  const rollback = memory.checkpoint()
  try {
    let step = steps.next()
    while (!step.done) step = steps.next()
    if (!step.value) throw invalidJpegXlInput('reconstruction ended without pixels')
    return step.value
  } catch (error) {
    rollback()
    throw error
  }
}

const finishJpegXlStepsCancellable = async (
  signal: AbortSignal | undefined,
  steps: Generator<void, JpegXlVarDctPixels | undefined>,
  memory: JpegXlVarDctMemoryLedger,
): Promise<JpegXlVarDctPixels> => {
  if (!signal) return finishJpegXlSteps(steps, memory)
  throwIfAborted(signal)
  const rollback = memory.checkpoint()
  let completed = false
  let deadline = performance.now() + 8
  try {
    for (;;) {
      throwIfAborted(signal)
      const step = steps.next()
      if (step.done) {
        if (!step.value) throw invalidJpegXlInput('reconstruction ended without pixels')
        completed = true
        return step.value
      }
      if (performance.now() >= deadline) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        deadline = performance.now() + 8
      }
    }
  } finally {
    if (!completed) {
      try {
        steps.return(undefined)
      } finally {
        rollback()
      }
    }
  }
}

/** Run the same reconstruction kernel synchronously for callers without cancellation. */
export const decodeJpegXlDct8Section = (
  ...parameters: Parameters<typeof decodeJpegXlDct8Steps>
): JpegXlVarDctPixels => finishJpegXlSteps(decodeJpegXlDct8Steps(...parameters), parameters[3])

/** Let timer and browser message tasks run between coefficient groups. */
export const decodeJpegXlDct8SectionCancellable = async (
  signal: AbortSignal | undefined,
  ...parameters: Parameters<typeof decodeJpegXlDct8Steps>
): Promise<JpegXlVarDctPixels> =>
  finishJpegXlStepsCancellable(signal, decodeJpegXlDct8Steps(...parameters), parameters[3])

export const renderJpegXlVarDctLowFrequency = (
  ...parameters: Parameters<typeof renderJpegXlVarDctLowFrequencySteps>
): JpegXlVarDctPixels =>
  finishJpegXlSteps(renderJpegXlVarDctLowFrequencySteps(...parameters), parameters[0].memory)

export const renderJpegXlVarDctLowFrequencyCancellable = async (
  signal: AbortSignal | undefined,
  ...parameters: Parameters<typeof renderJpegXlVarDctLowFrequencySteps>
): Promise<JpegXlVarDctPixels> =>
  finishJpegXlStepsCancellable(
    signal,
    renderJpegXlVarDctLowFrequencySteps(...parameters),
    parameters[0].memory,
  )

/** JPEG XL extends the sRGB transfer curve symmetrically outside its nominal gamut. */
export const jpegXlLinearToSrgb = (value: number): number =>
  value < 0 ? -linearToSrgb(-value) : linearToSrgb(value)

export const convertJpegXlNativeXybPlanesToLinear = (
  planes:
    | readonly [Float64Array, Float64Array, Float64Array]
    | readonly [Float32Array, Float32Array, Float32Array],
  custom: JpegXlFrameStructure['opsinInverse'],
  signal?: AbortSignal,
  intensity = 255,
): readonly [Float64Array, Float64Array, Float64Array] => {
  const opsin = resolveOpsin(custom, intensity)
  const output = [
    new Float64Array(planes[0].length),
    new Float64Array(planes[0].length),
    new Float64Array(planes[0].length),
  ] as const
  for (let i = 0; i < planes[0].length; i++) {
    if ((i & 65535) === 0) throwIfAborted(signal)
    const x = planes[0][i] ?? 0,
      y = planes[1][i] ?? 0,
      b = planes[2][i] ?? 0
    const rGamma = y + x + (opsin.roots[0] ?? 0),
      gGamma = y - x + (opsin.roots[1] ?? 0),
      bGamma = b + (opsin.roots[2] ?? 0)
    const rMix = rGamma ** 3 + (opsin.biases[0] ?? 0),
      gMix = gGamma ** 3 + (opsin.biases[1] ?? 0),
      bMix = bGamma ** 3 + (opsin.biases[2] ?? 0)
    output[0][i] =
      (opsin.matrix[0] ?? 0) * rMix + (opsin.matrix[1] ?? 0) * gMix + (opsin.matrix[2] ?? 0) * bMix
    output[1][i] =
      (opsin.matrix[3] ?? 0) * rMix + (opsin.matrix[4] ?? 0) * gMix + (opsin.matrix[5] ?? 0) * bMix
    output[2][i] =
      (opsin.matrix[6] ?? 0) * rMix + (opsin.matrix[7] ?? 0) * gMix + (opsin.matrix[8] ?? 0) * bMix
  }
  return output
}

export const convertJpegXlNativeXybPlanes = (
  planes: readonly [Float64Array, Float64Array, Float64Array],
  custom: JpegXlFrameStructure['opsinInverse'],
  signal?: AbortSignal,
  intensity = 255,
): readonly [Float64Array, Float64Array, Float64Array] => {
  const opsin = resolveOpsin(custom, intensity)
  const output = [
    new Float64Array(planes[0].length),
    new Float64Array(planes[0].length),
    new Float64Array(planes[0].length),
  ] as const
  for (let i = 0; i < planes[0].length; i++) {
    if ((i & 65535) === 0) throwIfAborted(signal)
    const x = planes[0][i] ?? 0,
      y = planes[1][i] ?? 0,
      b = planes[2][i] ?? 0
    const rGamma = y + x + (opsin.roots[0] ?? 0),
      gGamma = y - x + (opsin.roots[1] ?? 0),
      bGamma = b + (opsin.roots[2] ?? 0)
    const rMix = rGamma ** 3 + (opsin.biases[0] ?? 0),
      gMix = gGamma ** 3 + (opsin.biases[1] ?? 0),
      bMix = bGamma ** 3 + (opsin.biases[2] ?? 0)
    output[0][i] = jpegXlLinearToSrgb(
      (opsin.matrix[0] ?? 0) * rMix + (opsin.matrix[1] ?? 0) * gMix + (opsin.matrix[2] ?? 0) * bMix,
    )
    output[1][i] = jpegXlLinearToSrgb(
      (opsin.matrix[3] ?? 0) * rMix + (opsin.matrix[4] ?? 0) * gMix + (opsin.matrix[5] ?? 0) * bMix,
    )
    output[2][i] = jpegXlLinearToSrgb(
      (opsin.matrix[6] ?? 0) * rMix + (opsin.matrix[7] ?? 0) * gMix + (opsin.matrix[8] ?? 0) * bMix,
    )
  }
  return output
}

/** Modular RGB and gray filtering uses the same reconstruction filters as VarDCT. */
export const filterJpegXlModularPlanes = (
  input: readonly Float64Array[],
  frame: Readonly<JpegXlFrameStructure>,
  signal?: AbortSignal,
): void => {
  const width = frame.codedWidth,
    height = frame.codedHeight
  const first = input[0]
  if (!first) throw invalidJpegXlInput('Modular filter input is missing')
  const green = frame.colorChannels === 1 ? first : input[1]
  const blue = frame.colorChannels === 1 ? first : input[2]
  if (!green || !blue) throw invalidJpegXlInput('Modular filter color planes are missing')
  const planes = [
    Float32Array.from(first),
    Float32Array.from(green),
    Float32Array.from(blue),
  ] as const
  const scratch = new Float32Array(width * height)
  throwIfAborted(signal)
  if (frame.gaborish) applyDefaultGaborish(frame, planes, width, width, height, scratch)
  if (frame.epfIterations > 0) {
    const blockWidth = Math.ceil(width / 8)
    const inverseSigmas = new Float64Array(blockWidth * Math.ceil(height / 8))
    inverseSigmas.fill(-1.17157287525381 / (frame.modularEpfSigma ?? 1))
    const output = [
      new Float32Array(width * height),
      new Float32Array(width * height),
      new Float32Array(width * height),
    ] as const
    const differences = [scratch, new Float32Array(width * height)] as const
    for (const stage of [0, 1, 2] as const) {
      if (stage === 0 ? frame.epfIterations < 3 : stage === 2 && frame.epfIterations < 2) continue
      throwIfAborted(signal)
      applyDefaultEpfStage(
        frame,
        planes,
        width,
        width,
        height,
        blockWidth,
        inverseSigmas,
        stage,
        0,
        output,
        differences,
      )
    }
  }
  for (let c = 0; c < frame.colorChannels; c++) input[c]?.set(planes[c] ?? first)
}

/** Native Modular XYB reconstruction shares the VarDCT inverse opsin color constants. */
export const convertJpegXlModularXybPlanes = (
  encoded: readonly Int32Array[],
  quantization: readonly [number, number, number],
  signal?: AbortSignal,
  custom?: JpegXlFrameStructure['opsinInverse'],
): readonly Float64Array[] => {
  const opsin = resolveOpsin(custom)
  const yPlane = encoded[0],
    xPlane = encoded[1],
    bPlane = encoded[2]
  if (
    !yPlane ||
    !xPlane ||
    !bPlane ||
    yPlane.length !== xPlane.length ||
    yPlane.length !== bPlane.length
  )
    throw invalidJpegXlInput('Modular XYB planes have inconsistent dimensions')
  const red = new Float64Array(yPlane.length),
    green = new Float64Array(yPlane.length),
    blue = new Float64Array(yPlane.length)
  for (let i = 0; i < yPlane.length; i++) {
    if ((i & 65535) === 0) throwIfAborted(signal)
    const y = (yPlane[i] ?? 0) * quantization[1]
    const x = (xPlane[i] ?? 0) * quantization[0]
    const b = ((bPlane[i] ?? 0) + (yPlane[i] ?? 0)) * quantization[2]
    const rGamma = y + x + (opsin.roots[0] ?? 0),
      gGamma = y - x + (opsin.roots[1] ?? 0),
      bGamma = b + (opsin.roots[2] ?? 0)
    const rMix = rGamma * rGamma * rGamma + (opsin.biases[0] ?? 0)
    const gMix = gGamma * gGamma * gGamma + (opsin.biases[1] ?? 0)
    const bMix = bGamma * bGamma * bGamma + (opsin.biases[2] ?? 0)
    red[i] = jpegXlLinearToSrgb(
      (opsin.matrix[0] ?? 0) * rMix + (opsin.matrix[1] ?? 0) * gMix + (opsin.matrix[2] ?? 0) * bMix,
    )
    green[i] = jpegXlLinearToSrgb(
      (opsin.matrix[3] ?? 0) * rMix + (opsin.matrix[4] ?? 0) * gMix + (opsin.matrix[5] ?? 0) * bMix,
    )
    blue[i] = jpegXlLinearToSrgb(
      (opsin.matrix[6] ?? 0) * rMix + (opsin.matrix[7] ?? 0) * gMix + (opsin.matrix[8] ?? 0) * bMix,
    )
  }
  return [red, green, blue]
}

/** Reconstruct one normalized native plane with the image's signaled upsampling kernel. */
export const upsampleJpegXlNativePlane = (
  plane: Float64Array,
  width: number,
  height: number,
  factor: number,
  outputWidth: number,
  outputHeight: number,
  frame: Readonly<JpegXlFrameStructure>,
  signal?: AbortSignal,
): Float64Array => {
  if (factor !== 1 && factor !== 2 && factor !== 4 && factor !== 8)
    throw invalidJpegXlInput('native upsampling factor is invalid')
  if (factor === 1) return plane
  const input = Float32Array.from(plane)
  const output = new Float64Array(outputWidth * outputHeight)
  const kernels = frameUpsamplingKernels(frame)
  for (let y = 0; y < outputHeight; y++) {
    throwIfAborted(signal)
    for (let x = 0; x < outputWidth; x++)
      output[y * outputWidth + x] = upsampleSample(
        input,
        width,
        width,
        height,
        x,
        y,
        factor,
        kernels,
      )
  }
  return output
}

/** Modular global data uses the default color correlation. Apply features in reconstruction order. */
export const applyJpegXlModularFeatures = (
  planes: readonly Float64Array[],
  frame: Readonly<JpegXlFrameStructure>,
  features: Readonly<import('./jpegxl-frame-features.ts').JpegXlFrameFeatures> | undefined,
  stage: 'splines' | 'noise',
  signal?: AbortSignal,
): void => {
  if (!features || (stage === 'splines' ? features.splines.length === 0 : !features.noiseLut))
    return
  const first = planes[0],
    second = planes[1],
    third = planes[2]
  if (!first || !second || !third)
    throw invalidJpegXlInput('synthetic features require three color planes')
  throwIfAborted(signal)
  const color = [
    Float32Array.from(first),
    Float32Array.from(second),
    Float32Array.from(third),
  ] as const
  const correlation = {
    colorFactor: 84,
    baseCorrelationX: 0,
    baseCorrelationB: 1,
    yToXDc: 0,
    yToBDc: 0,
  }
  if (stage === 'splines')
    applySplines(
      color,
      frame.codedWidth,
      frame.codedWidth,
      frame.codedHeight,
      features.splines,
      features.splineQuantizationAdjustment,
      correlation,
    )
  else if (features.noiseLut)
    applyNoise(
      frame,
      color,
      frame.frameWidth,
      frame.frameWidth,
      frame.frameHeight,
      features.noiseLut,
      correlation,
    )
  first.set(color[0])
  second.set(color[1])
  third.set(color[2])
  throwIfAborted(signal)
}
