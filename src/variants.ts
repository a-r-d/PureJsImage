import { type AbortOptions, throwIfAborted } from './abort.ts'
import type { ImageDecoder, ImageEncoder, PreservedMetadata } from './codec.ts'
import { encoderOptions as pngOptions, quantizeLayout } from './codecs/png-options.ts'
import {
  type DecodeScales,
  decodeScales,
  type JpegSamplingInfo,
  type JpegSubsampling,
  jpegSubsampling,
  jpegWorkingFrame,
  plannedDecodeScale,
} from './decode-scale.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from './errors.ts'
import { imageExecutionPlanInput } from './execution-plan-contract.ts'
import {
  abortableSink,
  type DecodeScaleDenominator,
  type ExecutionContext,
  planOutput,
  readOrientation,
  readPreserved,
  selectDecodeScaleDenominator,
} from './executor.ts'
import type { Image } from './image-core.ts'
import { validateImageDimensions } from './limits.ts'
import { MemoryTemporaryStore } from './memory-temporary-store.ts'
import { createOrientationTransform, type ExifOrientation } from './orient.ts'
import {
  type AvifEncodeOptions,
  createAvifEncodeOperation,
  createJpegEncodeOperation,
  createPngEncodeOperation,
  createResizeOperation,
  createWebpEncodeOperation,
  isMetadataOperation,
  type JpegEncodeOptions,
  metadataSelection,
  type PipelineOperation,
  type PngEncodeOptions,
  type ResizeOptions,
  type WebpEncodeOptions,
} from './pipeline.ts'
import { canvasColorSpace, decodeColorOptions } from './pipeline-color.ts'
import { normalizePixelBlocks, type PixelBlock, pixelBytesPerPixel } from './pixel.ts'
import {
  describePrecisionExecution,
  encoderPixelFormatsFor,
  negotiateEncoderOptions,
} from './precision-plan.ts'
import { createResizeTransform } from './resize.ts'
import type { CollectedOutput } from './runtime.ts'
import { type ImageSink, sinkSignal } from './sink.ts'
import { bindImageSourceSignal, withSourceSession } from './source.ts'
import {
  measurePass,
  thumbnail,
  validateBudget,
  WorkingFrame,
  type WorkingMemoryPlan,
} from './working-memory.ts'

export type { WorkingMemoryBuffer, WorkingMemoryPlan } from './working-memory.ts'

export type ImageVariant = ResizeOptions & { readonly sink?: ImageSink } & (
    | {
        readonly format: 'jpeg'
        readonly options?: Omit<JpegEncodeOptions, 'preserveCoefficients' | 'trimEdges'>
      }
    | { readonly format: 'avif'; readonly options?: AvifEncodeOptions }
    | { readonly format: 'webp'; readonly options?: WebpEncodeOptions }
    | { readonly format: 'png'; readonly options?: PngEncodeOptions }
  )
type Requests = Readonly<Record<string, ImageVariant>>

export interface VariantOptions extends AbortOptions {
  /** Group by output area at a minimum of four bytes per pixel. Larger outputs run alone. */
  readonly maxBatchBytes?: number
  /** Conservative managed buffer limit for reference JPEG thumbnails. */
  readonly maxWorkingBytes?: number
}

export interface VariantPass {
  readonly reason: 'initial' | 'batch-limit' | 'decode-scale' | 'working-memory' | 'color'
  readonly workingMemory?: WorkingMemoryPlan
  readonly outputs: readonly {
    readonly name: string
    readonly width: number
    readonly height: number
    readonly format: string
    readonly scaleDenominator: DecodeScaleDenominator
    readonly resizeGroup: number
  }[]
}

type VariantDecoder = ImageDecoder & JpegSamplingInfo & { readonly [decodeScales]?: DecodeScales }

const encoderOperation = (request: ImageVariant) => {
  const options = request.options
  if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options)))
    throw invalidInput('Invalid variant encoder options')
  switch (request.format) {
    case 'jpeg':
      if (options && ('preserveCoefficients' in options || 'trimEdges' in options))
        throw unsupportedOperation('JPEG coefficient transforms cannot resize variants')
      return createJpegEncodeOperation(request.options ?? {})
    case 'avif':
      return createAvifEncodeOperation(request.options ?? {})
    case 'webp':
      return createWebpEncodeOperation(request.options ?? {})
    case 'png':
      return createPngEncodeOperation(request.options ?? {})
    default:
      throw invalidInput('Variant format must be jpeg, webp, avif or png')
  }
}

const prepare = (
  context: ExecutionContext,
  prefix: readonly PipelineOperation[],
  requests: Requests,
) => {
  if (
    !requests ||
    typeof requests !== 'object' ||
    Array.isArray(requests) ||
    !Object.keys(requests).length
  )
    throw invalidInput('Expected at least one named image variant')
  const sinks = new Set<ImageSink>()
  return Object.entries(requests).map(([name, request]) => {
    if (!name || !request || typeof request !== 'object')
      throw invalidInput('Invalid image variant')
    const { format, options, sink, ...resize } = request
    if (sink !== undefined) {
      if (
        !sink ||
        typeof sink.write !== 'function' ||
        typeof sink.close !== 'function' ||
        typeof sink.abort !== 'function' ||
        sinks.has(sink)
      )
        throw invalidInput('Each variant requires a distinct, valid sink')
      sinks.add(sink)
    }
    const encode = encoderOperation(request)
    const binding = context.registry.getPixelOutput(format)
    if (!binding?.codec.createEncoder)
      throw unsupportedOperation(`${format} encoding is not implemented`)
    const create = binding.encoder(binding.codec.createEncoder).bind(binding.codec)
    const operation = createResizeOperation(resize)
    if (operation.type !== 'resize') throw invalidInput('Invalid resize operation')
    const { width, height, fit, position, background, withoutEnlargement, kernel, colorSpace } =
      operation
    const key = JSON.stringify([
      width,
      height,
      fit,
      position,
      background,
      withoutEnlargement,
      operation.withoutReduction,
      kernel,
      colorSpace,
    ])
    return {
      name,
      sink,
      format,
      key,
      codec: binding.codec,
      create,
      operations: [...prefix, operation, encode],
    }
  })
}

type Request = ReturnType<typeof prepare>[number]

const planVariant = (
  context: ExecutionContext,
  decoder: VariantDecoder,
  orientation: ExifOrientation,
  request: Request,
  preserveIcc: boolean,
) => {
  const { operations, codec, format, name } = request
  const { stages, decoderRegion, options } = planOutput(
    decoder.width,
    decoder.height,
    context.codec.format,
    operations,
    orientation,
  )
  const scaleDenominator = selectDecodeScaleDenominator(
    decoderRegion,
    stages,
    decoder.capabilities.scaledDecode,
    decoder[jpegSubsampling],
  )
  const inputWidth = decoder.width / scaleDenominator
  const inputHeight = decoder.height / scaleDenominator
  const precision = describePrecisionExecution({
    width: inputWidth,
    height: inputHeight,
    pixelFormat: decoder.pixelFormat,
    colorSemantics: decoder.colorSemantics,
    operations: stages,
    sourceOrientation: orientation,
    requireExplicitConversion: context.codec.format === 'jpegxl',
    decoderExecution: decoder.execution,
    encoderFormat: format,
    encoderPixelFormats: encoderPixelFormatsFor(codec, options),
    encoderAcceptsColorSemantics: codec.acceptsColorSemantics,
  })
  const last = precision.stages.at(-1)
  if (!last) throw invalidInput('Missing variant resize')
  const { outputWidth: width, outputHeight: height } = last
  for (const stage of precision.stages)
    validateImageDimensions(stage.outputWidth, stage.outputHeight, 1, context.limits)
  const pixelFormat = precision.outputFormat
  const encoderOptions = negotiateEncoderOptions(
    decoder,
    codec,
    operations,
    options,
    preserveIcc,
    pixelFormat,
  )
  if (format === 'png') {
    const { quantize } = pngOptions(encoderOptions)
    if (quantize)
      quantizeLayout({ width, height, pixelFormat, limits: context.limits }, quantize, 1, false)
  }
  const { pixelFormat: sourceFormat, colorSemantics, execution, opaqueRgba8 } = decoder
  const apply = (input: AsyncIterable<PixelBlock>) => {
    let blocks = input
    let w = inputWidth
    let h = inputHeight
    let pixels = sourceFormat
    for (const stage of stages) {
      if (stage.type === 'resize') {
        const resize = createResizeTransform(
          w,
          h,
          pixels,
          stage,
          colorSemantics,
          execution?.sampleBitDepths,
          stage === stages[0] && opaqueRgba8 === true,
          context.resizeAccelerator,
        )
        blocks = resize.apply(blocks)
        w = resize.width
        h = resize.height
        pixels = resize.pixelFormat
      } else if (stage.type === 'autoOrient') {
        const turn = createOrientationTransform(w, h, pixels, orientation, context.runtime)
        blocks = turn.apply(blocks)
        w = turn.width
        h = turn.height
      }
    }
    return pixels === pixelFormat ? blocks : normalizePixelBlocks(blocks, pixels)
  }
  return {
    name,
    width,
    height,
    format,
    scaleDenominator,
    inputWidth,
    apply,
    key: request.key + pixelFormat,
    operations,
    stages,
    bytes: width * height * Math.max(4, pixelBytesPerPixel(pixelFormat)),
    create: request.create,
    sink: request.sink,
    encoding: {
      width,
      height,
      pixelFormat,
      options: encoderOptions,
      ...(precision.outputColorSemantics && { colorSemantics: precision.outputColorSemantics }),
    },
  }
}

type Planned = ReturnType<typeof planVariant>
interface Batch {
  reason: VariantPass['reason']
  workingMemory?: WorkingMemoryPlan
  bytes: number
  items: Planned[]
}

const batches = (items: Planned[], multi: boolean, limit: number) => {
  const result: Batch[] = []
  const latest = new Map<number, Batch>()
  for (const item of items) {
    const key = multi ? 0 : item.scaleDenominator
    let group = latest.get(key)
    if (!group || group.bytes + item.bytes > limit || group.items.length === 8) {
      group = {
        reason: !result.length ? 'initial' : group ? 'batch-limit' : 'decode-scale',
        bytes: 0,
        items: [],
      }
      latest.set(key, group)
      result.push(group)
    }
    group.items.push(item)
    group.bytes += item.bytes
  }
  return result
}

const budgetPasses = (
  groups: Batch[],
  layout: WorkingFrame,
  orientation: number,
  limit: number,
) => {
  let coefficientScale = 8
  for (const group of groups)
    for (const item of group.items)
      coefficientScale = Math.min(coefficientScale, item.scaleDenominator)
  let previousOutputs = 0
  let previousFilters = 0
  const passes: Batch[] = []
  for (const group of groups) {
    let pass: Batch = { reason: group.reason, items: [], bytes: 0 }
    // The contiguous result survives its pass. Charge prior axis tables as
    // well because the resize cache may keep them after the row rings die.
    const finish = () => {
      passes.push(pass)
      for (const buffer of pass.workingMemory?.buffers ?? []) {
        if (buffer.kind === 'collection') previousOutputs += buffer.bytes / 2
        if (buffer.kind === 'filters') previousFilters += buffer.bytes
      }
    }
    const measure = (items: Planned[]) =>
      measurePass(
        layout.frame,
        orientation,
        items.map((item) => ({ ...item, collect: !item.sink, ...thumbnail(item.operations) })),
        limit,
        coefficientScale,
        previousOutputs,
        previousFilters,
      )
    for (const item of group.items) {
      let memory = measure([...pass.items, item])
      if (!memory.fits && pass.items.length) {
        finish()
        pass = { reason: 'working-memory', items: [], bytes: 0 }
        memory = measure([item])
      }
      pass.items.push(item)
      pass.workingMemory = memory
    }
    finish()
  }
  return passes
}

const describe = (batch: Batch): VariantPass => {
  const groups = new Map<string, number>()
  return {
    reason: batch.reason,
    ...(batch.workingMemory && { workingMemory: batch.workingMemory }),
    outputs: batch.items.map(({ name, width, height, format, scaleDenominator, key }) => {
      const resizeGroup = groups.get(key) ?? groups.size
      groups.set(key, resizeGroup)
      return { name, width, height, format, scaleDenominator, resizeGroup }
    }),
  }
}

// A transform pulls one borrowed band at a time. Do not ask the decoder for
// another until every interested transform has advanced past this one.
const resizeConsumer = (item: Planned, encoders: ImageEncoder[], signal?: AbortSignal) => {
  let stopping = false
  let input = Promise.withResolvers<PixelBlock | undefined>()
  let ready = Promise.withResolvers<void>()
  async function* rows() {
    while (true) {
      ready.resolve()
      const block = await input.promise
      if (!block) return
      yield block
    }
  }
  const consume = async () => {
    for await (const block of item.apply(rows())) {
      try {
        if (stopping) return
        for (const encoder of encoders) {
          throwIfAborted(signal)
          await encoder.write(block)
        }
      } finally {
        block.release?.()
      }
    }
  }
  let failure: { error: unknown } | undefined
  let finished = false
  const done = consume()
    .catch((error: unknown) => {
      failure = { error }
    })
    .finally(() => {
      finished = true
      ready.resolve()
    })
  const wait = async () => {
    await ready.promise
    if (failure) throw failure.error
  }
  return {
    width: item.inputWidth,
    async send(block?: PixelBlock) {
      await wait()
      if (finished) return
      ready = Promise.withResolvers<void>()
      const current = input
      input = Promise.withResolvers<PixelBlock | undefined>()
      current.resolve(block)
      await wait()
    },
    async stop() {
      stopping = true
      input.resolve(undefined)
      await done
    },
  }
}

const render = async (
  decoder: VariantDecoder,
  items: Planned[],
  encoders: Map<string, ImageEncoder>,
  signal?: AbortSignal,
) => {
  const scales = [...new Set(items.map((item) => item.scaleDenominator))].sort((a, b) => a - b)
  async function* decode() {
    if (scales.length > 1 && decoder[decodeScales]) {
      yield* decoder[decodeScales](scales)
      return
    }
    // Progressive JPEG can render each size from the same retained coefficients.
    for (const scale of scales) {
      throwIfAborted(signal)
      yield* decoder.decode({
        x: 0,
        y: 0,
        width: decoder.width / scale,
        height: decoder.height / scale,
        ...(scale !== 1 && { scaleDenominator: scale }),
        ...(signal && { signal }),
      })
    }
  }
  const groups = Map.groupBy(items, (item) => item.key)
  const consumers: ReturnType<typeof resizeConsumer>[] = []
  try {
    for (const group of groups.values()) {
      const item = group[0]
      if (!item) continue
      const writers = group.map(({ name }) => {
        const encoder = encoders.get(name)
        if (!encoder) throw invalidInput('Missing variant encoder')
        return encoder
      })
      consumers.push(resizeConsumer(item, writers, signal))
    }
    for await (const block of decode()) {
      try {
        throwIfAborted(signal)
        const { release, ...borrowed } = block
        for (const consumer of consumers) {
          if (consumer.width === block.width) await consumer.send(borrowed)
        }
      } finally {
        block.release?.()
      }
    }
    for (const consumer of consumers) await consumer.send()
  } finally {
    for (const consumer of consumers) await consumer.stop()
  }
}

// Defend the reservation at the copy boundary if a future encoder changes its framing.
const boundedCollection = (sink: ImageSink, limit: number): ImageSink => ({
  async write(chunk) {
    if (chunk.length > limit) throw limitExceeded('JPEG collection exceeds its memory reservation')
    limit -= chunk.length
    await sink.write(chunk)
  },
  close: () => sink.close(),
  abort: (reason) => sink.abort(reason),
})

// A failed pass aborts its still-open destinations. Never touch later sinks
// or attempt to roll back a completed pass.
const writeBatch = async <Output extends Uint8Array>(
  context: ExecutionContext & { platform: { createCollectedOutput(): CollectedOutput<Output> } },
  decoder: VariantDecoder,
  batch: Batch,
  results: Record<string, Output | undefined>,
  metadata: PreservedMetadata | undefined,
  signal?: AbortSignal,
) => {
  const { threads, limits, runtime } = context
  const active = new Map<string, ImageEncoder>()
  const pending = new Map<string, { sink: ImageSink; result(): Output | undefined }>()
  try {
    for (const item of batch.items) {
      throwIfAborted(signal)
      const output = item.sink
        ? { sink: item.sink, result: () => undefined }
        : context.platform.createCollectedOutput()
      pending.set(item.name, output)
      if (signal) output.sink[sinkSignal]?.(signal)
      const reservation = batch.workingMemory?.buffers.find(
        (b) => b.kind === 'collection' && b.outputs[0] === item.name,
      )
      const sink = reservation ? boundedCollection(output.sink, reservation.bytes / 2) : output.sink
      const encoder = await item.create(abortableSink(sink, signal), {
        ...item.encoding,
        limits,
        runtime,
        ...(threads !== undefined && { threads }),
        ...(signal && { signal }),
        ...(metadata && { metadata }),
      })
      active.set(item.name, encoder)
    }
    await render(decoder, batch.items, active, signal)
    for (const encoder of active.values()) {
      throwIfAborted(signal)
      await encoder.finish()
    }
    for (const [name, output] of pending) {
      throwIfAborted(signal)
      await output.sink.close()
      pending.delete(name)
      active.delete(name)
      results[name] = output.result()
    }
  } catch (error) {
    for (const encoder of active.values()) {
      try {
        await encoder.abort?.(error)
      } catch {}
    }
    for (const { sink } of pending.values()) {
      try {
        await sink.abort(error)
      } catch {}
    }
    throw error
  }
}

const run = async <Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  requests: Requests,
  options: VariantOptions,
  explain: boolean,
  single = false,
) => {
  const input = image[imageExecutionPlanInput]()
  const { maxWorkingBytes } = options
  const layout = maxWorkingBytes === undefined ? undefined : new WorkingFrame()
  const context = layout
    ? {
        ...input.context,
        runtime: {
          ...input.context.runtime,
          createTemporaryStore: async ({ expectedBytes }: { expectedBytes: number }) =>
            new MemoryTemporaryStore(expectedBytes),
        },
      }
    : input.context
  const operations = single ? input.operations.slice(0, -2) : input.operations
  if (maxWorkingBytes !== undefined) {
    validateBudget(context, maxWorkingBytes)
    if (operations.some((op) => op.type !== 'autoOrient'))
      throw unsupportedOperation('Working memory cannot bound preserved metadata')
  }
  if (
    context.outputMode !== 'pixels' ||
    operations.some((op) => !isMetadataOperation(op.type) && op.type !== 'autoOrient')
  )
    throw unsupportedOperation(
      'Variants accept still images with autoOrient, keepExif, keepIcc and keepXmp',
    )
  const { signal, maxBatchBytes = 64 * 1024 * 1024 } = options
  if (!Number.isSafeInteger(maxBatchBytes) || maxBatchBytes < 1)
    throw invalidInput('Invalid maxBatchBytes')
  const entries = prepare(context, operations, requests)
  if (
    operations.some((op) => op.type === 'keepXmp') &&
    entries.some((entry) => entry.format !== 'avif')
  ) {
    throw unsupportedOperation('XMP preservation requires AVIF output for every variant')
  }
  if (layout) for (const entry of entries) thumbnail(entry.operations)
  const source = bindImageSourceSignal(context.source, signal)
  return withSourceSession(source, async () => {
    throwIfAborted(signal)
    const { codec, limits, threads } = context
    if (!codec.createDecoder)
      throw unsupportedOperation(`${codec.format} decoding is not implemented`)
    const selected = { ...context, source }
    const { exif, icc, xmp } = await readPreserved(
      selected,
      entries[0]?.operations ?? operations,
      signal,
    )
    const orientation = await readOrientation(selected, operations, signal)
    const createDecoder = codec.createDecoder.bind(codec)
    const nativePng =
      (codec.format === 'png' || codec.format === 'qoi') &&
      entries.some((entry) => entry.format === 'png')
    const webFormat = entries.find((entry) => entry.format !== 'png')?.format
    const open = (outputFormat = nativePng ? 'png' : webFormat): Promise<VariantDecoder> =>
      createDecoder(source, limits, {
        ...metadataSelection(context, signal),
        ...decodeColorOptions(codec.format, operations, context.colorOutput, outputFormat),
        ...(layout && { [jpegWorkingFrame]: layout }),
        ...(threads !== undefined && { threads }),
        ...(context.alphaOutput && { alphaOutput: context.alphaOutput }),
        ...(context.hdrOutput && { hdrOutput: context.hdrOutput }),
        preserveIcc: !!icc,
        tolerantDecoding: context.tolerantDecoding,
        ...(codec.format === 'jpeg' && {
          [plannedDecodeScale](
            width: number,
            height: number,
            _canCrop?: boolean,
            sampling?: JpegSubsampling,
          ) {
            let largest: DecodeScaleDenominator = 8
            for (const entry of entries) {
              const { decoderRegion, stages } = planOutput(
                width,
                height,
                codec.format,
                entry.operations,
                orientation,
              )
              const scale = selectDecodeScaleDenominator(decoderRegion, stages, true, sampling)
              if (scale < largest) largest = scale
            }
            return largest
          },
        }),
      })
    let decoder = await open()
    // A native PNG and an sRGB thumbnail can require different samples before resizing.
    const color = decoder.colorSemantics
    const separateColor =
      nativePng &&
      webFormat &&
      color?.provenance === 'container-signaled' &&
      (icc || canvasColorSpace(color) !== 'srgb')
    const limit = Math.min(maxBatchBytes, limits.maxDecodedBytes)
    const groups = batches(
      entries
        .filter((entry) => !separateColor || entry.format === 'png')
        .map((entry) => planVariant(context, decoder, orientation, entry, !!icc)),
      !!decoder[decodeScales] || (codec.format === 'jpeg' && decoder.capabilities.progressive),
      limit,
    )
    const nativePasses = groups.length
    const web = separateColor ? await open(webFormat) : undefined
    if (web) {
      const converted = batches(
        entries
          .filter((entry) => entry.format !== 'png')
          .map((entry) => planVariant(context, web, orientation, entry, !!icc)),
        false,
        limit,
      )
      if (converted[0]) converted[0].reason = 'color'
      groups.push(...converted)
    }
    const passes =
      layout && maxWorkingBytes !== undefined
        ? budgetPasses(groups, layout, orientation, maxWorkingBytes)
        : groups
    const plan = explain ? passes.map(describe) : []
    const results: Record<string, Output | undefined> = Object.create(null)
    throwIfAborted(signal)
    if (explain) return { plan, results }
    for (const pass of passes) {
      const memory = pass.workingMemory
      if (memory && !memory.fits)
        throw limitExceeded(
          `JPEG pass ${pass.items.map((item) => item.name).join(', ')} needs ${memory.requiredBytes} bytes, maxWorkingBytes=${memory.maxWorkingBytes}`,
        )
    }
    if (layout && layout.frame.storage !== 'bands') {
      layout.inspectOnly = false
      decoder = await open()
    }
    const metadata =
      exif || icc || xmp
        ? { ...(exif && { exif }), ...(icc && { icc }), ...(xmp && { xmp }) }
        : undefined
    for (const [index, pass] of passes.entries()) {
      throwIfAborted(signal)
      if (web && index === nativePasses) decoder = web
      else if (index > 0 && !layout)
        decoder = await open(index > nativePasses ? webFormat : undefined)
      await writeBatch(context, decoder, pass, results, metadata, signal)
    }
    throwIfAborted(signal)
    return { plan, results }
  })
}

/** Plan the same passes as variants(). Opens the decoder without opening any output sinks. */
export async function explainVariants<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  requests: Requests,
  options: VariantOptions = {},
): Promise<readonly VariantPass[]> {
  return (await run(image, requests, options, true)).plan
}

/** Encode named still-image sizes. A name with a sink returns undefined instead of bytes. */
export function variants<Input, Output extends Uint8Array, const T extends Requests>(
  image: Image<Input, Output>,
  requests: T,
  options?: VariantOptions,
): Promise<{
  [K in keyof T]: T[K] extends { sink: ImageSink }
    ? undefined
    : 'sink' extends keyof T[K]
      ? Output | undefined
      : Output
}>
export async function variants<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  requests: Requests,
  options: VariantOptions = {},
): Promise<Record<string, Output | undefined>> {
  return (await run(image, requests, options, false)).results
}

/** Apply the same budget as explainImage to one resized JPEG. */
export function encodeWithBudget<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: AbortOptions & { readonly maxWorkingBytes: number; readonly sink?: never },
): Promise<Output>
export function encodeWithBudget<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: AbortOptions & { readonly maxWorkingBytes: number; readonly sink?: ImageSink },
): Promise<Output | undefined>
export async function encodeWithBudget<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: AbortOptions & { readonly maxWorkingBytes: number; readonly sink?: ImageSink },
): Promise<Output | undefined> {
  if (options?.maxWorkingBytes === undefined) throw invalidInput('maxWorkingBytes is required')
  const { resize, options: encoding } = thumbnail(image[imageExecutionPlanInput]().operations)
  const { type, ...dimensions } = resize
  const { preserveCoefficients, trimEdges, ...pixelOptions } = encoding
  const request: ImageVariant = {
    ...dimensions,
    format: 'jpeg',
    options: pixelOptions,
    ...(options.sink !== undefined && { sink: options.sink }),
  }
  const { results } = await run(image, { output: request }, options, false, true)
  return results.output
}
