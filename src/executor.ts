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
import type { PixelColorSemantics } from './color.ts'
import { grayscalePixelBlocks, modulatePixelBlocks } from './color-filters.ts'
import { compositePixelBlocks, type OverlayCache } from './composite.ts'
import { convertedPixelColorSemantics, convertPixelBlocks, rawFormats } from './convert.ts'
import { cropPixelBlocks } from './crop.ts'
import {
  type JpegSamplingInfo,
  type JpegSubsampling,
  jpegSubsampling,
  plannedDecodeScale,
} from './decode-scale.ts'
import { displayByteBlocks } from './display-bytes.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from './errors.ts'
import type { EvidenceContext } from './evidence.ts'
import { encodedGainMap, type GainMapSource, prepareGainMap } from './gain-map-pipeline.ts'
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
  type ExifSelector,
  frameSelection,
  isMetadataOperation,
  isRowFilter,
  metadataSelection,
  normalizedRotation,
  type PipelineOperation,
  planJpegCoefficients,
  type RowFilterOperation,
  validateCrop,
} from './pipeline.ts'
import { decodeColorOptions, replacesSourceColor } from './pipeline-color.ts'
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
  encoderPixelFormatsFor,
  hasFullRangeBytes,
  negotiateEncoderOptions,
} from './precision-plan.ts'
import { RawOutput } from './raw-output.ts'
import { createResizeTransform, resizePlan } from './resize.ts'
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
  readonly options: Extract<PipelineOperation, { type: 'encode' }>['options']
  readonly decoderRegion: Region
  readonly stages: readonly PipelineOperation[]
  readonly window?: Extract<PipelineOperation, { type: 'window' }>
}

export interface PipelineExecutionOptions extends AbortOptions {
  readonly evidence?: EvidenceContext
}

export type DecodeScaleDenominator = 1 | 2 | 4 | 8

// For power-of-two grids only the low bits matter. A set bit in any
// coordinate or extent rules out alignment to that grid.
const regionAlignmentMask = ({ x, y, width, height }: Region) => x | y | width | height

export const selectDecodeScaleDenominator = (
  decoderRegion: Region,
  stages: readonly PipelineOperation[],
  scaledDecode: boolean,
  sampling?: JpegSubsampling,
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
  const { width, height } = decoderRegion
  const target = resizePlan(width, height, firstStage)
  // Compare the chroma grid to the resized content before cover crops or padding.
  const requiredWidth = Math.max(target.canvasWidth, target.scaledWidth * (sampling?.x ?? 1))
  const requiredHeight = Math.max(target.canvasHeight, target.scaledHeight * (sampling?.y ?? 1))
  for (const denominator of [8, 4, 2] as const) {
    // Each decoded sample covers a complete cell. Rounding a crop out to the
    // cell grid would mix neighboring pixels into the requested image.
    if (regionAlignmentMask(decoderRegion) % denominator) continue
    // Exact power-of-two reductions preserve the aspect ratio and resize rounding.
    if (width / denominator >= requiredWidth && height / denominator >= requiredHeight)
      return denominator
  }
  return 1
}

const orientations = [1, 2, 3, 4, 5, 6, 7, 8] as const
export const orientationValue = (value: number | undefined): ExifOrientation =>
  orientations.find((orientation) => orientation === value) ?? 1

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
  let options: OutputPlan['options'] = {}
  let autoOrientSeen = false
  let window: Extract<PipelineOperation, { type: 'window' }> | undefined
  const stages: PipelineOperation[] = []

  for (const operation of operations) {
    const { type } = operation
    if (isMetadataOperation(type)) continue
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
  return { format, options, decoderRegion, stages, ...(window && { window }) }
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
      [plannedDecodeScale](
        width: number,
        height: number,
        canCrop = false,
        sampling?: JpegSubsampling,
      ): DecodeScaleDenominator {
        jpegPlan = planOutput(width, height, format, operations, sourceOrientation, true)
        const { decoderRegion, stages } = jpegPlan
        // A cropped progressive JPEG must keep its original full-size samples.
        if (decoderRegion.width !== width || decoderRegion.height !== height) {
          fullSizeCrop = canCrop
          return 1
        }
        return selectDecodeScaleDenominator(decoderRegion, stages, true, sampling)
      },
    },
    resolve(decoder: ImageDecoder & JpegSamplingInfo) {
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
      const { decoderRegion } = output
      // Reduced wavelet levels and JPEG-derived JXL reconstruction can sample
      // across crop edges. JPEG needs whole 8x8 blocks and full chroma sampling.
      const sampling = decoder[jpegSubsampling]
      const partialJpegBlock =
        format === 'jpeg' && (sampling || regionAlignmentMask(decoderRegion) % 8)
      const needsFullSamples =
        cropped && (format === 'jp2' || format === 'jpegxl' || partialJpegBlock)
      const scaleDenominator = selectDecodeScaleDenominator(
        decoderRegion,
        output.stages,
        capabilities.scaledDecode && !fullSizeCrop && !needsFullSamples && !output.window,
        sampling,
      )
      return { output, decoderRegion, scaleDenominator, regionDecode, fallback, cropped }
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

const reportOperation = (
  evidence: EvidenceContext | undefined,
  operationId: string,
  phase: 'start' | 'complete' | 'planned' | 'fallback',
  detail?: string,
) => evidence?.operation({ operationId, phase, ...(detail && { detail }) })

const reportBlock = (
  evidence: EvidenceContext,
  stage: 'decoded' | 'encoded',
  index: number,
  block: PixelBlock,
  inputIds: readonly string[],
): string => {
  const operation = `${stage}-block`
  const blockId = `${operation}:${index}`
  const { width, height, format } = block
  evidence.dependency({ outputId: blockId, inputIds, granularity: 'block' })
  evidence.block({ stage, blockId, width, height })
  reportOperation(
    evidence,
    index > 0 ? operation : stage === 'decoded' ? 'first-decoded-block' : 'first-output-block',
    'complete',
    `${width}x${height} ${format}`,
  )
  return blockId
}

// The writer borrows each decoded band until its write settles, even on abort.
const writeEncoderBlocks = async (
  encoder: ImageEncoder,
  blocks: AsyncIterable<PixelBlock>,
  signal: AbortSignal | undefined,
  evidence?: EvidenceContext,
  decodedIds?: readonly string[],
): Promise<void> => {
  let blockIndex = 0
  for await (const block of blocks) {
    const lease = evidence?.allocate('decoded-pixel-block', block.data.byteLength)
    try {
      throwIfAborted(signal)
      await encoder.write(block)
      if (evidence && decodedIds)
        reportBlock(
          evidence,
          'encoded',
          blockIndex,
          block,
          Object.freeze([...decodedIds, 'operation:pipeline']),
        )
      throwIfAborted(signal)
    } finally {
      lease?.release()
      block.release?.()
    }
    blockIndex += 1
  }
  await encoder.finish()
}

const instrumentOperationBlocks = async function* (
  blocks: AsyncIterable<PixelBlock>,
  evidence: EvidenceContext,
  operationId: string,
  source?: ImageSource,
  decodedIds?: string[],
): AsyncIterable<PixelBlock> {
  reportOperation(evidence, operationId, 'start')
  try {
    let count = 0
    if (source && decodedIds) {
      for await (const block of blocks) {
        const inputs = source[drainSourceEvidenceDependencies]?.() ?? []
        const id = reportBlock(evidence, 'decoded', count++, block, inputs)
        if (decodedIds.length < 255) decodedIds.push(id)
        yield block
      }
    } else yield* blocks
    reportOperation(evidence, operationId, 'complete', source && `${count} blocks`)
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
  color?: PixelColorSemantics,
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
          color,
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
  colorSemantics: PixelColorSemantics | undefined,
  overlays?: OverlayCache,
): AsyncIterable<PixelBlock> => {
  if ('render' in operation) {
    const mask = operation.render(width, height, context.limits, format, colorSemantics)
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
        colorSemantics,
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
  'keepXmp',
  'to8Bit',
  'window',
  'lut',
  'convertPixelFormat',
])

const unavailableCodecOperation = (format: string, operation: string) =>
  unsupportedOperation(`${format} ${operation} is not implemented`)

export const readOrientation = async (
  context: ExecutionContext,
  operations: readonly PipelineOperation[],
  signal?: AbortSignal,
): Promise<ExifOrientation> => {
  if (!operations.some((operation) => operation.type === 'autoOrient')) return 1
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
  const { codec, limits, runtime, animation, colorOutput } = context
  const { signal } = options
  const abortOptions = signal && { signal }
  let encoder: ImageAnimationEncoder | undefined
  try {
    throwIfAborted(signal)
    if (!codec.createAnimationDecoder) {
      throw unavailableCodecOperation(codec.format, 'animation decoding')
    }
    let decoder = await codec.createAnimationDecoder(context.source, limits, {
      ...decodeColorOptions(codec.format, operations, colorOutput),
      ...metadataSelection(context, signal),
      tolerantDecoding: context.tolerantDecoding,
    })
    if (animation) {
      // Explicit frame controls opt a single still into the same timing and
      // canvas budget as a single-frame GIF or WebP. Plain animated:true
      // still uses the codec's ordinary still path when requested.
      if (decoder.isStill)
        validateAnimationPixels(decoder.width, decoder.height, decoder.frameCount, limits)
      decoder = animation.apply(decoder)
    }
    if (decoder.isStill) return false
    const sourceOrientation = await readOrientation(context, operations, signal)
    const output = planOutput(
      decoder.width,
      decoder.height,
      codec.format,
      operations,
      sourceOrientation,
    )
    const outputCodec = context.registry.get(output.format)
    if (!outputCodec?.createAnimationEncoder) {
      if (decoder.frameCount === 1 && !animation) return false
      throw unavailableCodecOperation(output.format, 'animation encoding')
    }
    const encoderPixelFormats = encoderPixelFormatsFor(outputCodec, output.options)
    for (const operation of operations) {
      if (notForAnimation.has(operation.type)) {
        throw unsupportedOperation(`${operation.type} is not supported for animated images`)
      }
    }
    const encoderSink = abortableSink(sink, signal)
    // Each stage sees the same canvas on every frame. Reuse small, clipped logos
    // within this render only. Larger overlays retain the single-frame lifetime.
    const overlays: OverlayCache = {
      remaining: Math.min(8 * 1024 * 1024, limits.maxDecodedBytes),
      plans: new Map(),
    }
    for await (const frame of decoder.frames(signal)) {
      throwIfAborted(signal)
      const region = output.decoderRegion
      let blocks = frame.decode({ ...region, ...abortOptions })
      let { width, height } = region
      let pixelFormat = decoder.pixelFormat
      let color = decoder.colorSemantics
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
            color,
            overlays,
          )
          if (replacesSourceColor(operation)) color = undefined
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
                  color,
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
                  runtime,
                  color,
                )
          if (!transform) continue
          width = transform.width
          height = transform.height
          pixelFormat = transform.pixelFormat ?? pixelFormat
          blocks = transform.apply(blocks)
        }
        if (options.evidence)
          blocks = instrumentOperationBlocks(blocks, options.evidence, operation.type)
        throwIfAborted(signal)
        validateImageDimensions(width, height, 1, limits)
      }
      validateImageDimensions(width, height, 1, limits)
      if (!encoderPixelFormats?.includes(pixelFormat)) {
        blocks = normalizePixelBlocks(blocks, pixelFormat, abortOptions)
        pixelFormat = normalizedPixelFormat(pixelFormat)
      }
      if (!encoder) {
        const colorSemantics = convertedPixelColorSemantics(color, pixelFormat)
        encoder = await outputCodec.createAnimationEncoder(encoderSink, {
          width,
          height,
          pixelFormat,
          ...(colorSemantics && { colorSemantics }),
          options: output.options,
          runtime,
          limits,
          frameCount: decoder.frameCount,
          loop: decoder.loop,
          ...(decoder.loopIncludesFirstPlay && { loopIncludesFirstPlay: true }),
          ...abortOptions,
        })
      }
      const frameEncoder = await encoder.frame({ durationMs: frame.durationMs })
      await writeEncoderBlocks(frameEncoder, blocks, signal)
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
  const { codec, limits, runtime, source, alphaOutput, hdrOutput, colorOutput, threads } = context
  let encoder: ImageEncoder | undefined
  reportOperation(evidence, 'pipeline', 'start')
  try {
    throwIfAborted(signal)
    if (!codec.createDecoder) {
      throw unavailableCodecOperation(codec.format, 'decoding')
    }
    const { exif, icc, xmp } = await readPreserved(context, operations, signal)
    const sourceOrientation = await readOrientation(context, operations, signal)
    reportOperation(evidence, 'decoder-open', 'start')
    const planning = prepareDecode(codec.format, operations, sourceOrientation)
    const decoder: ImageDecoder & GainMapSource = await codec.createDecoder(source, limits, {
      preserveIcc: icc !== undefined,
      ...planning.options,
      ...(threads !== undefined && { threads }),
      tolerantDecoding: context.tolerantDecoding,
      ...metadataSelection(context, signal),
      ...(alphaOutput !== undefined && { alphaOutput }),
      ...(hdrOutput !== undefined && { hdrOutput }),
      ...decodeColorOptions(codec.format, operations, colorOutput),
      ...(evidence && { evidence }),
    })
    reportOperation(evidence, 'decoder-open', 'complete')
    const { output, decoderRegion, scaleDenominator, fallback } = planning.resolve(decoder)
    const raw = sink instanceof RawOutput
    const outputBinding = raw ? undefined : context.registry.getPixelOutput(output.format)
    const outputCodec = outputBinding?.codec
    if (!raw && !outputCodec?.createEncoder)
      throw unavailableCodecOperation(output.format, 'encoding')
    if (evidence) {
      reportOperation(
        evidence,
        'pipeline',
        'planned',
        `${codec.format}->${raw ? 'raw' : output.format}`,
      )
      if (fallback)
        reportOperation(evidence, 'decode', 'fallback', 'decoder does not support region decoding')
    }
    let width = decoderRegion.width / scaleDenominator
    let height = decoderRegion.height / scaleDenominator
    let pixelFormat = decoder.pixelFormat
    let colorSemantics = decoder.colorSemantics
    let sampleBitDepths = decoder.execution?.sampleBitDepths
    const stages = output.window ? [output.window, ...output.stages] : output.stages
    const encoderPixelFormats: ImageCodec['encoderPixelFormats'] = raw
      ? rawFormats
      : encoderPixelFormatsFor(outputCodec, output.options)
    const precisionPlan = describePrecisionExecution({
      width,
      height,
      pixelFormat,
      colorSemantics,
      operations: stages,
      requireExplicitConversion: codec.format === 'jpegxl',
      decoderExecution: decoder.execution,
      encoderFormat: raw ? 'raw' : output.format,
      encoderPixelFormats,
      encoderAcceptsColorSemantics: outputCodec?.acceptsColorSemantics,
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
    if (evidence)
      for (const stage of precisionPlan.stages)
        reportOperation(evidence, stage.operation, 'planned', stage.precisionLossReason)
    const decodedIds: string[] | undefined = evidence && []
    let blocks: AsyncIterable<PixelBlock> = decoder.decode(
      scaleDenominator === 1
        ? {
            ...decoderRegion,
            ...abortOptions,
            // Keep a single worker budget when the encoder can also run jobs.
            ...(threads &&
              (codec.format === 'avif' || codec.format === 'jpegxl') &&
              (raw ||
                (output.format !== 'avif' &&
                  output.format !== 'png' &&
                  output.format !== 'jpegxl')) && { runtime }),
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
    if (evidence && decodedIds) {
      blocks = instrumentOperationBlocks(blocks, evidence, 'decode', source, decodedIds)
    }
    // The plan starts with decode, then one entry per transform. Use its
    // validated format and color transitions for both rendering and explainImage.
    let index = 1
    for (const operation of stages) {
      const { type } = operation
      const step = precisionPlan.stages[index++]
      if (step?.operation !== type) throw invalidInput('Unexpected transform order')
      if (type === 'window') {
        const { center, width: range } = operation.options
        blocks = normalizePixelBlocks(blocks, pixelFormat, {
          ...abortOptions,
          expandedGrayMax: decoder.expandedGrayMax,
          displayRanges: [{ black: center - range / 2, white: center + range / 2 }],
        })
        sampleBitDepths = undefined
      } else if (type === 'resize') {
        const resize = createResizeTransform(
          width,
          height,
          pixelFormat,
          operation,
          colorSemantics,
          sampleBitDepths,
          operation === stages[0] && decoder.opaqueRgba8 === true,
          context.resizeAccelerator,
        )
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
        blocks = resize.apply(blocks)
      } else if (type === 'to8Bit') {
        blocks = displayByteBlocks(
          blocks,
          width,
          height,
          pixelFormat,
          step.outputFormat,
          sampleBitDepths,
          abortOptions,
        )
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
            colorSemantics,
          )
        sampleBitDepths = undefined
      } else if (type === 'warp') {
        const { warp } = operation
        blocks = warp
          .plan(width, height, pixelFormat, colorSemantics)
          .apply(blocks, runtime, signal)
      } else if (isRowFilter(operation)) {
        blocks = applyRowFilter(
          blocks,
          width,
          height,
          pixelFormat,
          operation,
          context,
          options,
          colorSemantics,
        )
        if (type === 'grayscale' || type === 'extractChannel') sampleBitDepths = undefined
      } else if (type === 'lut') {
        blocks = applyLutPixelBlocks(blocks, pixelFormat, operation.options, options)
        sampleBitDepths = undefined
      } else if (type === 'crop') {
        validateCrop(width, height, operation)
        blocks = cropPixelBlocks(blocks, width, height, pixelFormat, operation)
      } else {
        const transform = createTurnTransform(
          operation,
          width,
          height,
          pixelFormat,
          sourceOrientation,
          runtime,
          colorSemantics,
        )
        if (!transform) continue
        if (step.outputFormat !== pixelFormat) sampleBitDepths = undefined
        blocks = transform.apply(blocks)
      }
      width = step.outputWidth
      height = step.outputHeight
      pixelFormat = step.outputFormat
      colorSemantics = step.outputColorSemantics
      if (evidence) blocks = instrumentOperationBlocks(blocks, evidence, type)
      throwIfAborted(signal)
      validateImageDimensions(width, height, 1, limits, raw ? pixelBytesPerPixel(pixelFormat) : 4)
    }
    if (raw) {
      await sink.collect(
        blocks,
        width,
        height,
        pixelFormat,
        limits,
        options,
        colorSemantics,
        sampleBitDepths,
      )
      throwIfAborted(signal)
      return
    }
    validateImageDimensions(width, height, 1, limits)
    if (!outputBinding || !outputCodec?.createEncoder)
      throw unavailableCodecOperation(output.format, 'encoding')
    if (!encoderPixelFormats?.includes(pixelFormat)) {
      blocks = normalizePixelBlocks(blocks, pixelFormat, abortOptions)
      pixelFormat = normalizedPixelFormat(pixelFormat)
      colorSemantics = undefined
      if (evidence) blocks = instrumentOperationBlocks(blocks, evidence, 'encoder-input-conversion')
    }
    reportOperation(evidence, 'encoder-open', 'start')
    const encoderSink = abortableSink(sink, signal)
    const createEncoder = outputBinding.encoder(outputCodec.createEncoder)
    const prepare = output.format === 'jpegxl' && decoder[prepareGainMap]
    const gainMap = prepare
      ? await prepare(context, operations, width, height, executePipeline, signal)
      : undefined
    const request: EncodeRequest = {
      width,
      height,
      pixelFormat,
      ...(colorSemantics && { colorSemantics }),
      options: encoderOptions,
      runtime,
      ...(threads !== undefined && { threads }),
      limits,
      ...abortOptions,
      ...((exif || icc || xmp || gainMap) && {
        metadata: {
          ...(exif && { exif }),
          ...(icc && { icc }),
          ...(xmp && { xmp }),
          ...(gainMap && { [encodedGainMap]: gainMap }),
        },
      }),
    }
    encoder = await createEncoder.call(outputCodec, encoderSink, request)
    if (wrapEncoder) encoder = wrapEncoder(encoder, request, decoder)
    reportOperation(evidence, 'encoder-open', 'complete')
    await writeEncoderBlocks(encoder, blocks, signal, evidence, decodedIds)
    throwIfAborted(signal)
    await sink.close()
    reportOperation(evidence, 'pipeline', 'complete')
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

// Validate the encoding without interpreting the XML or retaining a decoded
// copy of a large packet. A UTF-8 character can cross the chunk boundary.
const validateXmp = (packet: Uint8Array) => {
  if (packet.length > 16 * 1024 * 1024) throw limitExceeded('XMP exceeds 16 MiB')
  if (!packet.length || packet.includes(0))
    throw invalidInput('Expected a nonempty UTF-8 XMP packet')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  try {
    for (let start = 0; start < packet.length; start += 65536) {
      decoder.decode(packet.subarray(start, start + 65536), { stream: true })
    }
    decoder.decode()
  } catch {
    throw invalidInput('Invalid XMP encoding')
  }
}

export const readPreserved = async (
  context: ExecutionContext,
  operations: readonly PipelineOperation[],
  signal?: AbortSignal,
) => {
  // Intersect restrictions before reading any values. Plain keepExif cannot widen them.
  let reoriented = false
  let keepExif = false
  let keepIcc = false
  let keepXmp = false
  let selection: ExifSelector | undefined
  let mask = -1
  for (const op of operations) {
    const { type } = op
    if (type === 'autoOrient' || type === 'rotate' || type === 'flip' || type === 'flop')
      reoriented = true
    if (type === 'keepIcc') keepIcc = true
    if (type === 'keepXmp') keepXmp = true
    if (type !== 'keepExif') continue
    if (op.select) {
      selection = op.select
      mask &= selection.mask
    }
    keepExif = mask !== 0
  }
  if (!keepExif && !keepIcc && !keepXmp) return {}
  const { codec } = context
  if (keepXmp) {
    const output = operations.findLast((op) => op.type === 'encode')?.format ?? codec.format
    if (
      !['avif', 'jpegxl', 'heif'].includes(codec.format) ||
      (output !== 'avif' && output !== 'jpegxl')
    )
      throw unsupportedOperation(
        `XMP preservation from ${codec.format} to ${output} is not supported`,
      )
  }
  if (!codec.preservedMetadata) {
    throw unavailableCodecOperation(codec.format, 'metadata preservation')
  }
  const preserved = await codec.preservedMetadata(context.source, context.limits, {
    exif: keepExif,
    icc: keepIcc,
    ...(keepXmp && { xmp: true }),
    ...frameSelection(context, signal),
  })
  const exif = keepExif ? preserved.exif : undefined
  const icc = keepIcc ? preserved.icc : undefined
  const xmp = keepXmp ? preserved.xmp : undefined
  if (xmp) {
    if (reoriented) throw unsupportedOperation('Cannot keep XMP when changing image orientation')
    validateXmp(xmp)
  }
  if (exif && selection) return { exif: selection.read(exif, mask), icc, xmp }
  return { exif: exif && reoriented ? normalizeExifOrientation(exif) : exif, icc, xmp }
}

const executeJpegCoefficients = async (
  context: ExecutionContext,
  operations: readonly PipelineOperation[],
  sink: ImageSink,
  options: Readonly<PipelineExecutionOptions>,
): Promise<void> => {
  const { codec, source, limits } = context
  const { signal, evidence } = options
  reportOperation(evidence, 'pipeline', 'start')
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
    reportOperation(evidence, 'pipeline', 'complete')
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
