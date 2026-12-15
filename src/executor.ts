import type { AbortOptions } from './abort.ts'
import { throwIfAborted } from './abort.ts'
import type { ImageResizeAccelerator } from './accelerator.ts'
import type { AnimationSelection } from './animation-options.ts'
import type {
  CodecRegistry,
  EncodeRequest,
  ImageAnimationEncoder,
  ImageCodec,
  ImageDecoder,
  ImageEncoder,
} from './codec.ts'
import { grayscalePixelBlocks, modulatePixelBlocks } from './color-filters.ts'
import { compositePixelBlocks, type OverlayCache } from './composite.ts'
import { convertedPixelColorSemantics, convertPixelBlocks, rawFormats } from './convert.ts'
import { cropPixelBlocks } from './crop.ts'
import { plannedDecodeScale } from './decode-scale.ts'
import { displayByteBlocks } from './display-bytes.ts'
import { ImageError, invalidInput, unsupportedOperation } from './errors.ts'
import type { EvidenceContext } from './evidence.ts'
import type { ImageLimits } from './limits.ts'
import { validateAnimationPixels, validateImageDimensions } from './limits.ts'
import { applyLutPixelBlocks } from './lut.ts'
import { normalizeExifOrientation } from './metadata.ts'
import {
  createOrientationTransform,
  type ExifOrientation,
  type OrientationTransform,
} from './orient.ts'
import {
  calculateResizeDimensions,
  type ExifSelector,
  frameSelection,
  isRowFilter,
  metadataSelection,
  normalizedRotation,
  type PipelineOperation,
  planJpegCoefficients,
  type RowFilterOperation,
  validateCrop,
  warpSize,
} from './pipeline.ts'
import {
  filterPixelRows,
  normalizedPixelFormat,
  normalizePixelBlocks,
  type PixelBlock,
  type PixelFormat,
  pixelBytesPerPixel,
  pixelStorage,
} from './pixel.ts'
import {
  checkTransformPixelFormat,
  describePrecisionExecution,
  hasFullRangeBytes,
  negotiateEncoderOptions,
} from './precision-plan.ts'
import { RawOutput } from './raw-output.ts'
import { createResizeTransform, resizedPixelColorSemantics } from './resize.ts'
import { createRotationTransform } from './rotate.ts'
import type { ImageRuntime } from './runtime.ts'
import { gaussianPixelBlocks } from './sharpen.ts'
import type { ImageSink } from './sink.ts'
import { drainSourceEvidenceDependencies, type ImageSource } from './source.ts'

export { RawOutput }

export interface ExecutionContext {
  readonly animation?: AnimationSelection
  readonly resizeAccelerator?: ImageResizeAccelerator
  readonly threads?: number
  readonly source: ImageSource
  readonly codec: ImageCodec
  readonly registry: CodecRegistry
  readonly frame: number | undefined
  readonly resolutionLevel: number | undefined
  readonly tolerantDecoding: boolean
  readonly alphaChannel: number | undefined
  readonly alphaOutput: 'preserve' | 'straight' | undefined
  readonly hdrOutput: 'encoded' | 'linear-float' | 'tone-map-srgb' | undefined
  readonly colorOutput: 'preserve' | 'srgb' | undefined
  readonly limits: ImageLimits
  readonly runtime: ImageRuntime
}

export interface Region {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface OutputPlan {
  readonly format: string
  readonly options: unknown
  readonly decoderRegion: Region
  readonly stages: readonly PipelineOperation[]
  readonly window?: Extract<PipelineOperation, { type: 'window' }>
}

export interface PipelineExecutionOptions extends AbortOptions {
  readonly evidence?: EvidenceContext
}

export type DecodeScaleDenominator = 1 | 2 | 4 | 8

export const containingAlignedRegion = (
  region: Region,
  sourceWidth: number,
  sourceHeight: number,
  step: number,
): Region | undefined => {
  const x = ((region.x / step) | 0) * step
  const y = ((region.y / step) | 0) * step
  const width = Math.min(sourceWidth, Math.ceil((region.x + region.width) / step) * step) - x
  const height = Math.min(sourceHeight, Math.ceil((region.y + region.height) / step) * step) - y
  return width < step || height < step || width % step || height % step
    ? undefined
    : { x, y, width, height }
}

export const selectDecodeScaleDenominator = (
  sourceWidth: number,
  sourceHeight: number,
  decoderRegion: Region,
  stages: readonly PipelineOperation[],
  scaledDecode: boolean,
): DecodeScaleDenominator => {
  const firstStage = stages[0]
  // A cover crop can have a small output box while still needing full-resolution pixels.
  if (
    !scaledDecode ||
    firstStage?.type !== 'resize' ||
    firstStage.withoutReduction ||
    firstStage.kernel === 'nearest' ||
    firstStage.colorSpace === 'linear-light'
  )
    return 1
  const target = calculateResizeDimensions(decoderRegion.width, decoderRegion.height, firstStage)
  // Aligning a narrow crop can make it appear large enough to shrink even
  // when an axis must be copied at full resolution.
  if (target.width >= decoderRegion.width || target.height >= decoderRegion.height) return 1
  for (const denominator of [8, 4, 2] as const) {
    const region = containingAlignedRegion(decoderRegion, sourceWidth, sourceHeight, denominator)
    if (!region) continue
    const scaledWidth = region.width / denominator
    const scaledHeight = region.height / denominator
    if (scaledWidth < target.width || scaledHeight < target.height) continue
    const scaled = calculateResizeDimensions(scaledWidth, scaledHeight, firstStage)
    if (scaled.width === target.width && scaled.height === target.height) return denominator
  }
  return 1
}

export const orientationValue = (value: number | undefined): ExifOrientation => {
  if (
    value === 2 ||
    value === 3 ||
    value === 4 ||
    value === 5 ||
    value === 6 ||
    value === 7 ||
    value === 8
  ) {
    return value
  }
  return 1
}

export const planOutput = (
  width: number,
  height: number,
  inputFormat: string,
  operations: readonly PipelineOperation[],
  sourceOrientation: ExifOrientation,
  fullRangeBytes = false,
): OutputPlan => {
  let decoderRegion: Region = { x: 0, y: 0, width, height }
  let format = inputFormat
  let options: unknown = {}
  let autoOrientSeen = false
  let window: Extract<PipelineOperation, { type: 'window' }> | undefined
  const stages: PipelineOperation[] = []

  for (const operation of operations) {
    const { type } = operation
    if (type === 'keepExif' || type === 'keepIcc') continue
    if (type === 'encode') {
      format = operation.format
      options = operation.options
      continue
    }
    // A byte no-op must not defeat crop pushdown or scaled decoding after autoOrient.
    if (type === 'to8Bit' && fullRangeBytes) continue
    if (type === 'convertPixelFormat') fullRangeBytes = false
    if (type === 'window') {
      if (window) throw unsupportedOperation('Multiple window stages are not supported')
      if (stages.length > 0) {
        throw unsupportedOperation(
          'Window must precede resize, rotation, flip, flop, and LUT stages',
        )
      }
      window = operation
    } else if (type === 'autoOrient') {
      if (autoOrientSeen)
        throw unsupportedOperation('Multiple auto-orient stages are not supported')
      autoOrientSeen = true
      if (sourceOrientation !== 1) stages.push(operation)
    } else if (type === 'crop' && stages.every((stage) => stage.type === 'to8Bit')) {
      validateCrop(decoderRegion.width, decoderRegion.height, operation)
      decoderRegion = {
        x: decoderRegion.x + operation.x,
        y: decoderRegion.y + operation.y,
        width: operation.width,
        height: operation.height,
      }
    } else {
      stages.push(operation)
    }
  }

  moveResizesBeforeOrientation(stages, sourceOrientation)
  return { format, options, decoderRegion, stages, ...(window === undefined ? {} : { window }) }
}

// Progressive JPEG chooses its coefficient storage while opening the decoder.
// Keep that choice and any region fallback identical for planning and execution.
export const prepareDecode = (
  format: string,
  operations: readonly PipelineOperation[],
  sourceOrientation: ExifOrientation,
) => {
  let jpegPlan: OutputPlan | undefined
  let fullSizeCrop = false
  return {
    options: format === 'jpeg' && {
      [plannedDecodeScale](width: number, height: number, canCrop = false): DecodeScaleDenominator {
        jpegPlan = planOutput(width, height, format, operations, sourceOrientation, true)
        const { decoderRegion, stages } = jpegPlan
        // A cropped progressive JPEG must keep its original full-size samples.
        if (decoderRegion.width !== width || decoderRegion.height !== height) {
          fullSizeCrop = canCrop
          return 1
        }
        return selectDecodeScaleDenominator(width, height, decoderRegion, stages, true)
      },
    },
    resolve(decoder: ImageDecoder) {
      const { width, height, capabilities } = decoder
      const planned =
        jpegPlan ??
        planOutput(
          width,
          height,
          format,
          operations,
          sourceOrientation,
          hasFullRangeBytes(decoder.pixelFormat, decoder.execution?.sampleBitDepths),
        )
      const requested = planned.decoderRegion
      const cropped = requested.width !== width || requested.height !== height
      const regionDecode = capabilities.regionDecode || fullSizeCrop
      const fallback = cropped && !regionDecode
      const output: OutputPlan = fallback
        ? {
            ...planned,
            decoderRegion: { x: 0, y: 0, width, height },
            stages: [{ type: 'crop', ...requested }, ...planned.stages],
          }
        : planned
      const scaleDenominator = selectDecodeScaleDenominator(
        width,
        height,
        output.decoderRegion,
        output.stages,
        capabilities.scaledDecode && !fullSizeCrop,
      )
      const decoderRegion =
        containingAlignedRegion(output.decoderRegion, width, height, scaleDenominator) ??
        output.decoderRegion
      return {
        output,
        decoderRegion,
        scaleDenominator,
        regionDecode,
        fallback,
        pushedCrop: cropped && regionDecode,
      }
    },
  }
}

type ResizeStage = Extract<PipelineOperation, { type: 'resize' }>

// Returns whether an orientation stage swaps width and height, or undefined
// for stages a resize cannot move across.
const orientationSwapsAxes = (
  operation: PipelineOperation,
  sourceOrientation: ExifOrientation,
): boolean | undefined => {
  if (operation.type === 'flip' || operation.type === 'flop') return false
  if (operation.type === 'autoOrient') return sourceOrientation >= 5
  if (operation.type !== 'rotate') return undefined
  const degrees = normalizedRotation(operation.degrees)
  if (degrees === 90 || degrees === 270) return true
  return degrees === 0 || degrees === 180 ? false : undefined
}

// A resize that never crops or pads, and whose kernel is symmetric, gives the
// same image before or after a mirror or quarter turn. Centered cover crops and
// contain padding round odd offsets toward one side, so they stay in place.
const resizeCommutesWithOrientation = (resize: ResizeStage): boolean =>
  resize.kernel !== 'nearest' &&
  (resize.width === undefined ||
    resize.height === undefined ||
    resize.fit === 'fill' ||
    resize.fit === 'inside' ||
    resize.fit === 'outside')

const transposedResize = (resize: ResizeStage): ResizeStage => {
  const { width, height, ...rest } = resize
  if (width !== undefined && height !== undefined) {
    return Object.freeze({ ...rest, width: height, height: width })
  }
  if (height !== undefined) return Object.freeze({ ...rest, width: height })
  if (width !== undefined) return Object.freeze({ ...rest, height: width })
  throw invalidInput('Resize requires a width or height')
}

// Runs each eligible resize before the mirrors and quarter turns that precede
// it, so the orientation stage moves the smaller image and the first resize can
// use reduced-resolution decoding.
const moveResizesBeforeOrientation = (
  stages: PipelineOperation[],
  sourceOrientation: ExifOrientation,
): void => {
  for (let index = 1; index < stages.length; index += 1) {
    const stage = stages[index]
    if (stage?.type !== 'resize' || !resizeCommutesWithOrientation(stage)) continue
    let resize = stage
    let position = index
    while (position > 0) {
      const previous = stages[position - 1]
      if (previous === undefined) break
      const swapsAxes = orientationSwapsAxes(previous, sourceOrientation)
      if (swapsAxes === undefined) break
      if (swapsAxes) resize = transposedResize(resize)
      stages[position] = previous
      position -= 1
    }
    stages[position] = resize
  }
}

const executionFailureCode = (error: unknown): string =>
  error instanceof ImageError ? error.code : 'UNKNOWN'

const instrumentDecodedBlocks = async function* (
  blocks: AsyncIterable<PixelBlock>,
  source: ImageSource,
  evidence: EvidenceContext,
  decodedIds: string[],
): AsyncIterable<PixelBlock> {
  evidence.operation({ operationId: 'decode', phase: 'start' })
  let blockIndex = 0
  try {
    for await (const block of blocks) {
      const decodedBlockId = `decoded-block:${blockIndex}`
      const sourceDependencies = source[drainSourceEvidenceDependencies]?.() ?? []
      evidence.dependency({
        outputId: decodedBlockId,
        inputIds: sourceDependencies,
        granularity: 'block',
      })
      evidence.block({
        stage: 'decoded',
        blockId: decodedBlockId,
        width: block.width,
        height: block.height,
      })
      if (decodedIds.length < 255) decodedIds.push(decodedBlockId)
      evidence.operation({
        operationId: blockIndex === 0 ? 'first-decoded-block' : 'decoded-block',
        phase: 'complete',
        detail: `${block.width}x${block.height} ${block.format}`,
      })
      blockIndex += 1
      yield block
    }
    evidence.operation({
      operationId: 'decode',
      phase: 'complete',
      detail: `${blockIndex} blocks`,
    })
  } catch (error) {
    evidence.operation({
      operationId: 'decode',
      phase: 'failed',
      failureCode: executionFailureCode(error),
    })
    throw error
  }
}

const instrumentOperationBlocks = async function* (
  blocks: AsyncIterable<PixelBlock>,
  evidence: EvidenceContext,
  operationId: string,
): AsyncIterable<PixelBlock> {
  evidence.operation({ operationId, phase: 'start' })
  try {
    yield* blocks
    evidence.operation({ operationId, phase: 'complete' })
  } catch (error) {
    evidence.operation({
      operationId,
      phase: 'failed',
      failureCode: executionFailureCode(error),
    })
    throw error
  }
}

interface TurnTransform extends OrientationTransform {
  readonly pixelFormat?: PixelFormat
}

const createTurnTransform = (
  operation: PipelineOperation,
  width: number,
  height: number,
  pixelFormat: PixelFormat,
  sourceOrientation: ExifOrientation,
  runtime: ImageRuntime,
): TurnTransform | undefined => {
  let orientation: ExifOrientation
  switch (operation.type) {
    case 'autoOrient':
      orientation = sourceOrientation
      break
    case 'flip':
      orientation = 4
      break
    case 'flop':
      orientation = 2
      break
    case 'rotate': {
      const degrees = normalizedRotation(operation.degrees)
      if (degrees === 0) return undefined
      if (degrees !== 90 && degrees !== 180 && degrees !== 270)
        return createRotationTransform(
          width,
          height,
          pixelFormat,
          degrees,
          operation.options.background,
          runtime,
        )
      orientation = degrees === 90 ? 6 : degrees === 180 ? 3 : 8
      break
    }
    default:
      return undefined
  }
  return createOrientationTransform(width, height, pixelFormat, orientation, runtime)
}

export const abortableSink = (sink: ImageSink, signal: AbortSignal | undefined): ImageSink =>
  signal === undefined
    ? sink
    : {
        async write(chunk) {
          throwIfAborted(signal)
          await sink.write(chunk)
          throwIfAborted(signal)
        },
        close: () => sink.close(),
        abort: (reason) => sink.abort(reason),
      }

const applyRowFilter = (
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
  operation: RowFilterOperation,
  context: ExecutionContext,
  options: PipelineExecutionOptions,
  overlays?: OverlayCache,
): AsyncIterable<PixelBlock> => {
  if ('render' in operation) {
    const mask = operation.render(width, height, context.limits, format)
    return mask
      ? filterPixelRows(
          blocks,
          width,
          height,
          format,
          mask.radius ?? 0,
          mask.filter,
          options.signal,
          mask.top,
          mask.bottom,
        )
      : blocks
  }
  switch (operation.type) {
    case 'composite':
      return compositePixelBlocks(
        blocks,
        width,
        height,
        format,
        operation,
        context,
        options,
        overlays,
      )
    case 'sharpen':
    case 'blur':
      return gaussianPixelBlocks(blocks, width, height, format, operation.options, options.signal)
    case 'extractChannel':
    case 'grayscale':
      return grayscalePixelBlocks(
        blocks,
        width,
        height,
        format,
        options.signal,
        operation.type === 'extractChannel' ? operation.channel : undefined,
      )
    case 'modulate':
      return modulatePixelBlocks(blocks, width, height, format, operation.options, options.signal)
  }
}

const notForAnimation = new Set([
  'warp',
  'keepExif',
  'keepIcc',
  'to8Bit',
  'window',
  'lut',
  'convertPixelFormat',
])

const unavailableCodecOperation = (format: string, operation: string) =>
  unsupportedOperation(`${format} ${operation} is not implemented`)

const readOrientation = async (context: ExecutionContext, signal?: AbortSignal) => {
  const selection = metadataSelection(context, signal)
  const metadata = await context.codec.metadata(context.source, context.limits, selection)
  return orientationValue(metadata.orientation)
}

/**
 * Runs the transforms on every composited frame and writes them to an animation encoder. Returns
 * false before writing anything when the decoder requests still processing or a one-frame
 * input goes to a format without animation output.
 */
const executeAnimatedPipeline = async (
  context: ExecutionContext,
  operations: readonly PipelineOperation[],
  sink: ImageSink,
  options: Readonly<PipelineExecutionOptions>,
): Promise<boolean> => {
  const { signal } = options
  const abortOptions = signal && { signal }
  let encoder: ImageAnimationEncoder | undefined
  try {
    throwIfAborted(signal)
    if (!context.codec.createAnimationDecoder) {
      throw unavailableCodecOperation(context.codec.format, 'animation decoding')
    }
    let decoder = await context.codec.createAnimationDecoder(context.source, context.limits, {
      ...metadataSelection(context, signal),
      tolerantDecoding: context.tolerantDecoding,
    })
    if (context.animation) {
      // Explicit frame controls opt a single still into the same timing and
      // canvas budget as a single-frame GIF or WebP. Plain animated:true
      // still uses the codec's ordinary still path when requested.
      if (decoder.isStill)
        validateAnimationPixels(decoder.width, decoder.height, decoder.frameCount, context.limits)
      decoder = context.animation.apply(decoder)
    }
    if (decoder.isStill) return false
    const sourceOrientation = operations.some((operation) => operation.type === 'autoOrient')
      ? await readOrientation(context, signal)
      : 1
    const output = planOutput(
      decoder.width,
      decoder.height,
      context.codec.format,
      operations,
      sourceOrientation,
    )
    const outputCodec = context.registry.get(output.format)
    if (!outputCodec?.createAnimationEncoder) {
      if (decoder.frameCount === 1 && !context.animation) return false
      throw unavailableCodecOperation(output.format, 'animation encoding')
    }
    for (const operation of operations) {
      if (notForAnimation.has(operation.type)) {
        throw unsupportedOperation(`${operation.type} is not supported for animated images`)
      }
    }
    const encoderSink = abortableSink(sink, signal)
    // Each stage sees the same canvas on every frame. Reuse small, clipped logos
    // within this render only. Larger overlays retain the single-frame lifetime.
    const overlays: OverlayCache = {
      remaining: Math.min(8 * 1024 * 1024, context.limits.maxDecodedBytes),
      plans: new Map(),
    }
    for await (const frame of decoder.frames(signal)) {
      throwIfAborted(signal)
      const region = output.decoderRegion
      let blocks = frame.decode({ ...region, ...abortOptions })
      let { width, height } = region
      let pixelFormat = decoder.pixelFormat
      for (const operation of output.stages) {
        checkTransformPixelFormat(operation, pixelFormat)
        if (isRowFilter(operation)) {
          if ('checkFormat' in operation) operation.checkFormat?.(pixelFormat)
          blocks = applyRowFilter(
            blocks,
            width,
            height,
            pixelFormat,
            operation,
            context,
            options,
            overlays,
          )
          if (operation.type === 'grayscale' || operation.type === 'extractChannel')
            pixelFormat = 'gray8'
        } else if (operation.type === 'crop') {
          validateCrop(width, height, operation)
          blocks = cropPixelBlocks(blocks, width, height, pixelFormat, operation)
          width = operation.width
          height = operation.height
        } else {
          const transform =
            operation.type === 'resize'
              ? createResizeTransform(
                  width,
                  height,
                  pixelFormat,
                  operation,
                  undefined,
                  undefined,
                  false,
                  context.resizeAccelerator,
                )
              : createTurnTransform(
                  operation,
                  width,
                  height,
                  pixelFormat,
                  sourceOrientation,
                  context.runtime,
                )
          if (!transform) continue
          width = transform.width
          height = transform.height
          pixelFormat = transform.pixelFormat ?? pixelFormat
          blocks = transform.apply(blocks)
        }
        if (options.evidence !== undefined)
          blocks = instrumentOperationBlocks(blocks, options.evidence, operation.type)
        throwIfAborted(signal)
        validateImageDimensions(width, height, 1, context.limits)
      }
      validateImageDimensions(width, height, 1, context.limits)
      if (!outputCodec.encoderPixelFormats?.includes(pixelFormat)) {
        blocks = normalizePixelBlocks(blocks, pixelFormat, {
          ...abortOptions,
        })
        pixelFormat = normalizedPixelFormat(pixelFormat)
      }
      encoder ??= await outputCodec.createAnimationEncoder(encoderSink, {
        width,
        height,
        pixelFormat,
        options: output.options,
        runtime: context.runtime,
        limits: context.limits,
        frameCount: decoder.frameCount,
        loop: decoder.loop,
        ...(decoder.loopIncludesFirstPlay && { loopIncludesFirstPlay: true }),
        ...abortOptions,
      })
      const frameEncoder = await encoder.frame({ durationMs: frame.durationMs })
      for await (const block of blocks) {
        try {
          throwIfAborted(signal)
          await frameEncoder.write(block)
        } finally {
          block.release?.()
        }
      }
      await frameEncoder.finish()
    }
    if (!encoder) throw invalidInput('Animation contains no frames')
    await encoder.finish()
    throwIfAborted(signal)
    await sink.close()
    return true
  } catch (error) {
    try {
      await encoder?.abort?.(error)
    } finally {
      await sink.abort(error)
    }
    throw error
  }
}

const executeAnimation = async (
  context: ExecutionContext,
  operations: readonly PipelineOperation[],
  sink: ImageSink,
  options: Readonly<PipelineExecutionOptions>,
): Promise<void> => {
  if (!(await executeAnimatedPipeline(context, operations, sink, options))) {
    // A one-frame animation can have a separate static preview.
    await executePipeline({ ...context, frame: 0 }, operations, sink, options)
  }
}

export const executePipeline = async (
  context: ExecutionContext,
  operations: readonly PipelineOperation[],
  sink: ImageSink | RawOutput,
  options: Readonly<PipelineExecutionOptions> = {},
  // Opt-in consumers may retain the final rows for a subsequent encode.
  wrapEncoder?: (
    encoder: ImageEncoder,
    request: EncodeRequest,
    decoder: ImageDecoder,
  ) => ImageEncoder,
): Promise<void> => {
  const { signal, evidence } = options
  const abortOptions = signal && { signal }
  const { alphaOutput, hdrOutput, colorOutput, threads } = context
  let encoder: ImageEncoder | undefined
  evidence?.operation({ operationId: 'pipeline', phase: 'start' })
  try {
    throwIfAborted(signal)
    if (!context.codec.createDecoder) {
      throw unavailableCodecOperation(context.codec.format, 'decoding')
    }
    const needsOrientation = operations.some((operation) => operation.type === 'autoOrient')
    const { exif, icc } = await readPreserved(context, operations, signal)
    const sourceOrientation = needsOrientation ? await readOrientation(context, signal) : 1
    evidence?.operation({ operationId: 'decoder-open', phase: 'start' })
    const planning = prepareDecode(context.codec.format, operations, sourceOrientation)
    const decoder = await context.codec.createDecoder(context.source, context.limits, {
      preserveIcc: icc !== undefined,
      ...planning.options,
      ...(threads !== undefined && { threads }),
      tolerantDecoding: context.tolerantDecoding,
      ...metadataSelection(context, signal),
      ...(alphaOutput !== undefined && { alphaOutput }),
      ...(hdrOutput !== undefined && { hdrOutput }),
      ...(colorOutput !== undefined && { colorOutput }),
      ...(evidence && { evidence }),
    })
    evidence?.operation({ operationId: 'decoder-open', phase: 'complete' })
    const { output, decoderRegion, scaleDenominator, fallback } = planning.resolve(decoder)
    const raw = sink instanceof RawOutput
    const outputBinding = raw ? undefined : context.registry.getPixelOutput(output.format)
    const outputCodec = outputBinding?.codec
    if (!raw && !outputCodec?.createEncoder)
      throw unavailableCodecOperation(output.format, 'encoding')
    evidence?.operation({
      operationId: 'pipeline',
      phase: 'planned',
      detail: `${context.codec.format}->${raw ? 'raw' : output.format}`,
    })
    if (fallback) {
      evidence?.operation({
        operationId: 'decode',
        phase: 'fallback',
        detail: 'decoder does not support region decoding',
      })
    }
    let width = decoderRegion.width / scaleDenominator
    let height = decoderRegion.height / scaleDenominator
    const sourcePixelFormat = decoder.pixelFormat
    if (output.window && !sourcePixelFormat.startsWith('gray')) {
      throw unsupportedOperation(`Window input must be grayscale, received ${sourcePixelFormat}`)
    }
    let pixelFormat = sourcePixelFormat
    let colorSemantics = decoder.colorSemantics
    let sampleBitDepths = decoder.execution?.sampleBitDepths
    const precisionPlan = describePrecisionExecution({
      width,
      height,
      pixelFormat,
      ...(colorSemantics === undefined ? {} : { colorSemantics }),
      operations: [...(output.window === undefined ? [] : [output.window]), ...output.stages],
      requireExplicitConversion: context.codec.format === 'jpegxl',
      ...(decoder.execution ? { decoderExecution: decoder.execution } : {}),
      encoderFormat: raw ? 'raw' : output.format,
      ...(raw
        ? { encoderPixelFormats: rawFormats }
        : outputCodec?.encoderPixelFormats === undefined
          ? {}
          : { encoderPixelFormats: outputCodec.encoderPixelFormats }),
      ...(outputCodec?.acceptsColorSemantics === undefined
        ? {}
        : { encoderAcceptsColorSemantics: outputCodec.acceptsColorSemantics }),
      sourceOrientation,
    })
    const encoderOptions =
      outputCodec &&
      negotiateEncoderOptions(
        decoder,
        outputCodec,
        operations,
        output.options,
        icc !== undefined,
        precisionPlan.outputFormat,
      )
    for (const stage of precisionPlan.stages) {
      evidence?.operation({
        operationId: stage.operation,
        phase: 'planned',
        ...(stage.precisionLossReason === undefined ? {} : { detail: stage.precisionLossReason }),
      })
    }
    const decodedIds: string[] | undefined = evidence === undefined ? undefined : []
    let blocks: AsyncIterable<PixelBlock> = decoder.decode(
      scaleDenominator === 1
        ? {
            ...decoderRegion,
            ...abortOptions,
          }
        : {
            x: decoderRegion.x / scaleDenominator,
            y: decoderRegion.y / scaleDenominator,
            width,
            height,
            scaleDenominator,
            ...abortOptions,
          },
    )
    if (evidence !== undefined && decodedIds !== undefined) {
      blocks = instrumentDecodedBlocks(blocks, context.source, evidence, decodedIds)
    }
    if (output.window) {
      blocks = normalizePixelBlocks(blocks, sourcePixelFormat, {
        ...abortOptions,
        displayRanges: [
          {
            black: output.window.options.center - output.window.options.width / 2,
            white: output.window.options.center + output.window.options.width / 2,
          },
        ],
      })
      pixelFormat = normalizedPixelFormat(sourcePixelFormat)
      colorSemantics = undefined
      sampleBitDepths = undefined
      if (evidence !== undefined) blocks = instrumentOperationBlocks(blocks, evidence, 'window')
    }
    // Keep the still-image stage loop inline. Sharing it with animation slowed TIFF-to-JPEG.
    for (const operation of output.stages) {
      const { type } = operation
      if (type === 'encode' || type === 'window') continue
      checkTransformPixelFormat(operation, pixelFormat)
      if (type === 'resize') {
        const resize = createResizeTransform(
          width,
          height,
          pixelFormat,
          operation,
          colorSemantics,
          sampleBitDepths,
          !output.window && operation === output.stages[0] && decoder.opaqueRgba8 === true,
          context.resizeAccelerator,
        )
        width = resize.width
        height = resize.height
        if (sampleBitDepths && resize.pixelFormat !== pixelFormat) {
          const depths = sampleBitDepths
          const sourceGray = pixelFormat.startsWith('gray')
          const storage = pixelStorage(resize.pixelFormat)
          sampleBitDepths = Array.from({ length: storage.channels }, (_, channel) =>
            channel === 3
              ? storage.bytesPerSample * 8
              : (depths[sourceGray ? 0 : channel] ?? storage.bytesPerSample * 8),
          )
        }
        pixelFormat = resize.pixelFormat
        colorSemantics = resizedPixelColorSemantics(colorSemantics, pixelFormat)
        blocks = resize.apply(blocks)
      } else if (type === 'to8Bit') {
        const target = normalizedPixelFormat(pixelFormat)
        const converted = displayByteBlocks(
          blocks,
          width,
          height,
          pixelFormat,
          target,
          sampleBitDepths,
          abortOptions,
        )
        if (converted !== blocks)
          colorSemantics = convertedPixelColorSemantics(colorSemantics, target)
        blocks = converted
        pixelFormat = target
        sampleBitDepths = undefined
      } else if (type === 'convertPixelFormat') {
        if (!operation.byteAlpha || operation.options.format !== pixelFormat)
          blocks = convertPixelBlocks(
            blocks,
            pixelFormat,
            operation.options,
            options,
            sampleBitDepths,
            operation.byteAlpha,
          )
        pixelFormat = operation.options.format
        sampleBitDepths = undefined
        colorSemantics = convertedPixelColorSemantics(colorSemantics, pixelFormat)
      } else if (type === 'warp') {
        const { warp } = operation
        blocks = warp.plan(width, height, pixelFormat).apply(blocks, context.runtime, signal)
        ;({ width, height } = warpSize(warp, width, height))
      } else if (isRowFilter(operation)) {
        blocks = applyRowFilter(blocks, width, height, pixelFormat, operation, context, options)
        if (type === 'grayscale' || type === 'extractChannel') {
          pixelFormat = 'gray8'
          sampleBitDepths = undefined
          colorSemantics = convertedPixelColorSemantics(colorSemantics, pixelFormat)
        }
      } else if (type === 'lut') {
        blocks = applyLutPixelBlocks(blocks, pixelFormat, operation.options, options)
        if (operation.options.format !== pixelFormat)
          colorSemantics = convertedPixelColorSemantics(colorSemantics, operation.options.format)
        pixelFormat = operation.options.format
        sampleBitDepths = undefined
      } else if (type === 'crop') {
        validateCrop(width, height, operation)
        blocks = cropPixelBlocks(blocks, width, height, pixelFormat, operation)
        width = operation.width
        height = operation.height
      } else {
        const transform = createTurnTransform(
          operation,
          width,
          height,
          pixelFormat,
          sourceOrientation,
          context.runtime,
        )
        if (!transform) continue
        width = transform.width
        height = transform.height
        if (transform.pixelFormat && transform.pixelFormat !== pixelFormat) {
          pixelFormat = transform.pixelFormat
          colorSemantics = convertedPixelColorSemantics(colorSemantics, pixelFormat)
          sampleBitDepths = undefined
        }
        blocks = transform.apply(blocks)
      }
      if (evidence !== undefined) blocks = instrumentOperationBlocks(blocks, evidence, type)
      throwIfAborted(signal)
      validateImageDimensions(
        width,
        height,
        1,
        context.limits,
        raw ? pixelBytesPerPixel(pixelFormat) : 4,
      )
    }
    if (sink instanceof RawOutput) {
      await sink.collect(
        blocks,
        width,
        height,
        pixelFormat,
        context.limits,
        options,
        colorSemantics,
        sampleBitDepths,
      )
      throwIfAborted(signal)
      return
    }
    validateImageDimensions(width, height, 1, context.limits)
    if (!outputBinding?.codec.createEncoder || !outputCodec)
      throw unavailableCodecOperation(output.format, 'encoding')
    if (!outputCodec.encoderPixelFormats?.includes(pixelFormat)) {
      const inputFormat = pixelFormat
      blocks = normalizePixelBlocks(blocks, inputFormat, abortOptions)
      pixelFormat = normalizedPixelFormat(inputFormat)
      colorSemantics = undefined
      sampleBitDepths = undefined
      if (evidence !== undefined)
        blocks = instrumentOperationBlocks(blocks, evidence, 'encoder-input-conversion')
    }
    if (
      colorSemantics !== undefined &&
      outputCodec.acceptsColorSemantics?.(colorSemantics) === false
    ) {
      throw unsupportedOperation(
        `${output.format} encoder does not accept the current pixel color semantics`,
      )
    }

    evidence?.operation({ operationId: 'encoder-open', phase: 'start' })
    const encoderSink = abortableSink(sink, signal)
    const createEncoder = outputBinding.encoder(outputBinding.codec.createEncoder)
    const request: EncodeRequest = {
      width,
      height,
      pixelFormat,
      ...(colorSemantics === undefined ? {} : { colorSemantics }),
      options: encoderOptions,
      runtime: context.runtime,
      ...(threads !== undefined && { threads }),
      limits: context.limits,
      ...abortOptions,
      ...(!exif && !icc
        ? {}
        : {
            metadata: {
              ...(exif ? { exif } : {}),
              ...(icc ? { icc } : {}),
            },
          }),
    }
    encoder = await createEncoder.call(outputCodec, encoderSink, request)
    if (wrapEncoder) encoder = wrapEncoder(encoder, request, decoder)
    evidence?.operation({ operationId: 'encoder-open', phase: 'complete' })
    let blockIndex = 0
    for await (const block of blocks) {
      const lease = evidence?.allocate('decoded-pixel-block', block.data.byteLength)
      try {
        throwIfAborted(signal)
        await encoder.write(block)
        evidence?.dependency({
          outputId: `encoded-block:${blockIndex}`,
          inputIds: Object.freeze([...(decodedIds ?? []), 'operation:pipeline']),
          granularity: 'block',
        })
        evidence?.block({
          stage: 'encoded',
          blockId: `encoded-block:${blockIndex}`,
          width: block.width,
          height: block.height,
        })
        evidence?.operation({
          operationId: blockIndex === 0 ? 'first-output-block' : 'encoded-block',
          phase: 'complete',
          detail: `${block.width}x${block.height} ${block.format}`,
        })
        throwIfAborted(signal)
      } finally {
        lease?.release()
        block.release?.()
      }
      blockIndex += 1
    }
    await encoder.finish()
    throwIfAborted(signal)
    await sink.close()
    evidence?.operation({ operationId: 'pipeline', phase: 'complete' })
  } catch (error) {
    reportPipelineFailure(options, error)
    try {
      await encoder?.abort?.(error)
    } finally {
      if (!(sink instanceof RawOutput)) await sink.abort(error)
    }
    throw error
  }
}

export const readPreserved = async (
  context: ExecutionContext,
  operations: readonly PipelineOperation[],
  signal?: AbortSignal,
) => {
  // Intersect restrictions before reading any values. Plain keepExif cannot widen them.
  let keepExif = false
  let keepIcc = false
  let selection: ExifSelector | undefined
  let mask = -1
  for (const op of operations) {
    if (op.type === 'keepIcc') keepIcc = true
    if (op.type !== 'keepExif') continue
    if (op.select) {
      selection = op.select
      mask &= selection.mask
    }
    keepExif = mask !== 0
  }
  if (!keepExif && !keepIcc) return {}
  if (!context.codec.preservedMetadata) {
    throw unavailableCodecOperation(context.codec.format, 'metadata preservation')
  }
  const preserved = await context.codec.preservedMetadata(context.source, context.limits, {
    exif: keepExif,
    icc: keepIcc,
    ...frameSelection(context, signal),
  })
  const exif = keepExif ? preserved.exif : undefined
  const icc = keepIcc ? preserved.icc : undefined
  if (exif && selection) return { exif: selection.read(exif, mask), icc }
  const reoriented = operations.some(
    (operation) =>
      operation.type === 'autoOrient' ||
      operation.type === 'rotate' ||
      operation.type === 'flip' ||
      operation.type === 'flop',
  )
  return { exif: exif && reoriented ? normalizeExifOrientation(exif) : exif, icc }
}

const executeJpegCoefficients = async (
  context: ExecutionContext,
  operations: readonly PipelineOperation[],
  sink: ImageSink,
  options: Readonly<PipelineExecutionOptions>,
): Promise<void> => {
  const { codec, source, limits } = context
  const { signal, evidence } = options
  evidence?.operation({ operationId: 'pipeline', phase: 'start' })
  try {
    throwIfAborted(signal)
    if (!codec.createDecoder) throw unavailableCodecOperation(codec.format, 'decoding')
    const { exif, icc } = await readPreserved(context, operations, signal)
    const metadata = await codec.metadata(source, limits, metadataSelection(context, signal))
    const plan = await planJpegCoefficients(codec, metadata, operations, limits)
    await plan.write(
      source,
      { ...(exif && { exif }), ...(icc && { icc }) },
      abortableSink(sink, signal),
      signal,
    )
    throwIfAborted(signal)
    await sink.close()
    evidence?.operation({ operationId: 'pipeline', phase: 'complete' })
  } catch (error) {
    reportPipelineFailure(options, error)
    await sink.abort(error)
    throw error
  }
}

const reportPipelineFailure = (
  options: Readonly<PipelineExecutionOptions>,
  error: unknown,
): void => {
  if (options.signal?.aborted === true) {
    options.evidence?.cancellation('pipeline')
    options.evidence?.operation({ operationId: 'pipeline', phase: 'cancelled' })
  } else {
    options.evidence?.operation({
      operationId: 'pipeline',
      phase: 'failed',
      failureCode: executionFailureCode(error),
    })
  }
}

export const pipelineOutputs = {
  pixels: executePipeline,
  animation: executeAnimation,
  coefficients: executeJpegCoefficients,
}
