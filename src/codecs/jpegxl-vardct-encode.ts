import type { EncodeRequest } from '../codec.ts'
import type { PixelColorSemantics } from '../color.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import { defaultImageLimits, type ImageLimits, validateImageDimensions } from '../limits.ts'
import { createStructuredRgbMatrix, nclxToLinear, nclxToLinearSrgbMatrix } from './icc.ts'
import {
  allocateJpegXlArray,
  JpegXlEncoderMemory,
  jpegXlPartsByteLength,
  withJpegXlMemory,
  withJpegXlMemoryAsync,
} from './jpegxl-encoder-memory.ts'
import {
  invalidJpegXlInput,
  isJpegXlLimitExceeded,
  rethrowJpegXlNonLimitError,
} from './jpegxl-errors.ts'
import {
  encodeVarDctCoefficientSections,
  encodeVarDctCoefficientSectionsAsync,
  estimateJpegXlForwardAcModel,
  estimateJpegXlForwardAcModelPair,
  estimateJpegXlForwardOrderBits,
  type JpegXlForwardAcModelEstimate,
  jpegXlCoefficientColorBits,
  learnJpegXlForwardCoefficientOrders,
  type VarDctCoefficientGeometry,
  type VarDctCoefficientPlane,
  varDctCodestreamParts,
} from './jpegxl-jpeg-encode.ts'
import {
  jpegXlLibjxlFrameParameters,
  jpegXlLibjxlPolicyDistance,
} from './jpegxl-libjxl-quant-field.ts'
import { rewriteJpegXlLibjxlGeometry } from './jpegxl-libjxl-strategy.ts'
import {
  encodeHybridUintPacked,
  hasOpaque8BitAlpha,
  hasSmallVisiblePalette,
  packSigned,
} from './jpegxl-modular-encode.ts'
import { tryParallelLossyGroups } from './jpegxl-parallel-lossy.ts'
import {
  type CoherentCoefficientModel,
  createCoherentCoefficientModel,
  createNaturalLargeOrder,
} from './jpegxl-vardct-coefficient-model.ts'
import {
  type JpegXlLargeAcIndices,
  type JpegXlLargeMenuInput,
  jpegXlAcTokenRate,
  prepareJpegXlLargeMenus,
} from './jpegxl-vardct-large-menu.ts'
import {
  createJpegXlLargeSelector,
  fillJpegXlLargeSourceWeights,
  type JpegXlLargeSelection,
  type JpegXlLargeSelector,
} from './jpegxl-vardct-large-select.ts'
import { forwardJpegXlDct32, forwardJpegXlRectangle32 } from './jpegxl-vardct-large-transforms.ts'
import {
  defaultJpegXlDct4x8Dequantization,
  defaultJpegXlDct8Dequantization,
  defaultJpegXlDct16Dequantization,
  defaultJpegXlDct32Dequantization,
  defaultJpegXlHornussDequantization,
  defaultJpegXlQuantizationBiases,
  defaultJpegXlRectangle32Dequantization,
} from './jpegxl-vardct-quantization.ts'

// Uniform scores would only coarsen the image. Require source variation before
// redistributing the same six-percent rate reduction.
function hasFineAllocationVariation(scores: Float64Array): boolean {
  if (scores.length === 0) return false
  let mean = 0,
    m2 = 0
  for (let i = 0; i < scores.length; i++) {
    const score = scores[i]
    if (score === undefined || !Number.isFinite(score) || score <= 0) return false
    const value = Math.log(score + 1e-6),
      delta = value - mean
    mean += delta / (i + 1)
    m2 += delta * (value - mean)
  }
  return m2 / scores.length > (-2 * Math.log(0.94)) ** 2
}

const strategyTables = (strategy: number): readonly Float64Array[] =>
  strategy === 0
    ? defaultJpegXlDct8Dequantization
    : strategy === 1
      ? defaultJpegXlHornussDequantization
      : defaultJpegXlDct4x8Dequantization

export interface JpegXlForwardColor {
  readonly primaries: PixelColorSemantics['primaries']
  readonly transfer: PixelColorSemantics['transfer']
  readonly storageBytes?: 1 | 2
  readonly chromaticities?: PixelColorSemantics['chromaticities']
  readonly alpha?: PixelColorSemantics['alpha']
  readonly alphaBitDepth?: number
  readonly intensityTarget?: number
}
const defaultForwardMatrix = Float32Array.of(
  0.3,
  0.622,
  0.078,
  0.23,
  0.692,
  0.078,
  0.2434226894556144,
  0.20476744435558894,
  0.5518098669709147,
)

const linearSrgb = Float32Array.from({ length: 256 }, (_, value) => {
  const encoded = value / 255
  return encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4
})
const bias = 0.0037930732552754493
const biasRoot = Math.cbrt(bias)

/** Fill one XYB block from 8-bit RGB(A), caching exact conversions by RGB value. */
const fillMemoizedXybBlock = (
  pixels: Uint8Array,
  width: number,
  blockX: number,
  blockY: number,
  xPlane: Float32Array,
  yPlane: Float32Array,
  bPlane: Float32Array,
  channels: 3 | 4,
  transfer: Float32Array,
  matrix: Float32Array,
  keys: Uint32Array,
  xs: Float32Array,
  ys: Float32Array,
  bs: Float32Array,
): void => {
  const m0 = matrix[0] ?? 0,
    m1 = matrix[1] ?? 0,
    m2 = matrix[2] ?? 0,
    m3 = matrix[3] ?? 0,
    m4 = matrix[4] ?? 0,
    m5 = matrix[5] ?? 0,
    m6 = matrix[6] ?? 0,
    m7 = matrix[7] ?? 0,
    m8 = matrix[8] ?? 0
  for (let y = 0; y < 8; y++) {
    let offset = ((blockY * 8 + y) * width + blockX * 8) * channels
    for (let x = 0; x < 8; x++, offset += channels) {
      const r = pixels[offset] ?? 0
      const g = pixels[offset + 1] ?? 0
      const b = pixels[offset + 2] ?? 0
      const key = (r << 16) | (g << 8) | b
      const slot = ((r * 73856093) ^ (g * 19349663) ^ (b * 83492791)) & (keys.length - 1)
      if (keys[slot] !== key + 1) {
        const red = transfer[r] ?? 0
        const green = transfer[g] ?? 0
        const blue = transfer[b] ?? 0
        const mixedRed = Math.cbrt(m0 * red + m1 * green + m2 * blue + bias) - biasRoot
        const mixedGreen = Math.cbrt(m3 * red + m4 * green + m5 * blue + bias) - biasRoot
        const mixedBlue = Math.cbrt(m6 * red + m7 * green + m8 * blue + bias) - biasRoot
        xs[slot] = (mixedRed - mixedGreen) / 2
        ys[slot] = (mixedRed + mixedGreen) / 2
        bs[slot] = mixedBlue - (mixedRed + mixedGreen) / 2
        keys[slot] = key + 1
      }
      const index = y * 8 + x
      xPlane[index] = xs[slot] ?? 0
      yPlane[index] = ys[slot] ?? 0
      bPlane[index] = bs[slot] ?? 0
    }
  }
}
// The default sRGB matrix maps 8-bit RGB into [0, 1]. The extra endpoint
// covers its final floating-point rounding at white without a hot-loop clamp.
const lookupCubeRoot = (linear: number, table: Float32Array): number => {
  const scaled = linear * 16_384
  const index = scaled | 0
  const left = table[index] ?? 0
  return left + ((table[index + 1] ?? left) - left) * (scaled - index)
}

import {
  forwardJpegXlDct8,
  forwardJpegXlDct16,
  forwardJpegXlDct16Lf,
  forwardJpegXlDctHalves,
  forwardJpegXlHornuss,
} from './jpegxl-vardct-forward-transforms.ts'

export { forwardJpegXlDct8 } from './jpegxl-vardct-forward-transforms.ts'

const strategyCandidates = Uint8Array.of(1, 12, 13)
const dct16Quantizers = Uint8Array.of(4, 5, 6, 7, 8, 9, 10, 12, 16)

// The AC writer emits each coefficient through the final nonzero scan position.
// This natural scan is the starting order before its image-level order adaptation.
const naturalAcScanRank = new Uint8Array(64)
{
  let scan = 1
  for (let diagonal = 1; diagonal < 15; diagonal++) {
    for (let step = 0; step <= diagonal; step++) {
      const x = (diagonal & 1) !== 0 ? diagonal - step : step
      const y = (diagonal & 1) !== 0 ? step : diagonal - step
      if (x < 8 && y < 8) naturalAcScanRank[y * 8 + x] = scan++
    }
  }
}

// The mixed-linear matrix is the inverse of the repository decoder's default opsin matrix.
const fillXybBlock = (
  pixels: Uint8Array,
  width: number,
  height: number,
  blockX: number,
  blockY: number,
  xPlane: Float32Array,
  yPlane: Float32Array,
  bPlane: Float32Array,
  channels: 3 | 4,
  transfer: Float32Array,
  matrix: Float32Array,
): void => {
  const m0 = matrix[0] ?? 0,
    m1 = matrix[1] ?? 0,
    m2 = matrix[2] ?? 0,
    m3 = matrix[3] ?? 0,
    m4 = matrix[4] ?? 0,
    m5 = matrix[5] ?? 0,
    m6 = matrix[6] ?? 0,
    m7 = matrix[7] ?? 0,
    m8 = matrix[8] ?? 0
  for (let y = 0; y < 8; y++) {
    const row = Math.min(height - 1, blockY * 8 + y) * width
    for (let x = 0; x < 8; x++) {
      const offset = (row + Math.min(width - 1, blockX * 8 + x)) * channels
      const red = transfer[pixels[offset] ?? 0] ?? 0
      const green = transfer[pixels[offset + 1] ?? 0] ?? 0
      const blue = transfer[pixels[offset + 2] ?? 0] ?? 0
      const mixedRed = Math.cbrt(m0 * red + m1 * green + m2 * blue + bias) - biasRoot
      const mixedGreen = Math.cbrt(m3 * red + m4 * green + m5 * blue + bias) - biasRoot
      const mixedBlue = Math.cbrt(m6 * red + m7 * green + m8 * blue + bias) - biasRoot
      const index = y * 8 + x
      xPlane[index] = (mixedRed - mixedGreen) / 2
      yPlane[index] = (mixedRed + mixedGreen) / 2
      bPlane[index] = mixedBlue - (mixedRed + mixedGreen) / 2
    }
  }
}

const fillXybBlockAligned = (
  pixels: Uint8Array,
  width: number,
  blockX: number,
  blockY: number,
  xPlane: Float32Array,
  yPlane: Float32Array,
  bPlane: Float32Array,
  transfer: Float32Array,
  matrix: Float32Array,
): void => {
  const m0 = matrix[0] ?? 0,
    m1 = matrix[1] ?? 0,
    m2 = matrix[2] ?? 0,
    m3 = matrix[3] ?? 0,
    m4 = matrix[4] ?? 0,
    m5 = matrix[5] ?? 0,
    m6 = matrix[6] ?? 0,
    m7 = matrix[7] ?? 0,
    m8 = matrix[8] ?? 0
  for (let y = 0; y < 8; y++) {
    let offset = ((blockY * 8 + y) * width + blockX * 8) * 3
    for (let x = 0; x < 8; x++, offset += 3) {
      const red = transfer[pixels[offset] ?? 0] ?? 0
      const green = transfer[pixels[offset + 1] ?? 0] ?? 0
      const blue = transfer[pixels[offset + 2] ?? 0] ?? 0
      const mixedRed = Math.cbrt(m0 * red + m1 * green + m2 * blue + bias) - biasRoot
      const mixedGreen = Math.cbrt(m3 * red + m4 * green + m5 * blue + bias) - biasRoot
      const mixedBlue = Math.cbrt(m6 * red + m7 * green + m8 * blue + bias) - biasRoot
      const index = y * 8 + x
      xPlane[index] = (mixedRed - mixedGreen) / 2
      yPlane[index] = (mixedRed + mixedGreen) / 2
      bPlane[index] = mixedBlue - (mixedRed + mixedGreen) / 2
    }
  }
}

const fillXybBlockAlignedFast = (
  pixels: Uint8Array,
  width: number,
  channels: 3 | 4,
  blockX: number,
  blockY: number,
  xPlane: Float32Array,
  yPlane: Float32Array,
  bPlane: Float32Array,
  transfer: Float32Array,
  matrix: Float32Array,
  cubeRootTable: Float32Array,
): void => {
  const m0 = matrix[0] ?? 0,
    m1 = matrix[1] ?? 0,
    m2 = matrix[2] ?? 0,
    m3 = matrix[3] ?? 0,
    m4 = matrix[4] ?? 0,
    m5 = matrix[5] ?? 0,
    m6 = matrix[6] ?? 0,
    m7 = matrix[7] ?? 0,
    m8 = matrix[8] ?? 0
  for (let y = 0; y < 8; y++) {
    let offset = ((blockY * 8 + y) * width + blockX * 8) * channels
    for (let x = 0; x < 8; x++, offset += channels) {
      const red = transfer[pixels[offset] ?? 0] ?? 0
      const green = transfer[pixels[offset + 1] ?? 0] ?? 0
      const blue = transfer[pixels[offset + 2] ?? 0] ?? 0
      const mixedRed = lookupCubeRoot(m0 * red + m1 * green + m2 * blue, cubeRootTable)
      const mixedGreen = lookupCubeRoot(m3 * red + m4 * green + m5 * blue, cubeRootTable)
      const mixedBlue = lookupCubeRoot(m6 * red + m7 * green + m8 * blue, cubeRootTable)
      const index = y * 8 + x
      xPlane[index] = (mixedRed - mixedGreen) / 2
      yPlane[index] = (mixedRed + mixedGreen) / 2
      bPlane[index] = mixedBlue - (mixedRed + mixedGreen) / 2
    }
  }
}

const fillXybBlock16 = (
  pixels: Uint8Array,
  width: number,
  height: number,
  blockX: number,
  blockY: number,
  xPlane: Float32Array,
  yPlane: Float32Array,
  bPlane: Float32Array,
  channels: 3 | 4,
  transfer: Float32Array,
  matrix: Float32Array,
): void => {
  const m0 = matrix[0] ?? 0,
    m1 = matrix[1] ?? 0,
    m2 = matrix[2] ?? 0,
    m3 = matrix[3] ?? 0,
    m4 = matrix[4] ?? 0,
    m5 = matrix[5] ?? 0,
    m6 = matrix[6] ?? 0,
    m7 = matrix[7] ?? 0,
    m8 = matrix[8] ?? 0
  for (let y = 0; y < 8; y++) {
    const row = Math.min(height - 1, blockY * 8 + y) * width
    for (let x = 0; x < 8; x++) {
      const offset = (row + Math.min(width - 1, blockX * 8 + x)) * channels * 2
      const red = transfer[((pixels[offset + 0] ?? 0) << 8) | (pixels[offset + 1] ?? 0)] ?? 0
      const green = transfer[((pixels[offset + 2] ?? 0) << 8) | (pixels[offset + 3] ?? 0)] ?? 0
      const blue = transfer[((pixels[offset + 4] ?? 0) << 8) | (pixels[offset + 5] ?? 0)] ?? 0
      const mixedRed = Math.cbrt(m0 * red + m1 * green + m2 * blue + bias) - biasRoot
      const mixedGreen = Math.cbrt(m3 * red + m4 * green + m5 * blue + bias) - biasRoot
      const mixedBlue = Math.cbrt(m6 * red + m7 * green + m8 * blue + bias) - biasRoot
      const index = y * 8 + x
      xPlane[index] = (mixedRed - mixedGreen) / 2
      yPlane[index] = (mixedRed + mixedGreen) / 2
      bPlane[index] = mixedBlue - (mixedRed + mixedGreen) / 2
    }
  }
}

/** Synchronous forward path used by conformance tools; public encoding uses the async path. */
export const encodeJpegXlVarDct8 = (
  pixels: Uint8Array,
  width: number,
  height: number,
  distance: number,
  memory?: JpegXlEncoderMemory,
  channels: 1 | 3 | 4 = 3,
  effort: 1 | 3 | 5 | 7 | 9 = 3,
  imageHeader?: Uint8Array,
  sampleDepth = 8,
  progressive = false,
  color?: JpegXlForwardColor,
): readonly Uint8Array[] => {
  const owned = memory ?? new JpegXlEncoderMemory(268_435_456)
  try {
    const encode = (compressionSearch: boolean, coneSearch = false) =>
      withJpegXlMemory(owned, () => {
        const steps = prepare8(
          pixels,
          width,
          height,
          distance,
          owned,
          channels,
          effort,
          imageHeader,
          sampleDepth,
          progressive,
          color,
          undefined,
          defaultImageLimits,
          'conservative',
          compressionSearch,
          coneSearch,
        )
        let next = steps.next()
        while (!next.done) next = steps.next()
        let geometry = next.value
        // Effort 7 selects its model before writing; effort 9 retains complete comparisons.
        if (effort !== 9 && usesForwardCoefficientOrderSearch(geometry)) {
          try {
            geometry = withJpegXlMemory(owned, () => {
              const choosing = chooseForwardOrderGeometry(geometry)
              let selected = choosing.next()
              while (!selected.done) selected = choosing.next()
              return selected.value
            })
          } catch (error) {
            rethrowJpegXlNonLimitError(error)
          }
        }
        const baseline = forwardFrameParts(
          width,
          height,
          geometry,
          encodeVarDctCoefficientSections(geometry),
          {},
        )
        if (effort !== 9 || !usesForwardCoefficientOrderSearch(geometry)) return baseline
        try {
          return withJpegXlMemory(owned, () => {
            const choosing = chooseForwardOrderGeometry(geometry)
            let next = choosing.next()
            while (!next.done) next = choosing.next()
            const selectedGeometry = next.value
            if (selectedGeometry === geometry) return baseline
            const alternate = forwardFrameParts(
              width,
              height,
              selectedGeometry,
              encodeVarDctCoefficientSections(selectedGeometry),
              {},
            )
            return codestreamPartBytes(alternate) < codestreamPartBytes(baseline)
              ? alternate
              : baseline
          })
        } catch (error) {
          rethrowJpegXlNonLimitError(error)
          return baseline
        }
      })
    try {
      return withJpegXlMemory(owned, () => {
        const baseline = encode(true)
        if (effort !== 9) return baseline
        try {
          const candidate = encode(true, true)
          return codestreamPartBytes(candidate) < codestreamPartBytes(baseline)
            ? candidate
            : baseline
        } catch (error) {
          rethrowJpegXlNonLimitError(error)
          return baseline
        }
      })
    } catch (error) {
      rethrowJpegXlNonLimitError(error)
      return encode(false)
    }
  } finally {
    if (!memory) owned.close()
  }
}

export interface JpegXlForwardFrameOptions {
  readonly parallel?: EncodeRequest
  readonly reference?: boolean
  readonly patchGlobalSection?: (section: Uint8Array) => Uint8Array
  readonly strategyPolicy?: 'rate-distortion'
  readonly compressionSearch?: boolean
  readonly coneSearch?: boolean
  /** Use the libjxl-derived effort-7 transform, quantization and filter decisions. */
  readonly libjxlPolicy?: boolean
  /** Gaborish strength from the policy distance map, set by `encodeJpegXlVarDct8Async`. */
  readonly libjxlGaborish?: number
}

const usesForwardCoefficientOrderSearch = (
  geometry: Readonly<VarDctCoefficientGeometry>,
): boolean =>
  (geometry.effort ?? 0) >= 7 &&
  geometry.loadAc !== undefined &&
  geometry.groupsAcross * geometry.groupsDown > 1 &&
  geometry.blocksWide * geometry.blocksHigh >= 1_024

function* chooseForwardOrderGeometry(
  geometry: Readonly<VarDctCoefficientGeometry>,
): Generator<void, Readonly<VarDctCoefficientGeometry>, undefined> {
  const coefficientOrders = yield* learnJpegXlForwardCoefficientOrders(geometry)
  const alternateGeometry = { ...geometry, coefficientOrders }
  let selected = geometry,
    bestEstimate = Infinity
  let bestPriority = Infinity
  let bestModel: Readonly<JpegXlForwardAcModelEstimate> | undefined
  let complete = false
  const retainModel =
    geometry.effort === 7 && geometry.acModelRefinement === true && !geometry.groupContexts
  const releaseModel = (model: Readonly<JpegXlForwardAcModelEstimate> | undefined): void => {
    if (!model) return
    geometry.memory?.release(model.contextMap)
    for (const counts of model.frequencies) geometry.memory?.release(counts)
  }
  try {
    if (retainModel && !geometry.familyContexts) {
      for (const [orderPriority, candidate] of [geometry, alternateGeometry].entries()) {
        const models = yield* estimateJpegXlForwardAcModelPair(candidate)
        for (const [familyIndex, model] of models.entries()) {
          const priority = orderPriority + familyIndex * 2
          // Collection visits family first, but ties retain the original order:
          // natural ordinary, learned ordinary, natural family, learned family.
          if (
            model.bits < bestEstimate ||
            (model.bits === bestEstimate && priority < bestPriority)
          ) {
            releaseModel(bestModel)
            bestModel = model
            bestEstimate = model.bits
            bestPriority = priority
            selected = familyIndex === 0 ? candidate : { ...candidate, familyContexts: true }
          } else releaseModel(model)
        }
      }
    } else {
      for (const candidate of [
        geometry,
        alternateGeometry,
        { ...geometry, familyContexts: true },
        { ...alternateGeometry, familyContexts: true },
      ]) {
        const model = retainModel ? yield* estimateJpegXlForwardAcModel(candidate) : undefined
        const estimated = model?.bits ?? (yield* estimateJpegXlForwardOrderBits(candidate))
        if (estimated < bestEstimate) {
          releaseModel(bestModel)
          bestModel = model
          bestEstimate = estimated
          selected = candidate
        } else releaseModel(model)
      }
    }
    complete = true
    return bestModel ? { ...selected, baselineAcModel: bestModel } : selected
  } finally {
    if (!complete) releaseModel(bestModel)
  }
}

const colorFrameBits = new WeakMap<readonly Uint8Array[], number>()
const opaqueColorFrames = new WeakSet<readonly Uint8Array[]>()
export const jpegXlVarDctColorBits = (parts: readonly Uint8Array[]): number =>
  colorFrameBits.get(parts) ?? jpegXlPartsByteLength(parts) * 8
const codestreamPartBytes = (parts: readonly Uint8Array[]): number =>
  opaqueColorFrames.has(parts) ? jpegXlVarDctColorBits(parts) / 8 : jpegXlPartsByteLength(parts)

const forwardFrameParts = (
  width: number,
  height: number,
  geometry: Readonly<VarDctCoefficientGeometry>,
  sections: readonly Uint8Array[],
  frame: Readonly<JpegXlForwardFrameOptions>,
): readonly Uint8Array[] => {
  const global = sections[0]
  if (!global) throw invalidJpegXlInput('VarDCT global section is missing')
  const selectedSections = frame.patchGlobalSection
    ? [frame.patchGlobalSection(global), ...sections.slice(1)]
    : sections
  const parts = varDctCodestreamParts({ width, height }, geometry, selectedSections, {
    reference: frame.reference === true,
    patches: frame.patchGlobalSection !== undefined,
  })
  colorFrameBits.set(parts, jpegXlCoefficientColorBits(sections))
  if (geometry.opaqueColorCost) opaqueColorFrames.add(parts)
  return parts
}

const encodeJpegXlVarDct8CandidateAsync = (
  pixels: Uint8Array,
  width: number,
  height: number,
  distance: number,
  memory: JpegXlEncoderMemory,
  checkpoint: () => Promise<void>,
  channels: 1 | 3 | 4 = 3,
  effort: 1 | 3 | 5 | 7 | 9 = 3,
  imageHeader?: Uint8Array,
  sampleDepth = 8,
  progressive = false,
  color?: JpegXlForwardColor,
  limits: Readonly<ImageLimits> = defaultImageLimits,
  frame: Readonly<JpegXlForwardFrameOptions> = {},
): Promise<readonly Uint8Array[]> =>
  withJpegXlMemoryAsync(memory, async () => {
    const steps = prepare8(
      pixels,
      width,
      height,
      distance,
      memory,
      channels,
      effort,
      imageHeader,
      sampleDepth,
      progressive,
      color,
      undefined,
      limits,
      frame.strategyPolicy ?? 'conservative',
      frame.compressionSearch !== false,
      frame.coneSearch === true,
      frame.libjxlPolicy === true,
      frame.libjxlGaborish ?? 0,
    )
    await checkpoint()
    let next = steps.next()
    while (!next.done) {
      await checkpoint()
      next = steps.next()
    }
    let geometry = next.value
    if (
      frame.parallel &&
      geometry.deferredDc &&
      channels === 3 &&
      sampleDepth === 8 &&
      color?.storageBytes === 1 &&
      color.primaries === 'srgb' &&
      color.transfer.kind === 'srgb' &&
      !color.chromaticities &&
      color.intensityTarget === 255
    ) {
      const localGroups = await tryParallelLossyGroups(
        frame.parallel,
        geometry,
        pixels,
        distance,
        memory,
        checkpoint,
      )
      if (localGroups) geometry = { ...geometry, localGroups }
    }
    if (effort !== 9 && usesForwardCoefficientOrderSearch(geometry)) {
      try {
        geometry = await withJpegXlMemoryAsync(memory, async () => {
          const choosing = chooseForwardOrderGeometry(geometry)
          let selected = choosing.next()
          try {
            while (!selected.done) {
              await checkpoint()
              selected = choosing.next()
            }
            return selected.value
          } finally {
            choosing.return(geometry)
          }
        })
      } catch (error) {
        rethrowJpegXlNonLimitError(error)
      }
    }
    const sections = await encodeVarDctCoefficientSectionsAsync(geometry, checkpoint)
    await checkpoint()
    const baseline = forwardFrameParts(width, height, geometry, sections, frame)
    if (effort !== 9 || !usesForwardCoefficientOrderSearch(geometry)) return baseline
    try {
      return await withJpegXlMemoryAsync(memory, async () => {
        const choosing = chooseForwardOrderGeometry(geometry)
        let next = choosing.next()
        try {
          while (!next.done) {
            await checkpoint()
            next = choosing.next()
          }
        } finally {
          choosing.return(geometry)
        }
        const selectedGeometry = next.value
        if (selectedGeometry === geometry) return baseline
        const alternateSections = await encodeVarDctCoefficientSectionsAsync(
          selectedGeometry,
          checkpoint,
        )
        await checkpoint()
        const alternate = forwardFrameParts(
          width,
          height,
          selectedGeometry,
          alternateSections,
          frame,
        )
        return codestreamPartBytes(alternate) < codestreamPartBytes(baseline) ? alternate : baseline
      })
    } catch (error) {
      rethrowJpegXlNonLimitError(error)
      return baseline
    }
  })

export const encodeJpegXlVarDct8Async = async (
  pixels: Uint8Array,
  width: number,
  height: number,
  distance: number,
  memory: JpegXlEncoderMemory,
  checkpoint: () => Promise<void>,
  channels: 1 | 3 | 4 = 3,
  effort: 1 | 3 | 5 | 7 | 9 = 3,
  imageHeader?: Uint8Array,
  sampleDepth = 8,
  progressive = false,
  color?: JpegXlForwardColor,
  limits: Readonly<ImageLimits> = defaultImageLimits,
  frame: Readonly<JpegXlForwardFrameOptions> = {},
): Promise<readonly Uint8Array[]> => {
  // The policy encodes at its calibrated internal distance; its fallback keeps the request.
  const policy = frame.libjxlPolicy === true ? jpegXlLibjxlPolicyDistance(distance) : undefined
  const encode = (options: Readonly<JpegXlForwardFrameOptions>): Promise<readonly Uint8Array[]> =>
    encodeJpegXlVarDct8CandidateAsync(
      pixels,
      width,
      height,
      policy?.distance ?? distance,
      memory,
      checkpoint,
      channels,
      effort,
      imageHeader,
      sampleDepth,
      progressive,
      color,
      limits,
      policy ? { ...options, libjxlGaborish: policy.gaborishStrength } : options,
    )
  try {
    return await withJpegXlMemoryAsync(memory, async () => {
      const baseline = await encode({ ...frame, coneSearch: false })
      if (
        frame.compressionSearch === false ||
        frame.coneSearch === false ||
        effort !== 9 ||
        frame.libjxlPolicy === true
      )
        return baseline
      try {
        const candidate = await encode({ ...frame, coneSearch: true })
        return codestreamPartBytes(candidate) < codestreamPartBytes(baseline) ? candidate : baseline
      } catch (error) {
        rethrowJpegXlNonLimitError(error)
        return baseline
      }
    })
  } catch (error) {
    if (!isJpegXlLimitExceeded(error)) throw error
    // The libjxl policy keeps every quantized AC group. When that exceeds the working
    // budget, the established encoder and its bounded optional fallbacks take over.
    if (frame.libjxlPolicy === true)
      return encodeJpegXlVarDct8Async(
        pixels,
        width,
        height,
        distance,
        memory,
        checkpoint,
        channels,
        effort,
        imageHeader,
        sampleDepth,
        progressive,
        color,
        limits,
        { ...frame, libjxlPolicy: false },
      )
    if (frame.compressionSearch === false) throw error
    return encode({ ...frame, compressionSearch: false, coneSearch: false })
  }
}

export const prepareJpegXlLossyTile = (
  pixels: Uint8Array,
  width: number,
  height: number,
  distance: number,
  memory: JpegXlEncoderMemory,
  aligned: boolean,
): VarDctCoefficientGeometry => {
  const steps = prepare8(
    pixels,
    width,
    height,
    distance,
    memory,
    3,
    1,
    undefined,
    8,
    false,
    undefined,
    aligned,
  )
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

function* prepare8(
  pixels: Uint8Array,
  width: number,
  height: number,
  distance: number,
  memory: JpegXlEncoderMemory,
  channels: 1 | 3 | 4,
  effort: 1 | 3 | 5 | 7 | 9,
  imageHeader: Uint8Array | undefined,
  sampleDepth: number,
  progressive: boolean,
  color: JpegXlForwardColor | undefined,
  workerFrameAligned: boolean | undefined,
  limits: Readonly<ImageLimits> = defaultImageLimits,
  strategyPolicy: 'conservative' | 'rate-distortion' = 'conservative',
  compressionSearch = true,
  coneSearch = false,
  libjxlPolicy = false,
  libjxlGaborish = 0,
): Generator<void, VarDctCoefficientGeometry, undefined> {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
    throw invalidJpegXlInput('dimensions must be positive safe integers')
  if (!Number.isInteger(sampleDepth) || sampleDepth < 8 || sampleDepth > 16)
    throw invalidJpegXlInput('forward sample depth must be between 8 and 16')
  const sampleBytes = color?.storageBytes ?? (sampleDepth === 8 ? 1 : 2)
  if ((sampleDepth !== 8 || sampleBytes === 2 || channels === 1) && !imageHeader)
    throw invalidJpegXlInput('high-depth and grayscale encoding require an explicit image header')
  validateImageDimensions(width, height, 1, limits, channels * sampleBytes)
  if (pixels.length !== width * height * channels * sampleBytes)
    throw invalidJpegXlInput('RGB8 extent is inconsistent')
  // The policy's internal distance range is checked by its frame parameters.
  if (!libjxlPolicy && (!Number.isFinite(distance) || distance < 0.25 || distance > 25))
    throw invalidJpegXlInput('forward conformance distance must be between 0.25 and 25')
  const quantAc = 4
  const libjxl = libjxlPolicy ? jpegXlLibjxlFrameParameters(distance, libjxlGaborish) : undefined
  const ownGlobalScale = Math.round(65536 / (distance * quantAc))
  const globalScale = libjxl?.globalScale ?? ownGlobalScale
  const effectiveDistance = 65536 / ownGlobalScale / quantAc
  const sdrInput =
    (channels === 3 || channels === 4) &&
    sampleDepth === 8 &&
    sampleBytes === 1 &&
    (color?.primaries ?? 'srgb') === 'srgb' &&
    (color?.transfer.kind ?? 'srgb') === 'srgb'
  const opaqueSdrInput =
    sdrInput &&
    (channels === 3 || ((color?.alphaBitDepth ?? 8) === 8 && hasOpaque8BitAlpha(pixels)))
  const sdrColor = effort >= 7 && sdrInput
  const sdrAlpha = sdrColor && channels === 4
  const sdrOpaqueColor = sdrColor && opaqueSdrInput
  if (libjxl && (!sdrOpaqueColor || progressive))
    throw invalidJpegXlInput('libjxl policy requires opaque 8-bit sRGB effort 7 or 9 input')
  let rgbDcPolicy = channels === 3 || ((effort === 3 || effort === 5) && opaqueSdrInput)
  let smallVisiblePalette: boolean | undefined
  if (sdrOpaqueColor) {
    // Opaque RGB and RGBA use the same color policy; alpha storage stays separate.
    rgbDcPolicy = distance > 1 || compressionSearch
    if (rgbDcPolicy) {
      try {
        // Artwork with few visible colors keeps its established DC policy.
        smallVisiblePalette = hasSmallVisiblePalette(pixels, memory, channels === 3 ? 3 : 4)
        rgbDcPolicy = !smallVisiblePalette
      } catch (error) {
        rethrowJpegXlNonLimitError(error)
        rgbDcPolicy = false
      }
    }
  }
  let alphaPaletteSearch = true
  if (
    sdrAlpha &&
    !progressive &&
    width * height <= 1_048_576 &&
    (color?.alphaBitDepth ?? 8) === 8
  ) {
    try {
      // Keep the established exact Modular artwork candidate's selection floor.
      alphaPaletteSearch = !(smallVisiblePalette ?? hasSmallVisiblePalette(pixels, memory))
    } catch (error) {
      rethrowJpegXlNonLimitError(error)
      alphaPaletteSearch = false
    }
  }
  // Keep fine DC precision outside the measured SDR experiments.
  // Modest channel-specific steps reduce SDR DC payload without coarse color blocks.
  const moderateSdrDc = distance > 1 && effort !== 1 && rgbDcPolicy && sdrInput
  const finerSdrAc = sdrOpaqueColor && !progressive && distance >= 2 && distance <= 4
  const brightPqAc = effort >= 7 && channels === 3 && color?.transfer.kind === 'pq'
  const blocksWide = Math.ceil(width / 8)
  const blocksHigh = Math.ceil(height / 8)
  // The photo tools share 4x4-cell context; strips keep their standalone precision.
  const photoContext = blocksWide >= 4 && blocksHigh >= 4
  const originalDarkAc =
    compressionSearch &&
    sdrOpaqueColor &&
    rgbDcPolicy &&
    photoContext &&
    !progressive &&
    distance <= 1
  let xScale: 0 | 2 = 2
  let xAc = 1
  let bScale: 1 | 2 = 2
  let bAc = 1
  const originalPhotoAc =
    compressionSearch &&
    sdrOpaqueColor &&
    rgbDcPolicy &&
    photoContext &&
    !progressive &&
    distance > 1
  // Progressive output and coarse optional-storage recovery retain standalone Q7/DC precision.
  // Coarse recovery disables photo tools; dropping both policies exceeds the existing 2.5
  // mean-error bound in the 129x65 original-budget fixture. Fine recovery keeps its policy.
  const baselineColorPrecision =
    sdrColor &&
    (progressive || !sdrOpaqueColor || !photoContext || (!compressionSearch && distance > 1))
  const photoColorQuantization = originalDarkAc || originalPhotoAc
  const smoothColorDc = baselineColorPrecision || photoColorQuantization
  const dcQuantization = libjxl
    ? libjxl.dcSteps.map((step) => step / effectiveDistance)
    : moderateSdrDc
      ? originalPhotoAc
        ? [distance < 2 ? 1 / 8192 : 1 / 16384, 1 / 2048, 1 / 1024]
        : [1 / 16384, 1 / 4096, 1 / 2048]
      : baselineColorPrecision
        ? [1 / 8192, 1 / 1024, 1 / 512]
        : [1 / 16384, 1 / 16384, 1 / 16384]
  const deferredDc =
    effort === 1 &&
    channels !== 4 &&
    !progressive &&
    (workerFrameAligned !== undefined ||
      Math.ceil(blocksWide / 32) * Math.ceil(blocksHigh / 32) > 1) &&
    Math.ceil(blocksWide / 32) * Math.ceil(blocksHigh / 32) <= 256
  const colorTilesAcross = Math.ceil(blocksWide / 8)
  const colorTilesDown = Math.ceil(blocksHigh / 8)
  const covarianceY = allocateJpegXlArray(memory, Float32Array, colorTilesAcross * colorTilesDown)
  const covarianceX = allocateJpegXlArray(memory, Float32Array, colorTilesAcross * colorTilesDown)
  const covarianceB = allocateJpegXlArray(memory, Float32Array, colorTilesAcross * colorTilesDown)
  const correlationX = allocateJpegXlArray(memory, Int32Array, colorTilesAcross * colorTilesDown)
  const correlationB = allocateJpegXlArray(memory, Int32Array, colorTilesAcross * colorTilesDown)
  const quantizationMap = allocateJpegXlArray(memory, Int32Array, blocksWide * blocksHigh)
  quantizationMap.fill(quantAc)
  let optionalBlockMapRefused = false
  const optionalBlockMap = (): Uint8Array | undefined => {
    try {
      return allocateJpegXlArray(memory, Uint8Array, blocksWide * blocksHigh)
    } catch (error) {
      rethrowJpegXlNonLimitError(error)
      optionalBlockMapRefused = true
      return undefined
    }
  }
  const fineRateMap = originalDarkAc ? optionalBlockMap() : undefined
  const usesFineAcRate = (meanY: number, yy: number, activity: number): boolean =>
    yy >= 0.000064 &&
    yy < 0.005 &&
    ((meanY > 0.5 && activity < 1.5) || (meanY < 0.5 && activity > 1.5))
  // The libjxl policy selects transforms after this pass; skip the established search.
  const strategyMap =
    effort >= 5 && !libjxl
      ? allocateJpegXlArray(memory, Int32Array, blocksWide * blocksHigh)
      : undefined
  const components: VarDctCoefficientPlane[] = Array.from({ length: 3 }, () => ({
    blocksPerLineForMcu: blocksWide,
    blocksPerColumnForMcu: blocksHigh,
    coefficients: allocateJpegXlArray(memory, Int32Array, blocksWide * blocksHigh),
    coefficientStride: 1,
  }))
  const quantization = defaultJpegXlDct8Dequantization.map(() => {
    const table = allocateJpegXlArray(memory, Int32Array, 64)
    for (let position = 0; position < 64; position++) table[position] = 1
    return table
  })
  const xPlane = allocateJpegXlArray(memory, Float32Array, 64)
  const yPlane = allocateJpegXlArray(memory, Float32Array, 64)
  const bPlane = allocateJpegXlArray(memory, Float32Array, 64)
  const planes: readonly [Float32Array, Float32Array, Float32Array] = [xPlane, yPlane, bPlane]
  const intermediate = allocateJpegXlArray(memory, Float32Array, 64)
  const transformed = allocateJpegXlArray(memory, Float32Array, 64)
  const colorTransfer = color?.transfer ?? { kind: 'srgb' }
  const primaryCode =
    color?.primaries === 'rec2020' ? 9 : color?.primaries === 'display-p3' ? 12 : 1
  // Gray has no primaries in the codestream, even if a grayscale transform
  // retained the original RGB primaries. Match the signaled transfer and white.
  const intensityScale =
    color &&
    (channels === 1 || color.primaries === 'srgb') &&
    colorTransfer.kind === 'srgb' &&
    !color.chromaticities
      ? (color.intensityTarget ?? 255) / 255
      : 1
  const transfer =
    sampleDepth === 8 && colorTransfer.kind === 'srgb' && intensityScale === 1
      ? linearSrgb
      : allocateJpegXlArray(memory, Float32Array, 2 ** sampleDepth)
  if (transfer !== linearSrgb) {
    const maximum = 2 ** sampleDepth - 1
    const transferCode =
      colorTransfer.kind === 'linear'
        ? 8
        : colorTransfer.kind === 'pq'
          ? 16
          : colorTransfer.kind === 'hlg'
            ? 18
            : colorTransfer.kind === 'bt709'
              ? 1
              : 13
    for (let value = 0; value <= maximum; value++) {
      const encoded = value / maximum
      transfer[value] =
        colorTransfer.kind === 'gamma'
          ? encoded ** colorTransfer.exponent
          : nclxToLinear(transferCode, encoded) *
            (colorTransfer.kind === 'pq' ? 203 / 255 : intensityScale)
    }
  }
  const matrix =
    primaryCode === 1 && !color?.chromaticities
      ? defaultForwardMatrix
      : allocateJpegXlArray(memory, Float32Array, 9)
  if (matrix !== defaultForwardMatrix) {
    const sourceMatrix = color?.chromaticities
      ? createStructuredRgbMatrix(color.primaries, color.chromaticities)
      : nclxToLinearSrgbMatrix(primaryCode)
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) {
        let value = 0
        for (let inner = 0; inner < 3; inner++)
          value +=
            (defaultForwardMatrix[row * 3 + inner] ?? 0) * (sourceMatrix[inner * 3 + column] ?? 0)
        matrix[row * 3 + column] = value
      }
    }
  }
  // Interior tiles of an unaligned source must use the same cube-root math as
  // the source's partial edge blocks, even when the tile itself is aligned.
  const aligned = workerFrameAligned ?? ((width & 7) === 0 && (height & 7) === 0)
  const cubeRootTable =
    intensityScale === 1 &&
    effort === 1 &&
    (channels === 3 || opaqueSdrInput) &&
    sampleBytes === 1 &&
    aligned &&
    primaryCode === 1 &&
    colorTransfer.kind === 'srgb'
      ? allocateJpegXlArray(memory, Float32Array, 16_386)
      : undefined
  if (cubeRootTable) {
    for (let index = 0; index < cubeRootTable.length; index++)
      cubeRootTable[index] = Math.cbrt(index / 16_384 + bias) - biasRoot
  }
  let memoizedFill: ((blockX: number, blockY: number) => void) | undefined
  // The libjxl policy reads each source block several times. On aligned crops up to
  // 512x512, cache exact XYB per RGB value; relinquish the cache under memory pressure.
  if (
    libjxl &&
    effort === 7 &&
    channels === 4 &&
    sampleBytes === 1 &&
    (width & 7) === 0 &&
    (height & 7) === 0 &&
    width * height <= 512 * 512
  ) {
    try {
      const slots = 4096
      const planeBytes = slots * Float32Array.BYTES_PER_ELEMENT
      const storage = memory.allocate(Uint32Array, 4 * slots)
      const keys = storage.subarray(0, slots)
      const xs = new Float32Array(storage.buffer, planeBytes, slots)
      const ys = new Float32Array(storage.buffer, 2 * planeBytes, slots)
      const bs = new Float32Array(storage.buffer, 3 * planeBytes, slots)
      memoizedFill = (blockX, blockY) =>
        fillMemoizedXybBlock(
          pixels,
          width,
          blockX,
          blockY,
          xPlane,
          yPlane,
          bPlane,
          channels,
          transfer,
          matrix,
          keys,
          xs,
          ys,
          bs,
        )
      memory.registerReclaimer(() => {
        memoizedFill = undefined
        memory.release(storage)
      })
    } catch (error) {
      rethrowJpegXlNonLimitError(error)
    }
  }
  // Select the storage kernel once. Grayscale never expands to an RGB bitmap.
  const defaultFillColor =
    channels === 1
      ? (blockX: number, blockY: number) => {
          xPlane.fill(0)
          bPlane.fill(0)
          for (let y = 0; y < 8; y++) {
            const row = Math.min(height - 1, blockY * 8 + y) * width
            for (let x = 0; x < 8; x++) {
              const offset = (row + Math.min(width - 1, blockX * 8 + x)) * sampleBytes
              const value =
                sampleBytes === 1
                  ? (pixels[offset] ?? 0)
                  : ((pixels[offset] ?? 0) << 8) | (pixels[offset + 1] ?? 0)
              yPlane[y * 8 + x] = Math.cbrt((transfer[value] ?? 0) + bias) - biasRoot
            }
          }
        }
      : sampleBytes === 1
        ? cubeRootTable
          ? (blockX: number, blockY: number) =>
              fillXybBlockAlignedFast(
                pixels,
                width,
                channels,
                blockX,
                blockY,
                xPlane,
                yPlane,
                bPlane,
                transfer,
                matrix,
                cubeRootTable,
              )
          : channels === 3 && aligned
            ? (blockX: number, blockY: number) =>
                fillXybBlockAligned(
                  pixels,
                  width,
                  blockX,
                  blockY,
                  xPlane,
                  yPlane,
                  bPlane,
                  transfer,
                  matrix,
                )
            : (blockX: number, blockY: number) =>
                fillXybBlock(
                  pixels,
                  width,
                  height,
                  blockX,
                  blockY,
                  xPlane,
                  yPlane,
                  bPlane,
                  channels,
                  transfer,
                  matrix,
                )
        : (blockX: number, blockY: number) =>
            fillXybBlock16(
              pixels,
              width,
              height,
              blockX,
              blockY,
              xPlane,
              yPlane,
              bPlane,
              channels,
              transfer,
              matrix,
            )
  const hlg = colorTransfer.kind === 'hlg'
  const associated = color?.alpha === 'premultiplied'
  const sourceMatrix = hlg
    ? createStructuredRgbMatrix(color?.primaries ?? 'srgb', color?.chromaticities)
    : undefined
  const lumaRed = sourceMatrix
    ? 0.2126 * (sourceMatrix[0] ?? 0) +
      0.7152 * (sourceMatrix[3] ?? 0) +
      0.0722 * (sourceMatrix[6] ?? 0)
    : 0
  const lumaGreen = sourceMatrix
    ? 0.2126 * (sourceMatrix[1] ?? 0) +
      0.7152 * (sourceMatrix[4] ?? 0) +
      0.0722 * (sourceMatrix[7] ?? 0)
    : 0
  const lumaBlue = sourceMatrix
    ? 0.2126 * (sourceMatrix[2] ?? 0) +
      0.7152 * (sourceMatrix[5] ?? 0) +
      0.0722 * (sourceMatrix[8] ?? 0)
    : 0
  const target = color?.intensityTarget ?? 1000
  const hlgExponent = 1.2 * 1.111 ** Math.log2(target / 1000) - 1
  const alphaMaximum = 2 ** (color?.alphaBitDepth ?? sampleDepth) - 1
  const maximum = 2 ** sampleDepth - 1
  const fillColor =
    hlg || associated
      ? (blockX: number, blockY: number) => {
          for (let y = 0; y < 8; y++) {
            const row = Math.min(height - 1, blockY * 8 + y) * width
            for (let x = 0; x < 8; x++) {
              const offset = (row + Math.min(width - 1, blockX * 8 + x)) * channels * sampleBytes
              const r =
                sampleBytes === 1
                  ? (pixels[offset] ?? 0)
                  : ((pixels[offset] ?? 0) << 8) | (pixels[offset + 1] ?? 0)
              const go = offset + (channels === 1 ? 0 : sampleBytes)
              const bo = offset + (channels === 1 ? 0 : sampleBytes * 2)
              const g =
                sampleBytes === 1
                  ? (pixels[go] ?? 0)
                  : ((pixels[go] ?? 0) << 8) | (pixels[go + 1] ?? 0)
              const b =
                sampleBytes === 1
                  ? (pixels[bo] ?? 0)
                  : ((pixels[bo] ?? 0) << 8) | (pixels[bo + 1] ?? 0)
              const ao = offset + 3 * sampleBytes
              const alpha = associated
                ? (sampleBytes === 1
                    ? (pixels[ao] ?? 0)
                    : ((pixels[ao] ?? 0) << 8) | (pixels[ao + 1] ?? 0)) / alphaMaximum
                : 1
              // Interpolate only when straightening associated source codes.
              const ri = alpha === 0 ? 0 : Math.min(maximum, r / alpha)
              const gi = alpha === 0 ? 0 : Math.min(maximum, g / alpha)
              const bi = alpha === 0 ? 0 : Math.min(maximum, b / alpha)
              const rl = Math.floor(ri),
                gl = Math.floor(gi),
                bl = Math.floor(bi)
              const red =
                (transfer[rl] ?? 0) +
                ((transfer[Math.min(maximum, rl + 1)] ?? 0) - (transfer[rl] ?? 0)) * (ri - rl)
              const green =
                (transfer[gl] ?? 0) +
                ((transfer[Math.min(maximum, gl + 1)] ?? 0) - (transfer[gl] ?? 0)) * (gi - gl)
              const blue =
                (transfer[bl] ?? 0) +
                ((transfer[Math.min(maximum, bl + 1)] ?? 0) - (transfer[bl] ?? 0)) * (bi - bl)
              const luminance = hlg
                ? Math.max(0, red * lumaRed + green * lumaGreen + blue * lumaBlue)
                : 1
              const scale =
                (hlg ? (luminance === 0 ? 0 : (luminance ** hlgExponent * target) / 255) : 1) *
                alpha
              const first =
                Math.cbrt(
                  ((matrix[0] ?? 0) * red + (matrix[1] ?? 0) * green + (matrix[2] ?? 0) * blue) *
                    scale +
                    bias,
                ) - biasRoot
              const second =
                Math.cbrt(
                  ((matrix[3] ?? 0) * red + (matrix[4] ?? 0) * green + (matrix[5] ?? 0) * blue) *
                    scale +
                    bias,
                ) - biasRoot
              const third =
                Math.cbrt(
                  ((matrix[6] ?? 0) * red + (matrix[7] ?? 0) * green + (matrix[8] ?? 0) * blue) *
                    scale +
                    bias,
                ) - biasRoot
              const index = y * 8 + x
              xPlane[index] = (first - second) / 2
              yPlane[index] = (first + second) / 2
              bPlane[index] = third - (first + second) / 2
            }
          }
        }
      : memoizedFill
        ? (blockX: number, blockY: number) => (memoizedFill ?? defaultFillColor)(blockX, blockY)
        : defaultFillColor
  const alphaMask =
    channels === 4 && effort > 1 && !sdrOpaqueColor
      ? allocateJpegXlArray(memory, Uint8Array, 64)
      : undefined
  let fill = alphaMask
    ? (blockX: number, blockY: number) => {
        fillColor(blockX, blockY)
        let visible = 0,
          sumX = 0,
          sumY = 0,
          sumB = 0
        for (let y = 0; y < 8; y++) {
          const row = Math.min(height - 1, blockY * 8 + y) * width
          for (let x = 0; x < 8; x++) {
            const position = y * 8 + x
            const offset = ((row + Math.min(width - 1, blockX * 8 + x)) * 4 + 3) * sampleBytes
            const alpha = (pixels[offset] ?? 0) | (pixels[offset + sampleBytes - 1] ?? 0)
            alphaMask[position] = alpha === 0 ? 0 : 1
            if (alpha !== 0) {
              visible++
              sumX += xPlane[position] ?? 0
              sumY += yPlane[position] ?? 0
              sumB += bPlane[position] ?? 0
            }
          }
        }
        if (visible === 64) return
        const meanX = visible ? sumX / visible : 0
        const meanY = visible ? sumY / visible : 0
        const meanB = visible ? sumB / visible : 0
        for (let position = 0; position < 64; position++) {
          if (alphaMask[position] !== 0) continue
          xPlane[position] = meanX
          yPlane[position] = meanY
          bPlane[position] = meanB
        }
      }
    : fillColor
  const means = allocateJpegXlArray(memory, Float32Array, 3)
  let sourceScores: Float64Array | undefined
  if (originalDarkAc) {
    let reserve: Float32Array | undefined
    try {
      // Retain admission for the original 3+3+64 strategy scratch values.
      reserve = allocateJpegXlArray(memory, Float32Array, 70)
      sourceScores = allocateJpegXlArray(memory, Float64Array, blocksWide * blocksHigh)
    } catch (error) {
      rethrowJpegXlNonLimitError(error)
    } finally {
      if (reserve) memory.release(reserve)
    }
  }

  for (let blockY = 0; !deferredDc && blockY < blocksHigh; blockY++) {
    for (let blockX = 0; blockX < blocksWide; blockX++) {
      fill(blockX, blockY)
      const offset = blockY * blocksWide + blockX
      for (let channel = 0; channel < 3; channel++) {
        const plane = planes[channel]
        const component = components[channel]
        if (!plane || !component) throw invalidJpegXlInput('forward channel is missing')
        let sum = 0
        for (let position = 0; position < 64; position++) sum += plane[position] ?? 0
        means[channel] = sum / 64
        component.coefficients[offset] = Math.round(
          sum / (64 * effectiveDistance * (dcQuantization[channel] ?? 0)),
        )
      }
      if (effort > 1) {
        let yy = 0,
          xy = 0,
          by = 0,
          gradient = 0
        for (let position = 0; position < 64; position++) {
          const sampleY = yPlane[position] ?? 0
          const deltaY = sampleY - (means[1] ?? 0)
          yy += deltaY * deltaY
          xy += ((xPlane[position] ?? 0) - (means[0] ?? 0)) * deltaY
          by += ((bPlane[position] ?? 0) - (means[2] ?? 0)) * deltaY
          if ((position & 7) !== 0) gradient += (sampleY - (yPlane[position - 1] ?? 0)) ** 2
          if (position >= 8) gradient += (sampleY - (yPlane[position - 8] ?? 0)) ** 2
        }
        const tile = Math.floor(blockY / 8) * colorTilesAcross + Math.floor(blockX / 8)
        covarianceY[tile] = (covarianceY[tile] ?? 0) + yy
        covarianceX[tile] = (covarianceX[tile] ?? 0) + xy
        covarianceB[tile] = (covarianceB[tile] ?? 0) + by

        if (sourceScores)
          sourceScores[offset] = Math.exp(
            -1.6781207211372964 -
              0.12447059956385063 * Math.log(Math.max(1.431434608338262e-7, gradient)) +
              0.11768501802984889 * Math.log(Math.max(2.3679842775034314e-7, means[1] ?? 0)),
          )

        const activity = gradient / Math.max(yy, 1e-12)
        if (fineRateMap) {
          const meanY = means[1] ?? 0
          fineRateMap[offset] = usesFineAcRate(meanY, yy, activity) ? 1 : 0
        }
        quantizationMap[offset] =
          baselineColorPrecision || photoColorQuantization
            ? (originalDarkAc &&
                ((means[1] ?? 0) < 0.3 || ((means[1] ?? 0) < 0.5 && activity > 1.5)) &&
                yy >= 0.000064 &&
                yy < 0.001) ||
              (originalPhotoAc &&
                ((distance < 2 &&
                  (((means[1] ?? 0) < 0.3 && gradient > 0.01 && yy < 0.05) ||
                    ((means[1] ?? 0) < 0.5 && activity > 2 && yy >= 0.000064 && yy < 0.005))) ||
                  (distance >= 4 && (means[1] ?? 0) > 0.5 && yy >= 0.000064 && yy < 0.005)))
              ? 8
              : 7
            : yy < 0.000064 || activity < 0.15
              ? 6
              : finerSdrAc
                ? 5
                : 4
        if (brightPqAc && (means[1] ?? 0) >= 0.5 && quantizationMap[offset] === 4)
          quantizationMap[offset] = 5
        // Spend extra AC precision on strong SDR edges and thin PQ edges.
        if (finerSdrAc && gradient > 0.01) quantizationMap[offset] = 6
        if (brightPqAc && distance >= 2 && distance <= 4 && gradient > 0.01 && activity > 3)
          quantizationMap[offset] = 6
      }
    }
    yield
  }
  if (effort > 1) {
    for (let tile = 0; tile < covarianceY.length; tile++) {
      const variance = covarianceY[tile] ?? 0
      if (variance < 1e-9) continue
      correlationX[tile] = Math.max(
        -128,
        Math.min(127, Math.round((84 * (covarianceX[tile] ?? 0)) / variance)),
      )
      correlationB[tile] = Math.max(
        -128,
        Math.min(127, Math.round((84 * (covarianceB[tile] ?? 0)) / variance)),
      )
    }
  }
  memory.release(covarianceY)
  memory.release(covarianceX)
  memory.release(covarianceB)
  if (effort >= 5) {
    let cache: Float32Array | undefined, keys: Float64Array | undefined
    try {
      cache = allocateJpegXlArray(memory, Float32Array, 3 * 1024)
      keys = allocateJpegXlArray(memory, Float64Array, 16)
    } catch (error) {
      if (cache) memory.release(cache)
      cache = undefined
      rethrowJpegXlNonLimitError(error)
    }
    if (cache && keys) {
      const rawFill = fill
      keys.fill(-1)
      // Sixteen slots cover a 4x4 context. Store the original Float32 samples,
      // not the borrowed planes after CfL has modified them.
      fill = (blockX, blockY) => {
        const index = blockY * blocksWide + blockX,
          slot = ((blockY & 3) << 2) | (blockX & 3),
          offset = slot * 192
        if (keys[slot] === index) {
          for (let p = 0; p < 64; p++) {
            xPlane[p] = cache[offset + p] ?? 0
            yPlane[p] = cache[offset + 64 + p] ?? 0
            bPlane[p] = cache[offset + 128 + p] ?? 0
          }
        } else {
          rawFill(blockX, blockY)
          cache.set(xPlane, offset)
          cache.set(yPlane, offset + 64)
          cache.set(bPlane, offset + 128)
          keys[slot] = index
        }
      }
      memory.registerReclaimer(() => {
        fill = rawFill
        memory.release(cache)
        memory.release(keys)
      })
    }
  }
  let acRateWeightY = originalDarkAc || originalPhotoAc ? 0.1 : 0.05
  let fineAcRateWeightY = 0.05
  let currentAcRateWeightY = acRateWeightY
  const restoreMappedRate = (blockX: number, blockY: number): void => {
    if (fineRateMap)
      currentAcRateWeightY =
        fineRateMap[blockY * blocksWide + blockX] === 1 ? fineAcRateWeightY : acRateWeightY
  }
  const fillCorrelated = (blockX: number, blockY: number): void => {
    restoreMappedRate(blockX, blockY)
    fill(blockX, blockY)
    if (originalDarkAc && !fineRateMap) {
      // Preserve the fine-quality policy if its optional cache cannot be allocated.
      let sum = 0
      for (let p = 0; p < 64; p++) sum += yPlane[p] ?? 0
      const meanY = Math.fround(sum / 64)
      let yy = 0,
        gradient = 0
      for (let p = 0; p < 64; p++) {
        const sample = yPlane[p] ?? 0,
          delta = sample - meanY
        yy += delta * delta
        if ((p & 7) !== 0) gradient += (sample - (yPlane[p - 1] ?? 0)) ** 2
        if (p >= 8) gradient += (sample - (yPlane[p - 8] ?? 0)) ** 2
      }
      currentAcRateWeightY = usesFineAcRate(meanY, yy, gradient / Math.max(yy, 1e-12))
        ? fineAcRateWeightY
        : acRateWeightY
    }
    const tile = Math.floor(blockY / 8) * colorTilesAcross + Math.floor(blockX / 8)
    const ratioX = (correlationX[tile] ?? 0) / 84
    const ratioB = (correlationB[tile] ?? 0) / 84
    for (let position = 0; position < 64; position++) {
      xPlane[position] = (xPlane[position] ?? 0) - ratioX * (yPlane[position] ?? 0)
      bPlane[position] = (bPlane[position] ?? 0) - ratioB * (yPlane[position] ?? 0)
    }
  }
  const transform = (strategy: number, plane: Float32Array): void => {
    if (strategy === 1) forwardJpegXlHornuss(plane, transformed)
    else if (strategy === 12 || strategy === 13)
      forwardJpegXlDctHalves(plane, intermediate, transformed, strategy === 13)
    else forwardJpegXlDct8(plane, intermediate, transformed)
  }
  const coarse =
    compressionSearch &&
    moderateSdrDc &&
    effort >= 7 &&
    (distance >= 6 || originalPhotoAc) &&
    sdrOpaqueColor &&
    !progressive
  const acRateWeightChroma = originalDarkAc || originalPhotoAc ? 0.04 : 0.02
  // Reuse the common zero/unit penalties and the bias-independent magnitude-two centroid.
  const acPenaltyTwo = 1 + 2 * Math.log2(3)
  const acCentroidTwo = 2 - 0.145 / 2
  const rateAwareAc = (normalized: number, channel: number): number => {
    const bias = defaultJpegXlQuantizationBiases[channel] ?? 1
    const magnitude = Math.abs(normalized)
    // Zero has no greater squared error below half the unit centroid;
    // the nonnegative rate penalty cannot make the unit token cheaper.
    if (magnitude <= bias / 2) return normalized < 0 ? -0 : 0
    const weight = channel === 1 ? currentAcRateWeightY : acRateWeightChroma
    const lower = Math.floor(magnitude),
      upper = lower + 1
    const lowValue =
      lower === 0 ? 0 : lower === 1 ? bias : lower === 2 ? acCentroidTwo : lower - 0.145 / lower
    const highValue = upper === 1 ? bias : upper === 2 ? acCentroidTwo : upper - 0.145 / upper
    const lowCost =
      (magnitude - lowValue) ** 2 +
      weight *
        (lower === 0 ? 0 : lower === 1 ? 3 : lower === 2 ? acPenaltyTwo : jpegXlAcTokenRate(lower))
    const highCost =
      (magnitude - highValue) ** 2 +
      weight * (upper === 1 ? 3 : upper === 2 ? acPenaltyTwo : jpegXlAcTokenRate(upper))
    const value = highCost < lowCost ? upper : lower
    return normalized < 0 ? -value : value
  }
  const quantizeAc: (normalized: number, channel: number) => number =
    coarse || originalDarkAc ? rateAwareAc : Math.round
  // A plane call hoists its fixed bias/weight and avoids a callback per AC value.
  // Keep the scalar cost arithmetic and ties unchanged for compression preservation.
  const quantizeLargeAc = (
    transformed: Float32Array,
    matrix: Float64Array,
    scale: number,
    channel: number,
    count: 256 | 512 | 1024,
    output: Float64Array,
    active?: JpegXlLargeAcIndices,
  ): void => {
    const bias = defaultJpegXlQuantizationBiases[channel] ?? 1,
      weight = channel === 1 ? currentAcRateWeightY : acRateWeightChroma,
      lfRows = count === 1024 ? 4 : 2,
      lfShift = count === 256 ? 4 : 5,
      lfMask = count === 256 ? 15 : 31,
      lfColumns = count === 256 ? 2 : 4,
      unitThreshold = bias / 2 + (1.5 * weight) / bias,
      pairThreshold =
        (bias + acCentroidTwo) / 2 + (weight * (acPenaltyTwo - 3)) / (2 * (acCentroidTwo - bias))
    // Every consumed AC token is assigned below. Readers exclude LF and, with
    // an active list, positions removed by this call; stale slots are not read.
    const available = active?.count ?? count
    let kept = 0
    // Descending Q makes these fixed positive steps larger. Compact the indices
    // in place: a zero under the fixed penalty remains zero at every coarser Q.
    for (let position = 0; position < available; position++) {
      const p = active ? (active.indices[position] ?? 0) : position
      if (!active && p >>> lfShift < lfRows && (p & lfMask) < lfColumns) continue
      const normalized = (transformed[p] ?? 0) / (scale * (matrix[p] ?? 0)),
        magnitude = Math.abs(normalized)
      if (magnitude <= bias / 2) {
        output[p] = normalized < 0 ? -0 : 0
        continue
      }
      // Below one, the zero/unit costs cross at bias/2+1.5*weight/bias.
      // Their costs are bounded here; retain original Float64 comparison near ties.
      if (magnitude < 1 && Math.abs(magnitude - unitThreshold) > 64 * Number.EPSILON) {
        const value = magnitude > unitThreshold ? 1 : 0
        output[p] = normalized < 0 ? -value : value
        if (active && value !== 0) active.indices[kept++] = p
        continue
      }
      // The unit/two crossing is fixed within this plane. Keep the original
      // squared-error comparison near Float64 ties; larger tokens use it directly.
      if (
        magnitude >= 1 &&
        magnitude < 2 &&
        Math.abs(magnitude - pairThreshold) >
          64 * Number.EPSILON * Math.max(1, Math.abs(pairThreshold))
      ) {
        const value = magnitude > pairThreshold ? 2 : 1
        output[p] = normalized < 0 ? -value : value
        if (active) active.indices[kept++] = p
        continue
      }
      const lower = Math.floor(magnitude),
        upper = lower + 1,
        lowValue =
          lower === 0
            ? 0
            : lower === 1
              ? bias
              : lower === 2
                ? acCentroidTwo
                : lower - 0.145 / lower,
        highValue = upper === 1 ? bias : upper === 2 ? acCentroidTwo : upper - 0.145 / upper
      const lowCost =
          (magnitude - lowValue) ** 2 +
          weight *
            (lower === 0
              ? 0
              : lower === 1
                ? 3
                : lower === 2
                  ? acPenaltyTwo
                  : jpegXlAcTokenRate(lower)),
        highCost =
          (magnitude - highValue) ** 2 +
          weight * (upper === 1 ? 3 : upper === 2 ? acPenaltyTwo : jpegXlAcTokenRate(upper)),
        value = highCost < lowCost ? upper : lower
      output[p] = normalized < 0 ? -value : value
      if (active && value !== 0) active.indices[kept++] = p
    }
    if (active) active.count = kept
  }
  const quantizeAndReconstructLargeAc: NonNullable<
    JpegXlLargeMenuInput['quantizeAndReconstructLargeAc']
  > = (transformed, matrix, scale, channel, count, output, integers, rate, active) => {
    const bias = defaultJpegXlQuantizationBiases[channel] ?? 1,
      weight = channel === 1 ? currentAcRateWeightY : acRateWeightChroma,
      unitThreshold = bias / 2 + (1.5 * weight) / bias,
      pairThreshold =
        (bias + acCentroidTwo) / 2 + (weight * (acPenaltyTwo - 3)) / (2 * (acCentroidTwo - bias)),
      available = active?.count ?? count,
      lfRows = count === 1024 ? 4 : 2
    let nonzero = 0
    output.fill(0)
    integers?.fill(0)
    for (let position = 0; position < available; position++) {
      const p = active ? (active.indices[position] ?? 0) : position
      if (!active && p >>> 5 < lfRows && (p & 31) < 4) continue
      const step = scale * (matrix[p] ?? 0),
        normalized = (transformed[p] ?? 0) / step,
        magnitude = Math.abs(normalized)
      let value: number
      if (magnitude <= bias / 2) value = normalized < 0 ? -0 : 0
      else if (magnitude < 1 && Math.abs(magnitude - unitThreshold) > 64 * Number.EPSILON) {
        const rounded = magnitude > unitThreshold ? 1 : 0
        value = normalized < 0 ? -rounded : rounded
      } else if (
        magnitude >= 1 &&
        magnitude < 2 &&
        Math.abs(magnitude - pairThreshold) >
          64 * Number.EPSILON * Math.max(1, Math.abs(pairThreshold))
      ) {
        const rounded = magnitude > pairThreshold ? 2 : 1
        value = normalized < 0 ? -rounded : rounded
      } else {
        const lower = Math.floor(magnitude),
          upper = lower + 1,
          lowValue =
            lower === 0
              ? 0
              : lower === 1
                ? bias
                : lower === 2
                  ? acCentroidTwo
                  : lower - 0.145 / lower,
          highValue = upper === 1 ? bias : upper === 2 ? acCentroidTwo : upper - 0.145 / upper,
          lowCost =
            (magnitude - lowValue) ** 2 +
            weight *
              (lower === 0
                ? 0
                : lower === 1
                  ? 3
                  : lower === 2
                    ? acPenaltyTwo
                    : jpegXlAcTokenRate(lower)),
          highCost =
            (magnitude - highValue) ** 2 +
            weight * (upper === 1 ? 3 : upper === 2 ? acPenaltyTwo : jpegXlAcTokenRate(upper)),
          rounded = highCost < lowCost ? upper : lower
        value = normalized < 0 ? -rounded : rounded
      }
      if (value === 0) {
        // Reconstruction originally discarded the sign of a rounded zero.
        if (!active) output[p] = 0 * step
        continue
      }
      if (!(Math.abs(value) <= 4095))
        throw invalidJpegXlInput(
          count === 512 ? 'Rectangle large-menu AC range' : 'Square large-menu AC range',
        )
      if (integers) integers[p] = value
      else rate += jpegXlAcTokenRate(value)
      if (active) active.indices[nonzero] = p
      nonzero++
      const decoded = Math.abs(value) === 1 ? Math.sign(value) * bias : value - 0.145 / value
      output[p] = decoded * step
    }
    if (active) active.count = nonzero
    return { nonzero, rate }
  }
  // DCT16 consumes each rounded token immediately; reconstruct its error in
  // the same pass instead of staging tokens in the error plane first.
  const quantizeAndReconstructDct16Ac = (
    transformed: Float32Array,
    matrix: Float64Array,
    scale: number,
    channel: number,
    integers: Int16Array,
    errors: Float64Array,
  ): boolean => {
    const bias = defaultJpegXlQuantizationBiases[channel] ?? 1,
      weight = channel === 1 ? currentAcRateWeightY : acRateWeightChroma,
      unitThreshold = bias / 2 + (1.5 * weight) / bias,
      pairThreshold =
        (bias + acCentroidTwo) / 2 + (weight * (acPenaltyTwo - 3)) / (2 * (acCentroidTwo - bias)),
      offset = channel * 256
    for (let p = 0; p < 256; p++) {
      if (p >>> 4 < 2 && (p & 15) < 2) continue
      const step = scale * (matrix[p] ?? 0),
        coefficient = transformed[p] ?? 0,
        normalized = coefficient / step,
        magnitude = Math.abs(normalized)
      let value: number
      if (magnitude <= bias / 2) value = normalized < 0 ? -0 : 0
      else if (magnitude < 1 && Math.abs(magnitude - unitThreshold) > 64 * Number.EPSILON) {
        const rounded = magnitude > unitThreshold ? 1 : 0
        value = normalized < 0 ? -rounded : rounded
      } else if (
        magnitude >= 1 &&
        magnitude < 2 &&
        Math.abs(magnitude - pairThreshold) >
          64 * Number.EPSILON * Math.max(1, Math.abs(pairThreshold))
      ) {
        const rounded = magnitude > pairThreshold ? 2 : 1
        value = normalized < 0 ? -rounded : rounded
      } else {
        const lower = Math.floor(magnitude),
          upper = lower + 1,
          lowValue =
            lower === 0
              ? 0
              : lower === 1
                ? bias
                : lower === 2
                  ? acCentroidTwo
                  : lower - 0.145 / lower,
          highValue = upper === 1 ? bias : upper === 2 ? acCentroidTwo : upper - 0.145 / upper,
          lowCost =
            (magnitude - lowValue) ** 2 +
            weight *
              (lower === 0
                ? 0
                : lower === 1
                  ? 3
                  : lower === 2
                    ? acPenaltyTwo
                    : jpegXlAcTokenRate(lower)),
          highCost =
            (magnitude - highValue) ** 2 +
            weight * (upper === 1 ? 3 : upper === 2 ? acPenaltyTwo : jpegXlAcTokenRate(upper)),
          rounded = highCost < lowCost ? upper : lower
        value = normalized < 0 ? -rounded : rounded
      }
      if (Math.abs(value) > 4095) return false
      integers[offset + p] = value
      const reconstructed =
        value === 0 ? 0 : Math.abs(value) === 1 ? Math.sign(value) * bias : value - 0.145 / value
      errors[offset + p] = coefficient - reconstructed * step
    }
    return true
  }
  // Progressive low-palette texture has no moderate photo filter model. Applying
  // its two EPF passes anyway loses fine colored detail in the public texture test.
  const progressiveOpaque = sdrOpaqueColor && progressive
  const epfMaximumSharpness = !progressiveOpaque && (opaqueSdrInput || channels !== 4) ? 3 : 2
  const refinementFirstChannel = progressiveOpaque ? 1 : 0
  const refinementEndChannel = progressiveOpaque ? 2 : 3
  let sharpnessMap: Uint8Array | undefined
  if (
    strategyMap &&
    distance >= 2 &&
    (progressiveOpaque
      ? moderateSdrDc
      : opaqueSdrInput || channels !== 4 || (effort >= 7 && moderateSdrDc)) &&
    colorTransfer.kind === 'srgb' &&
    primaryCode === 1
  ) {
    sharpnessMap = optionalBlockMap()
  }
  if (strategyMap) {
    const alternatePolicy = strategyPolicy === 'rate-distortion'
    const errors = allocateJpegXlArray(memory, Float32Array, 3)
    const baselineErrors = allocateJpegXlArray(memory, Float32Array, 3)
    const coefficientErrors = allocateJpegXlArray(memory, Float32Array, 64)
    // Compare estimated token cost only when every coding channel's reconstructed
    // error is no worse than DCT8. Hornuss is not orthogonal, so its error is
    // reconstructed algebraically; rectangular halves have half-block weights.
    const measureStrategy = (
      strategy: number,
      localScale: number,
      maximumBits = Infinity,
    ): number => {
      let bits = 0
      for (let channel = 0; channel < 3; channel++) {
        const plane = planes[channel],
          table = strategyTables(strategy)[channel],
          scale = channel === 0 ? localScale * xAc : channel === 2 ? localScale * bAc : localScale
        if (!plane || !table) throw invalidInput('Missing strategy plane')
        transform(strategy, plane)
        let squared = 0,
          nonzero = 0,
          lastNonzero = 0
        coefficientErrors[0] = 0
        for (let position = 1; position < 64; position++) {
          const step = scale * (table[position] ?? 0)
          const value = quantizeAc((transformed[position] ?? 0) / step, channel)
          if (Math.abs(value) > 4095) return Infinity
          const decoded =
            value === 0
              ? 0
              : Math.abs(value) === 1
                ? Math.sign(value) * (defaultJpegXlQuantizationBiases[channel] ?? 1)
                : value - 0.145 / value
          const error = (transformed[position] ?? 0) - decoded * step
          coefficientErrors[position] = error
          squared +=
            error * error * ((strategy === 12 || strategy === 13) && position !== 8 ? 0.5 : 1)
          if (value !== 0) {
            bits += jpegXlAcTokenRate(value)
            if (alternatePolicy) {
              nonzero++
              lastNonzero = Math.max(lastNonzero, naturalAcScanRank[position] ?? 0)
            }
          }
        }
        // The alternate estimate includes zero tokens up to the final nonzero.
        if (alternatePolicy) bits += 0.4 * (lastNonzero - nonzero)
        if (strategy === 1) {
          squared = 0
          const c01 = coefficientErrors[1] ?? 0,
            c10 = coefficientErrors[8] ?? 0,
            c11 = coefficientErrors[9] ?? 0
          for (let cellY = 0; cellY < 2; cellY++)
            for (let cellX = 0; cellX < 2; cellX++) {
              const mean =
                (cellY === 0 ? c01 : -c01) +
                (cellX === 0 ? c10 : -c10) +
                (cellX === cellY ? c11 : -c11)
              let sum = 0,
                squares = 0
              for (let y = 0; y < 4; y++)
                for (let x = 0; x < 4; x++) {
                  if (x === 0 && y === 0) continue
                  const error = coefficientErrors[(cellY + y * 2) * 8 + cellX + x * 2] ?? 0
                  sum += error
                  squares += error * error
                }
              const center = mean - sum / 16
              squared += (squares + 2 * center * sum + 16 * center * center) / 64
            }
        }
        errors[channel] = squared
        // The ordinary selector requires every channel to fit the DCT8 error
        // and the complete token rate to beat its incumbent. Later channels
        // cannot repair a failed channel or lower a nonnegative partial rate.
        if (
          !alternatePolicy &&
          strategy !== 0 &&
          ((errors[channel] ?? Infinity) > (baselineErrors[channel] ?? 0) + 1e-12 ||
            bits + 2 >= maximumBits)
        )
          return Infinity
      }
      return bits
    }
    for (let y = 0; y < blocksHigh; y++) {
      for (let x = 0; x < blocksWide; x++) {
        fillCorrelated(x, y)
        const index = y * blocksWide + x
        let localScale = 65536 / globalScale / (quantizationMap[index] ?? quantAc)
        errors.fill(Infinity)
        let baselineBits = measureStrategy(0, localScale)
        // Refine excessive loss of local contrast before choosing a transform. Mean-normalized
        // DCT energy equals pixel variance. The floors avoid spending bits on
        // tiny residuals, including decorrelated X chroma.
        // One bounded refinement retains the existing quantizer as the fallback.
        if (effort >= 7 && (channels === 3 || sdrOpaqueColor) && distance > 1 && distance < 5) {
          let relativeError = 0
          // Progressive passes retain chroma precision; refine their luminance
          // contrast without promoting small decorrelated chroma residuals to Q8.
          for (let channel = refinementFirstChannel; channel < refinementEndChannel; channel++) {
            const plane = planes[channel]
            if (!plane) throw invalidInput('Missing refinement channel')
            let sum = 0,
              squares = 0
            for (let position = 0; position < 64; position++) {
              const sample = plane[position] ?? 0
              sum += sample
              squares += sample * sample
            }
            const variance = Math.max(0, squares / 64 - (sum / 64) ** 2)
            relativeError = Math.max(
              relativeError,
              (errors[channel] ?? 0) / (variance + (channel === 0 ? 0.00000001 : 0.000001)),
            )
          }
          const current = quantizationMap[index] ?? quantAc
          const target = Math.min(8, Math.ceil(current * Math.sqrt(relativeError / 0.04)))
          // Fade toward the surrounding quality ranges without a large endpoint jump.
          const strength = Math.min(1, distance - 1, 5 - distance)
          const refined = current + Math.round(Math.max(0, target - current) * strength)
          if (refined > current) {
            quantizationMap[index] = refined
            localScale = 65536 / globalScale / refined
            baselineBits = measureStrategy(0, localScale)
          }
        }
        baselineErrors.set(errors)
        let best = 0,
          selectedError = baselineErrors[1] ?? 0
        if (alternatePolicy) {
          const baselineDistortion =
            2 * (baselineErrors[1] ?? 0) + (baselineErrors[0] ?? 0) + (baselineErrors[2] ?? 0)
          const lambda = (baselineDistortion * 2) / Math.max(8, baselineBits)
          let bestCost = baselineDistortion + lambda * baselineBits
          for (let candidate = 0; candidate < strategyCandidates.length; candidate++) {
            const strategy = strategyCandidates[candidate] ?? 0
            const bits = measureStrategy(strategy, localScale)
            const distortion =
              2 * (errors[1] ?? Infinity) + (errors[0] ?? Infinity) + (errors[2] ?? Infinity)
            const cost = distortion + lambda * (bits + 2)
            if (bits + 2 < baselineBits && cost < bestCost) {
              bestCost = cost
              best = strategy
              selectedError = errors[1] ?? 0
            }
          }
        } else {
          let bestBits = baselineBits
          for (let candidate = 0; candidate < strategyCandidates.length; candidate++) {
            const strategy = strategyCandidates[candidate] ?? 0
            const bits = measureStrategy(strategy, localScale, bestBits)
            if (
              bits + 2 < bestBits &&
              (errors[0] ?? Infinity) <= (baselineErrors[0] ?? 0) + 1e-12 &&
              (errors[1] ?? Infinity) <= (baselineErrors[1] ?? 0) + 1e-12 &&
              (errors[2] ?? Infinity) <= (baselineErrors[2] ?? 0) + 1e-12
            ) {
              bestBits = bits
              best = strategy
              selectedError = errors[1] ?? 0
            }
          }
        }
        strategyMap[index] = best
        if (sharpnessMap) {
          // Map quantization RMS through the normative EPF sigma relationship.
          // 1.17157287525381 is 4 - 2*sqrt(2); development calibration caps strength at 3.
          sharpnessMap[index] = Math.min(
            epfMaximumSharpness,
            Math.round(
              (Math.sqrt(selectedError) * 255 * 7 * 1.17157287525381) / (localScale * 0.46),
            ),
          )
        }
      }
      yield
    }
    memory.release(errors)
    memory.release(baselineErrors)
    memory.release(coefficientErrors)
  }
  if (sharpnessMap) {
    let active = 0
    for (const sharpness of sharpnessMap) active += sharpness > 0 ? 1 : 0
    if (active * 2 < sharpnessMap.length) {
      memory.release(sharpnessMap)
      sharpnessMap = undefined
    }
  }

  // Preserve original selected transforms and DC. The allocation budget belongs
  // to output X0/half-Y; the source scores came from the unchanged original pass.
  if (sourceScores && strategyMap && hasFineAllocationVariation(sourceScores)) {
    let rates: Float64Array | undefined
    try {
      const blocks = blocksWide * blocksHigh
      rates = allocateJpegXlArray(memory, Float64Array, blocks * 9)
      for (let by = 0; by < blocksHigh; by++) {
        for (let bx = 0; bx < blocksWide; bx++) {
          fillCorrelated(bx, by)
          currentAcRateWeightY *= 0.5
          const index = by * blocksWide + bx,
            strategy = strategyMap[index] ?? 0
          const oldQ = quantizationMap[index] ?? quantAc
          const firstQ = strategy === 0 ? 4 : oldQ,
            lastQ = strategy === 0 ? 12 : oldQ
          const tables = strategyTables(strategy)
          for (let channel = 0; channel < 3; channel++) {
            const plane = planes[channel],
              table = tables[channel]
            if (!plane || !table) throw invalidJpegXlInput('Missing AQ source transform')
            transform(strategy, plane)
            for (let q = firstQ; q <= lastQ; q++) {
              const slot = index * 9 + (strategy === 0 ? q - 4 : 0)
              let cost = rates[slot] ?? 0
              const scale = (65536 / globalScale / q) * (channel === 0 ? 0.8 ** -2 : 1)
              for (let p = 1; p < 64; p++) {
                const magnitude = Math.abs(
                  quantizeAc((transformed[p] ?? 0) / (scale * (table[p] ?? 0)), channel),
                )
                if (magnitude) cost += jpegXlAcTokenRate(magnitude)
              }
              rates[slot] = cost
            }
          }
          if (strategy !== 0)
            for (let q = 1; q < 9; q++) rates[index * 9 + q] = rates[index * 9] ?? 0
        }
        yield
      }
      // Keep the research control's complete-group summation order.
      let baselineRate = 0
      const groupsAcross = Math.ceil(blocksWide / 32),
        groupsDown = Math.ceil(blocksHigh / 32)
      for (let gy = 0; gy < groupsDown; gy++)
        for (let gx = 0; gx < groupsAcross; gx++)
          for (let y = gy * 32; y < Math.min(blocksHigh, gy * 32 + 32); y++)
            for (let x = gx * 32; x < Math.min(blocksWide, gx * 32 + 32); x++) {
              const i = y * blocksWide + x
              baselineRate += rates[i * 9 + (quantizationMap[i] ?? quantAc) - 4] ?? 0
            }
      let weightedLogError = 0
      for (let i = 0; i < blocks; i++)
        weightedLogError +=
          (rates[i * 9 + (quantizationMap[i] ?? quantAc) - 4] ?? 0) *
          Math.log((sourceScores[i] ?? 0) + 1e-6)
      weightedLogError /= baselineRate
      const choose = (shift: number, apply = false): number => {
        let cost = 0
        for (let i = 0; i < blocks; i++) {
          const oldQ = quantizationMap[i] ?? quantAc
          const q =
            strategyMap?.[i] === 0
              ? Math.max(
                  4,
                  Math.min(
                    12,
                    Math.round(
                      oldQ *
                        Math.exp(
                          0.5 * (Math.log((sourceScores?.[i] ?? 0) + 1e-6) - weightedLogError) +
                            shift,
                        ),
                    ),
                  ),
                )
              : oldQ
          cost += rates?.[i * 9 + q - 4] ?? 0
          if (apply) quantizationMap[i] = q
        }
        return cost
      }
      let low = -8,
        high = 8
      const budget = baselineRate * 0.94
      if (baselineRate > 0 && choose(low) <= budget) {
        for (let iteration = 0; iteration < 24; iteration++) {
          const middle = (low + high) / 2
          if (choose(middle) <= budget) low = middle
          else high = middle
          yield
        }
        choose(low, true)
        xScale = 0
        xAc = 0.8 ** -2
        bScale = 1
        bAc = 1.25
        acRateWeightY = 0.05
        fineAcRateWeightY = 0.025
      }
    } catch (error) {
      rethrowJpegXlNonLimitError(error)
      // Optional scratch failed before any Q or output policy was changed.
    } finally {
      if (rates) memory.release(rates)
    }
  }
  if (sourceScores) {
    memory.release(sourceScores)
    sourceScores = undefined
  }

  const groupsAcross = Math.ceil(blocksWide / 32)
  // Estimate transform cost from natural-order hybrid tokens, zeros and nonzero counts.
  // A cone alternative needs a complete 2x2 block window, at any image size.
  const dct16Eligible =
    (coarse || coneSearch) && blocksWide >= 2 && blocksHigh >= 2 && strategyMap !== undefined
  const dct16Planes = dct16Eligible
    ? Array.from({ length: 3 }, () => allocateJpegXlArray(memory, Float32Array, 256))
    : undefined
  const dct16Intermediate = dct16Eligible
    ? allocateJpegXlArray(memory, Float32Array, 256)
    : undefined
  const dct16Transformed = dct16Eligible
    ? Array.from({ length: 3 }, () => allocateJpegXlArray(memory, Float32Array, 256))
    : undefined
  const fillDct16 = (blockX: number, blockY: number, correlated: boolean): void => {
    if (!dct16Planes) throw invalidInput('Missing DCT16 tile')
    for (let dy = 0; dy < 2; dy++)
      for (let dx = 0; dx < 2; dx++) {
        if (correlated) fillCorrelated(blockX + dx, blockY + dy)
        else fill(blockX + dx, blockY + dy)
        for (let channel = 0; channel < 3; channel++) {
          const source = planes[channel],
            destination = dct16Planes[channel]
          if (!source || !destination) throw invalidInput('Missing DCT16 color')
          for (let y = 0; y < 8; y++)
            for (let x = 0; x < 8; x++)
              destination[(dy * 8 + y) * 16 + dx * 8 + x] = source[y * 8 + x] ?? 0
        }
      }
  }
  if (dct16Eligible && dct16Planes && dct16Intermediate && dct16Transformed && strategyMap) {
    const counts = allocateJpegXlArray(memory, Uint32Array, 3 * 9 * 256),
      totals = allocateJpegXlArray(memory, Uint32Array, 3 * 9)
    const costs = allocateJpegXlArray(memory, Float64Array, 3 * 9 * 256)
    const quantized8 = allocateJpegXlArray(memory, Int16Array, 3 * 64),
      quantized16 = allocateJpegXlArray(memory, Int16Array, 3 * 256)
    const error8 = allocateJpegXlArray(memory, Float64Array, 3 * 64),
      error16 = allocateJpegXlArray(memory, Float64Array, 3 * 256)
    const baselineError = allocateJpegXlArray(memory, Float64Array, 3),
      candidateError = allocateJpegXlArray(memory, Float64Array, 3)
    const coneStrategy = coneSearch
    // DCT8 AC errors have been accumulated before DC uses this scratch. The next
    // DCT8 quantization overwrites them before reading any AC error again.
    const coneDcErrors = coneStrategy ? error8 : undefined
    const sourceDcErrors = coneDcErrors
    const dc16 = allocateJpegXlArray(memory, Int32Array, 3 * 4),
      dcErrors = allocateJpegXlArray(memory, Float64Array, 3)
    const order8 = allocateJpegXlArray(memory, Uint16Array, 64),
      order16 = allocateJpegXlArray(memory, Uint16Array, 256)
    for (let position = 0; position < 64; position++)
      order8[naturalAcScanRank[position] ?? 0] = position
    let nextOrder = 4
    for (let diagonal = 0; diagonal < 31; diagonal++)
      for (let step = 0; step <= diagonal; step++) {
        let x = step,
          y = diagonal - step
        if ((diagonal & 1) !== 0) [x, y] = [y, x]
        if (x >= 16 || y >= 16) continue
        if (x < 2 && y < 2) order16[y * 2 + x] = y * 16 + x
        else order16[nextOrder++] = y * 16 + x
      }
    if (nextOrder !== 256) throw invalidInput('DCT16 rate order incomplete')
    const config = { splitExponent: 3, msbInToken: 1, lsbInToken: 0 }
    const decoded = (value: number, channel: number): number =>
      value === 0
        ? 0
        : Math.abs(value) === 1
          ? Math.sign(value) * (defaultJpegXlQuantizationBiases[channel] ?? 1)
          : value - 0.145 / value
    const tokens = (
      values: Int16Array,
      channel: number,
      order: Uint16Array,
      area: number,
      learn: boolean,
    ): number => {
      const offset = channel * order.length
      let last = area - 1,
        nonzero = 0,
        bits = 0
      for (let scan = area; scan < order.length; scan++)
        if ((values[offset + (order[scan] ?? 0)] ?? 0) !== 0) {
          last = scan
          nonzero++
        }
      const countPacked = encodeHybridUintPacked(nonzero, config),
        countContext = channel * 9 + 8
      if (learn) {
        const at = countContext * 256 + (countPacked & 255)
        counts[at] = (counts[at] ?? 0) + 1
        totals[countContext] = (totals[countContext] ?? 0) + 1
      } else
        bits += (costs[countContext * 256 + (countPacked & 255)] ?? 16) + ((countPacked >>> 8) & 31)
      for (let scan = area; scan <= last; scan++) {
        const value = values[offset + (order[scan] ?? 0)] ?? 0,
          packed = encodeHybridUintPacked(packSigned(value), config),
          context = channel * 9 + Math.min(7, Math.floor(scan / area / 8))
        if (learn) {
          const at = context * 256 + (packed & 255)
          counts[at] = (counts[at] ?? 0) + 1
          totals[context] = (totals[context] ?? 0) + 1
        } else bits += (costs[context * 256 + (packed & 255)] ?? 16) + ((packed >>> 8) & 31)
      }
      return bits
    }
    const quantize8 = (x: number, y: number): void => {
      fillCorrelated(x, y)
      const scale = 65536 / globalScale / (quantizationMap[y * blocksWide + x] ?? quantAc)
      for (let channel = 0; channel < 3; channel++) {
        const plane = planes[channel],
          table = defaultJpegXlDct8Dequantization[channel],
          acScale = channel === 0 ? scale * xAc : channel === 2 ? scale * bAc : scale
        if (!plane || !table) throw invalidInput('Missing baseline DCT8')
        forwardJpegXlDct8(plane, intermediate, transformed)
        quantized8[channel * 64] = 0
        error8[channel * 64] = 0
        for (let position = 1; position < 64; position++) {
          const step = acScale * (table[position] ?? 0),
            value = quantizeAc((transformed[position] ?? 0) / step, channel)
          if (Math.abs(value) > 4095)
            throw unsupportedOperation('JPEG XL DCT8 AC coefficient exceeds 4095')
          quantized8[channel * 64 + position] = value
          error8[channel * 64 + position] =
            (transformed[position] ?? 0) - decoded(value, channel) * step
        }
      }
    }
    for (let y = 0; y < blocksHigh; y++) {
      for (let x = 0; x < blocksWide; x++)
        if (strategyMap[y * blocksWide + x] === 0) {
          quantize8(x, y)
          for (let channel = 0; channel < 3; channel++) tokens(quantized8, channel, order8, 1, true)
        }
      yield
    }
    for (let context = 0; context < 27; context++)
      for (let token = 0; token < 256; token++)
        costs[context * 256 + token] = Math.log2(
          ((totals[context] ?? 0) + 256) / ((counts[context * 256 + token] ?? 0) + 1),
        )
    const resampleScale =
      1 / (Math.cos(Math.PI / 32) * Math.cos(Math.PI / 16) * Math.cos(Math.PI / 8))
    for (let y = 0; y + 1 < blocksHigh; y += 2) {
      for (let x = 0; x + 1 < blocksWide; x += 2) {
        const at = y * blocksWide + x
        if (
          strategyMap[at] !== 0 ||
          strategyMap[at + 1] !== 0 ||
          strategyMap[at + blocksWide] !== 0 ||
          strategyMap[at + blocksWide + 1] !== 0
        )
          continue
        // Preserve the original selector's complete choice before considering a
        // cone candidate on a tile that otherwise retains its four DCT8 blocks.
        for (let pass = 0; pass < (coneStrategy ? 2 : 1); pass++) {
          const addStrategyError =
            pass === 0 ? addJpegXlCodingStrategyError : addJpegXlConeStrategyError
          baselineError.fill(0)
          const tile = Math.floor(y / 8) * colorTilesAcross + Math.floor(x / 8),
            ratioX = (correlationX[tile] ?? 0) / 84,
            ratioB = (correlationB[tile] ?? 0) / 84
          let baselineBits = 0
          for (let dy = 0; dy < 2; dy++)
            for (let dx = 0; dx < 2; dx++) {
              quantize8(x + dx, y + dy)
              for (let channel = 0; channel < 3; channel++)
                baselineBits += tokens(quantized8, channel, order8, 1, false)
              for (let position = 1; position < 64; position++) {
                const ey = error8[64 + position] ?? 0,
                  ex = (error8[position] ?? 0) + ratioX * ey,
                  eb = (error8[128 + position] ?? 0) + ratioB * ey
                addStrategyError(ex, ey, eb, 0.25, baselineError)
              }
              fill(x + dx, y + dy)
              for (let channel = 0; channel < 3; channel++) {
                const plane = planes[channel],
                  component = components[channel]
                if (!plane || !component) throw invalidInput('Missing baseline DC')
                let sum = 0
                for (let p = 0; p < 64; p++) sum += plane[p] ?? 0
                const error =
                  sum / 64 -
                  (component.coefficients[(y + dy) * blocksWide + x + dx] ?? 0) *
                    effectiveDistance *
                    (dcQuantization[channel] ?? 0)
                if (sourceDcErrors) sourceDcErrors[channel] = error
                else baselineError[channel] = (baselineError[channel] ?? 0) + (error * error) / 4
              }
              if (sourceDcErrors)
                addStrategyError(
                  sourceDcErrors[0] ?? 0,
                  sourceDcErrors[1] ?? 0,
                  sourceDcErrors[2] ?? 0,
                  0.25,
                  baselineError,
                )
            }
          fillDct16(x, y, false)
          for (let channel = 0; channel < 3; channel++) {
            const plane = dct16Planes[channel],
              coefficients = dct16Transformed[channel]
            if (!plane || !coefficients) throw invalidInput('Missing candidate DC')
            forwardJpegXlDct16Lf(plane, dct16Intermediate, coefficients)
            const c00 = coefficients[0] ?? 0,
              c10 = (coefficients[16] ?? 0) / resampleScale,
              c01 = (coefficients[1] ?? 0) / resampleScale,
              c11 = (coefficients[17] ?? 0) / (resampleScale * resampleScale),
              step = effectiveDistance * (dcQuantization[channel] ?? 0)
            const a = Math.round((c00 + c10 + c01 + c11) / step),
              b = Math.round((c00 - c10 + c01 - c11) / step),
              c = Math.round((c00 + c10 - c01 - c11) / step),
              d = Math.round((c00 - c10 - c01 + c11) / step)
            dc16[channel * 4] = a
            dc16[channel * 4 + 1] = b
            dc16[channel * 4 + 2] = c
            dc16[channel * 4 + 3] = d
            const e0 = c00 - ((a + b + c + d) * step) / 4
            const e1 = (coefficients[16] ?? 0) - ((a - b + c - d) * step * resampleScale) / 4
            const e2 = (coefficients[1] ?? 0) - ((a + b - c - d) * step * resampleScale) / 4
            const e3 =
              (coefficients[17] ?? 0) - ((a - b - c + d) * step * resampleScale * resampleScale) / 4
            dcErrors[channel] = e0 * e0 + e1 * e1 + e2 * e2 + e3 * e3
            if (coneDcErrors) {
              coneDcErrors[channel] = e0
              coneDcErrors[channel + 3] = e1
              coneDcErrors[channel + 6] = e2
              coneDcErrors[channel + 9] = e3
            }
          }
          if (coneDcErrors) {
            dcErrors.fill(0)
            for (let frequency = 0; frequency < 4; frequency++)
              addStrategyError(
                coneDcErrors[frequency * 3] ?? 0,
                coneDcErrors[frequency * 3 + 1] ?? 0,
                coneDcErrors[frequency * 3 + 2] ?? 0,
                1,
                dcErrors,
              )
          }
          // AC adds nonnegative squared error. No quantizer can repair DC
          // that already exceeds this candidate's original channel bounds.
          if (
            (dcErrors[0] ?? Infinity) > (baselineError[0] ?? 0) + 1e-15 ||
            (dcErrors[1] ?? Infinity) > (baselineError[1] ?? 0) + 1e-15 ||
            (dcErrors[2] ?? Infinity) > (baselineError[2] ?? 0) + 1e-15
          )
            continue
          fillDct16(x, y, true)
          for (let channel = 0; channel < 3; channel++) {
            const plane = dct16Planes[channel],
              coefficients = dct16Transformed[channel]
            if (!plane || !coefficients) throw invalidInput('Missing candidate AC')
            forwardJpegXlDct16(plane, dct16Intermediate, coefficients)
          }
          let bestBits = baselineBits * 0.97 - 2,
            bestQuantizer = 0
          for (let quantizerIndex = 0; quantizerIndex < dct16Quantizers.length; quantizerIndex++) {
            const quantizer = dct16Quantizers[quantizerIndex] ?? 4
            const scale = 65536 / globalScale / quantizer
            let inRange = true
            quantized16.fill(0)
            error16.fill(0)
            candidateError.set(dcErrors)
            for (let channelPosition = 0; channelPosition < 3; channelPosition++) {
              const channel = channelPosition === 0 ? 1 : channelPosition === 1 ? 0 : 2
              const coefficients = dct16Transformed[channel],
                table = defaultJpegXlDct16Dequantization[channel],
                acScale = channel === 0 ? scale * xAc : channel === 2 ? scale * bAc : scale
              if (!coefficients || !table) throw invalidInput('Missing DCT16 matrix')
              if (coarse || originalDarkAc) {
                inRange = quantizeAndReconstructDct16Ac(
                  coefficients,
                  table,
                  acScale,
                  channel,
                  quantized16,
                  error16,
                )
              } else {
                for (let p = 0; p < 256; p++) {
                  if (p >>> 4 < 2 && (p & 15) < 2) continue
                  const step = acScale * (table[p] ?? 0),
                    value = quantizeAc((coefficients[p] ?? 0) / step, channel)
                  if (Math.abs(value) > 4095) {
                    inRange = false
                    break
                  }
                  quantized16[channel * 256 + p] = value
                  error16[channel * 256 + p] =
                    (coefficients[p] ?? 0) - decoded(value, channel) * step
                }
              }
              if (!inRange) break
              // In the coding-channel selector, luminance error is independent
              // of chroma. Preserve its exact final accumulation before rejecting
              // a quantizer, avoiding both remaining channel quantizations.
              if (pass === 0 && channel === 1) {
                let luminanceError = dcErrors[1] ?? 0
                for (let p = 0; p < 256; p++) {
                  const error = error16[256 + p] ?? 0
                  luminanceError += error * error
                }
                if (luminanceError > (baselineError[1] ?? 0) + 1e-15) {
                  inRange = false
                  break
                }
              }
            }
            if (!inRange) continue
            for (let p = 0; p < 256; p++) {
              const ey = error16[256 + p] ?? 0,
                ex = (error16[p] ?? 0) + ratioX * ey,
                eb = (error16[512 + p] ?? 0) + ratioB * ey
              addStrategyError(ex, ey, eb, 1, candidateError)
            }
            if (
              (candidateError[0] ?? Infinity) > (baselineError[0] ?? 0) + 1e-15 ||
              (candidateError[1] ?? Infinity) > (baselineError[1] ?? 0) + 1e-15 ||
              (candidateError[2] ?? Infinity) > (baselineError[2] ?? 0) + 1e-15
            )
              continue
            let bits = 0
            for (let channel = 0; channel < 3; channel++)
              bits += tokens(quantized16, channel, order16, 4, false)
            if (bits < bestBits) {
              bestBits = bits
              bestQuantizer = quantizer
            }
          }
          if (bestQuantizer === 0) continue
          for (let dy = 0; dy < 2; dy++)
            for (let dx = 0; dx < 2; dx++) {
              const index = (y + dy) * blocksWide + x + dx
              strategyMap[index] = 4
              quantizationMap[index] = bestQuantizer
              for (let channel = 0; channel < 3; channel++) {
                const component = components[channel]
                if (!component) throw invalidInput('Missing selected DC')
                component.coefficients[index] = dc16[channel * 4 + dy * 2 + dx] ?? 0
              }
            }
          break
        }
      }
      yield
    }
    for (const scratch of [
      counts,
      totals,
      costs,
      quantized8,
      quantized16,
      error8,
      error16,
      baselineError,
      candidateError,
      dc16,
      dcErrors,
      order8,
      order16,
    ])
      memory.release(scratch)
  }
  if (originalPhotoAc && distance < 2) {
    bScale = 1
    bAc = 1.25
  }
  const hasDct16 = strategyMap?.includes(4) ?? false
  let groupCoefficientOffsets = hasDct16
    ? allocateJpegXlArray(memory, Int32Array, 32 * 32)
    : undefined
  // The libjxl policy supplies its own AC groups; the established group scratch stays unused.
  const acStorage: Int16Array[] = libjxl
    ? []
    : Array.from({ length: 3 }, () => allocateJpegXlArray(memory, Int16Array, 32 * 32 * 64))
  let largePlanes: readonly [Float32Array, Float32Array, Float32Array] | undefined
  let largeTransformed: readonly [Float32Array, Float32Array, Float32Array] | undefined
  let largeIntermediate: Float32Array | undefined
  function* prepareLargeMenus(
    largeSelector: JpegXlLargeSelector,
    sourceStrategies: Int32Array,
    dc: readonly [Int32Array, Int32Array, Int32Array],
    scratch: ArrayBufferView[],
    coherent?: JpegXlLargeMenuInput['coherent'],
  ): Generator<void, void, undefined> {
    const linearTile = memory.allocate(Float64Array, 34 * 34 * 3)
    scratch.push(linearTile)
    const weightMatrix = memory.allocate(Float64Array, 9)
    scratch.push(weightMatrix)
    weightMatrix.set(matrix)
    const ratios = memory.allocate(Float64Array, 16)
    scratch.push(ratios)
    yield* prepareJpegXlLargeMenus({
      memory,
      ...(coherent ? { coherent } : {}),
      blocksWide,
      blocksHigh,
      globalScale,
      strategyMap: sourceStrategies,
      quantizationMap,
      dc,
      dcFactors: [
        effectiveDistance * (dcQuantization[0] ?? 0),
        effectiveDistance * (dcQuantization[1] ?? 0),
        effectiveDistance * (dcQuantization[2] ?? 0),
      ],
      correlationX,
      correlationB,
      smoothDc: smoothColorDc,
      fill8: (correlated, x, y) => {
        if (correlated) fillCorrelated(x, y)
        else fill(x, y)
        return planes
      },
      quantizeAc,
      ...(coarse || originalDarkAc
        ? { quantizeLargeAc, quantizeAndReconstructLargeAc, monotonicLargeZeros: true }
        : {}),
      fillWeights: (blockX, blockY, output) => {
        for (let y = 0; y < 34; y++) {
          const sourceY = Math.max(0, Math.min(height - 1, blockY * 8 + y - 1))
          for (let x = 0; x < 34; x++) {
            const sourceX = Math.max(0, Math.min(width - 1, blockX * 8 + x - 1)),
              source = (sourceY * width + sourceX) * channels,
              destination = (y * 34 + x) * 3
            linearTile[destination] = transfer[pixels[source] ?? 0] ?? 0
            linearTile[destination + 1] = transfer[pixels[source + 1] ?? 0] ?? 0
            linearTile[destination + 2] = transfer[pixels[source + 2] ?? 0] ?? 0
          }
        }
        for (let y = 0; y < 4; y++)
          for (let x = 0; x < 4; x++)
            ratios[y * 4 + x] =
              (correlationX[
                Math.floor((blockY + y) / 8) * colorTilesAcross + Math.floor((blockX + x) / 8)
              ] ?? 0) / 84
        fillJpegXlLargeSourceWeights(linearTile, weightMatrix, ratios, output)
      },
      learnBaselineCount: (nonzero, channel) => largeSelector.learnBaselineCount(nonzero, channel),
      addWindow: (index, menu) => largeSelector.addWindow(index, menu),
      // Preparation yields each tile row to the caller's cancellation checks.
      check: () => {},
    })
  }
  const commitLargeSelection = (
    selected: JpegXlLargeSelection,
    strategies: Int32Array,
    dc: readonly [Int32Array, Int32Array, Int32Array],
  ): void => {
    const windowsAcross = Math.floor(blocksWide / 4),
      [xDc, yDc, bDc] = dc
    for (let wy = 0; wy < Math.floor(blocksHigh / 4); wy++)
      for (let wx = 0; wx < windowsAcross; wx++) {
        const dcOffset = (wy * windowsAcross + wx) * 48
        for (let y = 0; y < 4; y++)
          for (let x = 0; x < 4; x++) {
            const at = (wy * 4 + y) * blocksWide + wx * 4 + x,
              strategy = selected.map.strategy[at] ?? 0
            if (strategy === 0) continue
            strategies[at] = strategy
            const cell = y * 4 + x
            xDc[at] = selected.compactDc[dcOffset + 16 + cell] ?? 0
            yDc[at] = selected.compactDc[dcOffset + cell] ?? 0
            bDc[at] = selected.compactDc[dcOffset + 32 + cell] ?? 0
          }
      }
    quantizationMap.set(selected.quantizationMap)
  }
  const allocateLargeScratch = (retained: ArrayBufferView[]) => {
    const allocateTile = (): Float32Array => {
      const tile = memory.allocate(Float32Array, 1024)
      retained.push(tile)
      return tile
    }
    largePlanes = [allocateTile(), allocateTile(), allocateTile()]
    largeTransformed = [allocateTile(), allocateTile(), allocateTile()]
    largeIntermediate = allocateTile()
    if (!groupCoefficientOffsets) {
      groupCoefficientOffsets = memory.allocate(Int32Array, 32 * 32)
      retained.push(groupCoefficientOffsets)
    }
    return [largePlanes, largeTransformed, largeIntermediate] as const
  }
  const largeColorGeometry =
    originalPhotoAc &&
    // Preserve preceding geometry after a LIMIT instead of searching four larger optional maps.
    !optionalBlockMapRefused &&
    blocksWide >= 4 &&
    blocksHigh >= 4 &&
    matrix === defaultForwardMatrix &&
    xScale === 2 &&
    bScale === 2
  if (largeColorGeometry && distance >= 2 && distance <= 4 && strategyMap) {
    const scratch: ArrayBufferView[] = []
    const retained: ArrayBufferView[] = []
    let selector: JpegXlLargeSelector | undefined
    let selected: JpegXlLargeSelection | undefined
    try {
      const xDc = components[0]?.coefficients,
        yDc = components[1]?.coefficients,
        bDc = components[2]?.coefficients
      if (
        !(xDc instanceof Int32Array) ||
        !(yDc instanceof Int32Array) ||
        !(bDc instanceof Int32Array)
      )
        throw invalidInput('Missing large transform original DC')
      const largeSelector = createJpegXlLargeSelector(
        memory,
        blocksWide,
        blocksHigh,
        quantizationMap,
      )
      selector = largeSelector
      yield* prepareLargeMenus(largeSelector, strategyMap, [xDc, yDc, bDc], scratch)
      selector.finalize()
      selected = selector.select(1)
      if (selected.stats.selected > 0) {
        ;[largePlanes, largeTransformed, largeIntermediate] = allocateLargeScratch(retained)
        // Every optional buffer is admitted before changing the original geometry.
        // Commit all maps and DC without yielding, then release the complete menus.
        commitLargeSelection(selected, strategyMap, [xDc, yDc, bDc])
        retained.length = 0
      }
    } catch (error) {
      rethrowJpegXlNonLimitError(error)
      // Optional storage failed before the original maps or DC changed.
      largePlanes = undefined
      largeTransformed = undefined
      largeIntermediate = undefined
      if (!hasDct16) groupCoefficientOffsets = undefined
    } finally {
      selected?.release()
      selector?.release()
      for (const view of scratch) memory.release(view)
      for (const view of retained) memory.release(view)
    }
  }
  let rectanglePlanes = largePlanes?.map((plane) => plane.subarray(0, 512))
  let rectangleTransformed = largeTransformed?.map((plane) => plane.subarray(0, 512))
  let rectangleIntermediate = largeIntermediate?.subarray(0, 512)
  const fastAcInverse =
    effort === 1
      ? defaultJpegXlDct8Dequantization.map((table) => {
          const inverse = allocateJpegXlArray(memory, Float32Array, 64)
          for (let position = 1; position < 64; position++)
            inverse[position] = 1 / (effectiveDistance * (table[position] ?? 0))
          return inverse
        })
      : undefined
  const fillAcGroup = (
    group: number,
    activeStrategies: Int32Array | undefined = strategyMap,
    activeQ: Int32Array = quantizationMap,
  ): readonly VarDctCoefficientPlane[] => {
    const originX = (group % groupsAcross) * 32
    const originY = Math.floor(group / groupsAcross) * 32
    const blocksAcross = Math.min(32, blocksWide - originX)
    const blocksDown = Math.min(32, blocksHigh - originY)
    groupCoefficientOffsets?.fill(-1, 0, blocksAcross * blocksDown)
    let cursor = 0
    for (let y = 0; y < blocksDown; y++) {
      for (let x = 0; x < blocksAcross; x++) {
        const globalIndex = (originY + y) * blocksWide + originX + x,
          strategy = activeStrategies?.[globalIndex] ?? 0
        const transformWidth =
            strategy === 5 || strategy === 11 ? 4 : strategy === 4 || strategy === 10 ? 2 : 1,
          transformHeight =
            strategy === 5 || strategy === 10 ? 4 : strategy === 4 || strategy === 11 ? 2 : 1
        if (x % transformWidth !== 0 || y % transformHeight !== 0) continue
        const localIndex = y * blocksAcross + x,
          offset = groupCoefficientOffsets ? cursor : localIndex * 64
        if (groupCoefficientOffsets) {
          groupCoefficientOffsets[localIndex] = offset
          cursor += transformWidth * transformHeight * 64
        }
        const localScale = 65536 / globalScale / (activeQ[globalIndex] ?? quantAc)
        if (strategy === 5 || strategy === 10 || strategy === 11) {
          const sourcePlanes = strategy === 5 ? largePlanes : rectanglePlanes,
            transformedPlanes = strategy === 5 ? largeTransformed : rectangleTransformed,
            work = strategy === 5 ? largeIntermediate : rectangleIntermediate,
            tables =
              strategy === 5
                ? defaultJpegXlDct32Dequantization
                : defaultJpegXlRectangle32Dequantization,
            size = transformWidth * transformHeight * 64
          if (!sourcePlanes || !transformedPlanes || !work)
            throw invalidInput('Missing large transform group scratch')
          for (let dy = 0; dy < transformHeight; dy++)
            for (let dx = 0; dx < transformWidth; dx++) {
              fillCorrelated(originX + x + dx, originY + y + dy)
              for (let channel = 0; channel < 3; channel++) {
                const source = planes[channel],
                  destination = sourcePlanes[channel]
                if (!source || !destination)
                  throw invalidInput('Missing large transform source color')
                for (let py = 0; py < 8; py++)
                  for (let px = 0; px < 8; px++)
                    destination[(dy * 8 + py) * transformWidth * 8 + dx * 8 + px] =
                      source[py * 8 + px] ?? 0
              }
            }
          for (let channel = 0; channel < 3; channel++) {
            const source = sourcePlanes[channel],
              coefficients = transformedPlanes[channel],
              destination = acStorage[channel],
              table = tables[channel]
            if (!source || !coefficients || !destination || !table)
              throw invalidInput('Missing large transform group color')
            if (strategy === 5) forwardJpegXlDct32(source, work, coefficients)
            else forwardJpegXlRectangle32(source, work, coefficients, strategy === 11)
            destination.fill(0, offset, offset + size)
            for (let p = 0; p < size; p++) {
              if (p >>> 5 < (strategy === 5 ? 4 : 2) && (p & 31) < 4) continue
              const value = quantizeAc(
                (coefficients[p] ?? 0) / (localScale * (table[p] ?? 0)),
                channel,
              )
              if (Math.abs(value) > 4095) throw unsupportedOperation('Large transform AC range')
              destination[offset + p] = value
            }
          }
          continue
        }
        if (strategy === 4) {
          if (!dct16Planes || !dct16Intermediate || !dct16Transformed)
            throw invalidInput('Missing DCT16 group scratch')
          fillDct16(originX + x, originY + y, true)
          for (let channel = 0; channel < 3; channel++) {
            const plane = dct16Planes[channel],
              coefficients = dct16Transformed[channel],
              destination = acStorage[channel],
              table = defaultJpegXlDct16Dequantization[channel],
              scale =
                channel === 0 ? localScale * xAc : channel === 2 ? localScale * bAc : localScale
            if (!plane || !coefficients || !destination || !table)
              throw invalidInput('Missing DCT16 group color')
            forwardJpegXlDct16(plane, dct16Intermediate, coefficients)
            destination.fill(0, offset, offset + 256)
            for (let p = 0; p < 256; p++) {
              if (p >>> 4 < 2 && (p & 15) < 2) continue
              const value = quantizeAc((coefficients[p] ?? 0) / (scale * (table[p] ?? 0)), channel)
              if (Math.abs(value) > 4095) throw unsupportedOperation('DCT16 AC range')
              destination[offset + p] = value
            }
          }
          continue
        }
        fillCorrelated(originX + x, originY + y)

        for (let channel = 0; channel < 3; channel++) {
          const plane = planes[channel]
          const destination = acStorage[channel]
          const table = strategyTables(strategy)[channel]
          if (!plane || !destination || !table)
            throw invalidJpegXlInput('forward AC channel is missing')
          if (deferredDc) {
            const component = components[channel]
            if (!component) throw invalidJpegXlInput('forward DC channel is missing')
            let sum = 0
            for (let position = 0; position < 64; position++) sum += plane[position] ?? 0
            component.coefficients[(originY + y) * blocksWide + originX + x] = Math.round(
              sum / (64 * effectiveDistance * (dcQuantization[channel] ?? 0)),
            )
          }
          transform(strategy, plane)
          destination[offset] = 0
          const inverse = fastAcInverse?.[channel]
          const scale =
            channel === 0 ? localScale * xAc : channel === 2 ? localScale * bAc : localScale
          for (let position = 1; position < 64; position++) {
            const value = quantizeAc(
              inverse
                ? (transformed[position] ?? 0) * (inverse[position] ?? 0)
                : (transformed[position] ?? 0) / (scale * (table[position] ?? 0)),
              channel,
            )
            if (value < -4095 || value > 4095)
              throw unsupportedOperation('JPEG XL AC coefficient exceeds range')
            destination[offset + (position & 7) * 8 + (position >>> 3)] = value
          }
        }
      }
    }
    return acStorage.map((coefficients) => ({
      blocksPerLineForMcu: blocksAcross,
      blocksPerColumnForMcu: blocksDown,
      coefficients,
      ...(groupCoefficientOffsets
        ? { coefficientOffsets: groupCoefficientOffsets.subarray(0, blocksAcross * blocksDown) }
        : {}),
    }))
  }
  const passStorage = progressive
    ? acStorage.map(() => allocateJpegXlArray(memory, Int16Array, 32 * 32 * 64))
    : undefined
  const acCacheScope = memory.currentScope
  const retainedAcGroups: { group: number; planes: readonly VarDctCoefficientPlane[] }[] = []
  let retainAcGroups = false,
    nextAcCacheSlot = 0
  let unregisterAcCache: (() => void) | undefined
  const clearAcCache = (): void => {
    retainAcGroups = false
    for (const entry of retainedAcGroups) {
      for (const plane of entry.planes) memory.release(plane.coefficients)
      const offsets = entry.planes[0]?.coefficientOffsets
      if (offsets) memory.release(offsets)
    }
    retainedAcGroups.length = 0
    unregisterAcCache?.()
    unregisterAcCache = undefined
  }
  const reconstructAcGroup = (group: number): readonly VarDctCoefficientPlane[] => {
    if (!retainAcGroups) return fillAcGroup(group)
    for (const entry of retainedAcGroups) {
      if (entry.group !== group) continue
      // Consumers borrow the primary scratch, so inactive cached copies can be reclaimed safely.
      return entry.planes.map((plane, channel) => {
        const coefficients = acStorage[channel]
        if (!coefficients) throw invalidJpegXlInput('AC cache channel')
        const count = plane.blocksPerLineForMcu * plane.blocksPerColumnForMcu
        coefficients.set(plane.coefficients.subarray(0, count * 64))
        if (plane.coefficientOffsets) {
          if (!groupCoefficientOffsets) throw invalidJpegXlInput('AC cache offsets')
          groupCoefficientOffsets.set(plane.coefficientOffsets.subarray(0, count))
        }
        return {
          ...plane,
          coefficients,
          ...(groupCoefficientOffsets
            ? { coefficientOffsets: groupCoefficientOffsets.subarray(0, count) }
            : {}),
        }
      })
    }
    const source = fillAcGroup(group)
    const entry = retainedAcGroups[nextAcCacheSlot]
    const admitted: ArrayBufferView[] = []
    try {
      let offsets = entry?.planes[0]?.coefficientOffsets
      if (groupCoefficientOffsets) {
        if (!offsets) {
          offsets = memory.allocate(Int32Array, 32 * 32, acCacheScope)
          admitted.push(offsets)
        }
        offsets.set(groupCoefficientOffsets)
      }
      const stored = source.map((plane, channel) => {
        const previous = entry?.planes[channel]
        let coefficients = previous?.coefficients
        if (!coefficients) {
          coefficients = memory.allocate(Int16Array, 32 * 32 * 64, acCacheScope)
          admitted.push(coefficients)
        }
        if (!(coefficients instanceof Int16Array)) throw invalidJpegXlInput('AC cache type')
        const count = plane.blocksPerLineForMcu * plane.blocksPerColumnForMcu
        coefficients.set(plane.coefficients.subarray(0, count * 64))
        return {
          blocksPerLineForMcu: plane.blocksPerLineForMcu,
          blocksPerColumnForMcu: plane.blocksPerColumnForMcu,
          coefficients,
          ...(offsets ? { coefficientOffsets: offsets } : {}),
        }
      })
      if (!retainAcGroups) {
        for (const view of admitted) memory.release(view)
        return source
      }
      const saved = { group, planes: stored }
      if (entry) retainedAcGroups[nextAcCacheSlot] = saved
      else retainedAcGroups.push(saved)
      nextAcCacheSlot = (nextAcCacheSlot + 1) & 3
      unregisterAcCache ??= memory.registerReclaimer(clearAcCache, acCacheScope)
      return source
    } catch (error) {
      for (const view of admitted) memory.release(view)
      rethrowJpegXlNonLimitError(error)
      clearAcCache()
      return source
    }
  }
  let cachedGroup = -1
  let cachedPlanes: readonly VarDctCoefficientPlane[] = []
  const loadAc = passStorage
    ? (group: number, pass: number): readonly VarDctCoefficientPlane[] => {
        if (cachedGroup !== group) {
          cachedPlanes = reconstructAcGroup(group)
          cachedGroup = group
        }
        return cachedPlanes.map((plane, channel) => {
          const destination = passStorage[channel]
          if (!destination) throw invalidJpegXlInput('progressive channel is missing')
          const count = plane.blocksPerLineForMcu * plane.blocksPerColumnForMcu * 64
          destination.set(plane.coefficients.subarray(0, count))
          if (pass === 0) {
            for (let block = 0; block < count; block += 64) {
              for (let y = 0; y < 4; y++) destination.fill(0, block + y * 8 + 4, block + y * 8 + 8)
              destination.fill(0, block + 32, block + 64)
            }
          } else {
            for (let block = 0; block < count; block += 64)
              for (let y = 0; y < 4; y++) destination.fill(0, block + y * 8, block + y * 8 + 4)
          }
          return { ...plane, coefficients: destination }
        })
      }
    : (group: number): readonly VarDctCoefficientPlane[] => {
        if (cachedGroup !== group) {
          cachedPlanes = reconstructAcGroup(group)
          cachedGroup = group
        }
        return cachedPlanes
      }
  const first = components[0]
  const second = components[1]
  const third = components[2]
  if (!first || !second || !third) throw invalidJpegXlInput('forward channel mapping is missing')
  const alphaStorage =
    channels === 4 ? allocateJpegXlArray(memory, Int32Array, 256 * 256) : undefined
  const alpha = alphaStorage
    ? {
        paletteSearch: alphaPaletteSearch,
        loadGroup: (group: number) => {
          const originX = (group % groupsAcross) * 256
          const originY = Math.floor(group / groupsAcross) * 256
          const groupWidth = Math.min(256, width - originX)
          const groupHeight = Math.min(256, height - originY)
          for (let y = 0; y < groupHeight; y++) {
            for (let x = 0; x < groupWidth; x++) {
              const offset = (((originY + y) * width + originX + x) * 4 + 3) * sampleBytes
              alphaStorage[y * groupWidth + x] =
                sampleBytes === 1
                  ? (pixels[offset] ?? 0)
                  : ((pixels[offset] ?? 0) << 8) | (pixels[offset + 1] ?? 0)
            }
          }
          return {
            width: groupWidth,
            height: groupHeight,
            values: alphaStorage.subarray(0, groupWidth * groupHeight),
          }
        },
      }
    : undefined
  const geometry: VarDctCoefficientGeometry = {
    colorTransform: 'xyb',
    xScale,
    bScale,
    opaqueColorCost: sdrOpaqueColor,
    // Complete alternatives belong to the slow tier, independent of area or channels.
    acIterationSearch: compressionSearch && effort === 9,
    acModelRefinement: compressionSearch && effort >= 7,
    advancedModularSearch: compressionSearch && effort === 9,
    ...(strategyMap ? { strategyMap } : {}),
    ...(sharpnessMap ? { sharpnessMap } : {}),
    chromaSubsampling: [0, 0, 0],
    shifts: [
      [0, 0],
      [0, 0],
      [0, 0],
    ],
    blocksWide,
    blocksHigh,
    groupsAcross,
    groupsDown: Math.ceil(blocksHigh / 32),
    dcAcross: Math.ceil(blocksWide / 256),
    dcDown: Math.ceil(blocksHigh / 256),
    acComponents: components,
    dcComponents: [second, first, third],
    quantization,
    // The libjxl policy reports physical DC steps, independent of its AC global scale.
    dcQuantization: libjxl
      ? dcQuantization.map((q) => (q * effectiveDistance * globalScale * quantAc) / 65536)
      : dcQuantization,
    ...(smoothColorDc ? { smoothDc: true } : {}),
    defaultMatrices: true,
    globalScale,
    quantAc,
    quantDc: quantAc,
    quantizationMap: quantizationMap,
    correlationX,
    correlationB,
    effort,
    progressive,
    baseB: 1,
    loadAc,
    deferredDc,
    memory,
    ...(alpha ? { alpha } : {}),
    ...(imageHeader ? { imageHeader } : {}),
  }
  let resultGeometry = geometry
  if (largeColorGeometry && distance > 4 && strategyMap) {
    const scratch: ArrayBufferView[] = []
    const retained: ArrayBufferView[] = []
    let selector: JpegXlLargeSelector | undefined
    let selected: JpegXlLargeSelection | undefined
    let coefficientModel: CoherentCoefficientModel | undefined
    try {
      const xDc = components[0]?.coefficients,
        yDc = components[1]?.coefficients,
        bDc = components[2]?.coefficients
      if (
        !(xDc instanceof Int32Array) ||
        !(yDc instanceof Int32Array) ||
        !(bDc instanceof Int32Array)
      )
        throw invalidInput('Missing large transform original DC')
      const originalOrders = yield* learnJpegXlForwardCoefficientOrders(geometry)
      for (const order of originalOrders) retained.push(order)
      const model = createCoherentCoefficientModel(memory)
      coefficientModel = model
      const cost = memory.allocate(Float64Array, 6)
      scratch.push(cost)
      // Train only immutable original integer leaders, including incomplete fringes.
      for (let group = 0; group < groupsAcross * geometry.groupsDown; group++) {
        const original = loadAc(group, 0),
          first = original[0]
        if (!first) throw invalidInput('Missing coherent original group')
        const ox = (group % groupsAcross) * 32,
          oy = Math.floor(group / groupsAcross) * 32
        for (let y = 0; y < first.blocksPerColumnForMcu; y++)
          for (let x = 0; x < first.blocksPerLineForMcu; x++) {
            const strategy = strategyMap[(oy + y) * blocksWide + ox + x] ?? 0
            if (strategy === 4 && (x % 2 !== 0 || y % 2 !== 0)) continue
            if (
              strategy !== 0 &&
              strategy !== 1 &&
              strategy !== 4 &&
              strategy !== 12 &&
              strategy !== 13
            )
              throw invalidInput('Invalid coherent original strategy')
            for (let c = 0; c < 3; c++) {
              const plane = original[c],
                order = originalOrders[(strategy === 4 ? 6 : strategy === 0 ? 0 : 3) + c]
              if (!plane || !(plane.coefficients instanceof Int16Array) || !order)
                throw invalidInput('Missing coherent original coefficients')
              const offset =
                plane.coefficientOffsets?.[y * plane.blocksPerLineForMcu + x] ??
                (y * plane.blocksPerLineForMcu + x) * 64
              if (offset < 0) throw invalidInput('Missing coherent original leader')
              model.learn(
                plane.coefficients,
                order,
                strategy === 4 ? 4 : 1,
                c === 1 ? 0 : c === 0 ? 1 : 2,
                offset,
                cost,
              )
            }
          }
        yield
      }
      model.freeze()
      const canonicalOrders: Uint32Array[] = []
      for (let i = 0; i < originalOrders.length; i++) {
        const stored = originalOrders[i]
        if (!stored) throw invalidInput('Missing coherent source order')
        const canonical = memory.allocate(Uint32Array, stored.length)
        scratch.push(canonical)
        for (let p = 0; p < stored.length; p++) {
          const value = stored[p] ?? 0
          canonical[p] = i < 6 ? (value & 7) * 8 + (value >>> 3) : value
        }
        canonicalOrders.push(canonical)
      }
      while (canonicalOrders.length < 9) {
        const unused = memory.allocate(Uint32Array, 0)
        scratch.push(unused)
        canonicalOrders.push(unused)
      }
      const rectangleOrder = createNaturalLargeOrder(memory, 2)
      scratch.push(rectangleOrder)
      canonicalOrders.push(rectangleOrder)
      const squareOrder = createNaturalLargeOrder(memory, 4)
      scratch.push(squareOrder)
      canonicalOrders.push(squareOrder)
      const largeSelector = createJpegXlLargeSelector(
        memory,
        blocksWide,
        blocksHigh,
        quantizationMap,
        true,
      )
      selector = largeSelector
      yield* prepareLargeMenus(largeSelector, strategyMap, [xDc, yDc, bDc], scratch, {
        model,
        canonicalOrders,
      })
      selector.finalize()
      selected = yield* selector.selectOriginalBudget()
      if (selected && selected.stats.selected > 0) {
        ;[largePlanes, largeTransformed, largeIntermediate] = allocateLargeScratch(retained)
        rectanglePlanes = largePlanes.map((plane) => plane.subarray(0, 512))
        rectangleTransformed = largeTransformed.map((plane) => plane.subarray(0, 512))
        rectangleIntermediate = largeIntermediate.subarray(0, 512)
        const stagedStrategies = memory.allocate(Int32Array, strategyMap.length)
        scratch.push(stagedStrategies)
        stagedStrategies.set(strategyMap)
        for (let i = 0; i < stagedStrategies.length; i++)
          if (selected.map.strategy[i] !== 0) stagedStrategies[i] = selected.map.strategy[i] ?? 0
        // Final large-order learning also completes before the geometry transaction.
        const selectedQ = selected.quantizationMap
        const finalOrders = yield* learnJpegXlForwardCoefficientOrders({
          ...geometry,
          strategyMap: stagedStrategies,
          quantizationMap: selectedQ,
          loadAc: (group) => fillAcGroup(group, stagedStrategies, selectedQ),
        })
        for (let i = 0; i < finalOrders.length; i++) {
          const order = finalOrders[i]
          if (!order) throw invalidInput('Missing coherent final order')
          if (i < originalOrders.length) memory.release(order)
          else retained.push(order)
        }
        resultGeometry = {
          ...geometry,
          coefficientOrders: [...originalOrders, ...finalOrders.slice(originalOrders.length)],
        }
        // Every optional buffer is admitted before changing the original geometry.
        // Commit all maps and DC without yielding, then release the complete menus.
        commitLargeSelection(selected, strategyMap, [xDc, yDc, bDc])
        retained.length = 0
      }
    } catch (error) {
      rethrowJpegXlNonLimitError(error)
      // Optional storage failed before the original maps or DC changed.
      largePlanes = undefined
      largeTransformed = undefined
      largeIntermediate = undefined
      rectanglePlanes = undefined
      rectangleTransformed = undefined
      rectangleIntermediate = undefined
      if (!hasDct16) groupCoefficientOffsets = undefined
    } finally {
      cachedGroup = -1
      cachedPlanes = []
      coefficientModel?.release()
      selected?.release()
      selector?.release()
      for (const view of scratch) memory.release(view)
      for (const view of retained) memory.release(view)
    }
  }
  // Start retaining groups only after strategy/Q selection has finished.
  retainAcGroups = effort >= 7 && groupsAcross * Math.ceil(blocksHigh / 32) > 1
  if (libjxl)
    return rewriteJpegXlLibjxlGeometry(
      resultGeometry,
      {
        // Coarse rates are constant. Only an uncached fine rate needs the
        // original Float32 mean and activity calculation on unfiltered pixels.
        prepareRate: originalDarkAc && !fineRateMap ? fillCorrelated : restoreMappedRate,
        readBlock: (x, y) => {
          fill(x, y)
          return planes
        },
        quantize: quantizeAc,
        zeroQuantizationThresholds:
          quantizeAc === rateAwareAc
            ? defaultJpegXlQuantizationBiases.map((value) => value / 2)
            : [0.5, 0.5, 0.5],
      },
      distance,
      libjxlGaborish,
      width,
      height,
    )
  return resultGeometry
}

function addJpegXlConeStrategyError(
  x: number,
  y: number,
  b: number,
  weight: number,
  output: Float64Array,
): void {
  const red = y + x,
    green = y - x,
    blue = y + b
  output[0] = (output[0] ?? 0) + red * red * weight
  output[1] = (output[1] ?? 0) + green * green * weight
  output[2] = (output[2] ?? 0) + blue * blue * weight
}
function addJpegXlCodingStrategyError(
  x: number,
  y: number,
  b: number,
  weight: number,
  output: Float64Array,
): void {
  output[0] = (output[0] ?? 0) + x * x * weight
  output[1] = (output[1] ?? 0) + y * y * weight
  output[2] = (output[2] ?? 0) + b * b * weight
}
