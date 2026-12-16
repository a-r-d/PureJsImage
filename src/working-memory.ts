import {
  type JpegSamplingInfo,
  type JpegWorkingFrame,
  jpegSubsampling,
  referenceJpegCodecs,
  subsampling,
} from './decode-scale.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from './errors.ts'
import type { ExecutionContext } from './executor.ts'
import type { JpegEncodeOptions, PipelineOperation, ResizeOptions } from './pipeline.ts'
import { boxShrinkFactor, resizePlan } from './resize.ts'

export interface WorkingMemoryBuffer {
  readonly kind:
    | 'decoder'
    | 'coefficients'
    | 'decode-bands'
    | 'orientation'
    | 'filters'
    | 'queued-rows'
    | 'encoder'
    | 'collection'
    | 'previous-outputs'
    | 'previous-filters'
  readonly bytes: number
  readonly outputs: readonly string[]
}

export interface WorkingMemoryPlan {
  readonly maxWorkingBytes: number
  readonly requiredBytes: number
  readonly fits: boolean
  readonly buffers: readonly WorkingMemoryBuffer[]
}

const MiB = 1024 * 1024
// Four 256 KiB source slots, a replacement slot, overlapping reader windows,
// entropy input, marker payloads, 16 DC/AC/quantization tables and DCT scratch.
const decoderBytes = 2 * MiB

export const validateBudget = (context: ExecutionContext, limit: number) => {
  if (!Number.isSafeInteger(limit) || limit < 1) throw invalidInput('Invalid maxWorkingBytes')
  if (limit < decoderBytes)
    throw limitExceeded(
      `JPEG decoder needs at least ${decoderBytes} bytes before header inspection`,
    )
  const codec = context.codec
  const reference = referenceJpegCodecs.get(codec)
  if (
    !reference ||
    reference.createDecoder !== codec.createDecoder ||
    reference.createEncoder !== codec.createEncoder ||
    reference.metadata !== codec.metadata ||
    context.resizeAccelerator ||
    context.threads
  )
    throw unsupportedOperation(
      'Working memory requires the single-threaded reference JPEG codec and resize',
    )
}

export const thumbnail = (operations: readonly PipelineOperation[]) => {
  const offset = operations[0]?.type === 'autoOrient' ? 1 : 0
  const resize = operations[offset]
  const output = operations[offset + 1]
  if (
    operations.length !== offset + 2 ||
    resize?.type !== 'resize' ||
    output?.type !== 'encode' ||
    output.format !== 'jpeg' ||
    output.options.preserveCoefficients
  )
    throw unsupportedOperation(
      'Working memory requires an optional autoOrient, one resize and JPEG output',
    )
  return { resize, options: output.options }
}

export interface MemoryOutput {
  readonly name: string
  readonly key: string
  readonly width: number
  readonly height: number
  readonly scaleDenominator: number
  readonly stages: readonly PipelineOperation[]
  readonly options: JpegEncodeOptions
  readonly collect: boolean
}

const filterAxis = (
  input: number,
  scaled: number,
  count: number,
  kernel: ResizeOptions['kernel'],
) => {
  // The Lanczos3 window extends three source pixels on each side at unit scale.
  const taps =
    kernel === 'nearest'
      ? 1
      : kernel === 'bilinear'
        ? 2
        : Math.min(input, Math.ceil(6 * Math.max(1, input / scaled)) + 2)
  return { taps, bytes: (count + 1) * 4 + count * taps * 12 }
}

const encoderStorage = ({ width, height, options }: MemoryOutput) => {
  const sampling =
    options.chromaSubsampling ?? (options.optimize && (options.quality ?? 80) >= 95 ? '444' : '420')
  const h = sampling === '444' ? 1 : 2
  const v = sampling === '420' ? 2 : 1
  const rowBlocks = Math.ceil(width / (8 * h)) * (h * v + 2)
  const blocks = rowBlocks * Math.ceil(height / (8 * v))
  // A baseline block emits at most 64 codes of 16 bits plus 11 magnitude
  // bits each, even before doubling for FF stuffing. Allow restart padding,
  // tables and separate first/refinement scans in progressive mode.
  const bytesPerBlock = options.progressive ? 1024 : 512
  const file = 4096 + blocks * bytesPerBlock
  const sampleBlocks = options.optimize && !options.progressive ? Math.min(blocks, 8192) : 0
  const coefficients = 128 * (options.progressive ? blocks : sampleBlocks)
  // A baseline flush can include the sampled prefix plus the current MCU row.
  // The writer doubles capacity and copies its live prefix on take().
  const flush = options.progressive ? 128 * 1024 : 8192 + (rowBlocks + sampleBlocks) * 512
  const scratch = width * v * 8 * 3 + 128 * 1024 + coefficients + 3 * flush
  return { scratch, file }
}

export const measurePass = (
  frame: JpegWorkingFrame,
  orientation: number,
  items: readonly MemoryOutput[],
  maxWorkingBytes: number,
  coefficientScale: number,
  previousOutputs = 0,
  previousFilters = 0,
): WorkingMemoryPlan => {
  const buffers: WorkingMemoryBuffer[] = []
  const names = items.map((item) => item.name)
  let requiredBytes = 0
  const add = (
    kind: WorkingMemoryBuffer['kind'],
    bytes: number,
    outputs: readonly string[] = names,
  ) => {
    if (bytes === 0) return
    requiredBytes += bytes
    if (!Number.isSafeInteger(requiredBytes) || bytes < 0)
      throw limitExceeded('Working memory bound exceeds safe integer range')
    buffers.push(Object.freeze({ kind, bytes, outputs: Object.freeze(outputs) }))
  }
  add('previous-outputs', previousOutputs, [])
  add('previous-filters', previousFilters, [])
  add('decoder', decoderBytes)
  const horizontal = Math.max(...frame.components.map((c) => c.horizontalSampling))
  const vertical = Math.max(...frame.components.map((c) => c.verticalSampling))
  const columns = Math.ceil(frame.width / (8 * horizontal))
  if (frame.storage !== 'bands') {
    const stride = frame.storage === 'progressive' ? 8 / coefficientScale : 8
    const blocks =
      columns *
      Math.ceil(frame.height / (8 * vertical)) *
      frame.components.reduce((n, c) => n + c.horizontalSampling * c.verticalSampling, 0)
    // Two possible 64-bit refinement masks per compact block.
    add('coefficients', blocks * (stride * stride * 2 + (stride < 8 ? 16 : 0)))
  }
  for (const [scale, group] of Map.groupBy(items, (item) => item.scaleDenominator)) {
    const side = 8 / scale
    const planes = frame.components.reduce(
      (n, c) => n + columns * c.horizontalSampling * side * (c.verticalSampling + 2) * side,
      0,
    )
    const width = frame.width / scale
    const rgbBand = width * 3 * vertical * side
    add(
      'decode-bands',
      2 * planes + rgbBand + width * 10 * frame.components.length,
      group.map((item) => item.name),
    )
  }
  for (const group of Map.groupBy(items, (item) => item.key).values()) {
    const item = group[0]
    if (!item) continue
    const outputs = group.map((x) => x.name)
    let w = frame.width / item.scaleDenominator
    let h = frame.height / item.scaleDenominator
    // Use the executed order. A resize may move ahead of the turn, swapping
    // its requested axes and changing the frame retained for orientation.
    for (const stage of item.stages) {
      if (stage.type === 'autoOrient') {
        if (orientation === 2) add('orientation', w * 32 * 3, outputs)
        if (orientation > 2) {
          const retained = w * h * 3
          if (orientation >= 5) [w, h] = [h, w]
          add('orientation', retained + 512 * 1024 + 2 * w * 32 * 3, outputs)
        }
        continue
      }
      if (stage.type !== 'resize') throw unsupportedOperation('Unexpected JPEG thumbnail stage')
      const plan = resizePlan(w, h, stage)
      const linear = stage.colorSpace === 'linear-light'
      const sw = linear ? w : w / boxShrinkFactor(w, plan.scaledWidth, plan.kernel)
      const sh = linear ? h : h / boxShrinkFactor(h, plan.scaledHeight, plan.kernel)
      const x = filterAxis(sw, plan.scaledWidth, plan.contentWidth, plan.kernel)
      const y = filterAxis(sh, plan.scaledHeight, plan.contentHeight, plan.kernel)
      const box = sw !== w || sh !== h
      add('filters', x.bytes + y.bytes, outputs)
      const ring = (y.taps + 1) * plan.contentWidth * 3 * (linear ? 8 : 4) + sh + 4 * y.taps
      const paired = !linear && x.taps > 2 && sw !== plan.scaledWidth ? 512 * 1024 : 0
      w = plan.canvasWidth
      h = plan.canvasHeight
      add(
        'queued-rows',
        ring + paired + 2 * w * 32 * 4 + (box ? sw * 3 * (8 + 2 * 32) : 0),
        outputs,
      )
    }
  }
  for (const item of items) {
    const { scratch, file } = encoderStorage(item)
    add('encoder', scratch, [item.name])
    if (item.collect) add('collection', file * 2, [item.name])
  }
  return Object.freeze({
    maxWorkingBytes,
    requiredBytes,
    fits: requiredBytes <= maxWorkingBytes,
    buffers: Object.freeze(buffers),
  })
}

// A coefficient decoder reopens after header inspection. Check the actual
// frame again before allocating, even for caller-provided mutable sources.
export class WorkingFrame {
  #frame?: JpegWorkingFrame
  inspectOnly = true
  get header(): (import('./codec.ts').ImageDecoder & JpegSamplingInfo) | undefined {
    if (!this.inspectOnly || !this.#frame) return undefined
    const { width, height, storage } = this.#frame
    return {
      [jpegSubsampling]: subsampling(this.#frame.components),
      width,
      height,
      pixelFormat: 'rgb8',
      capabilities: {
        sequential: true,
        regionDecode: false,
        scaledDecode: true,
        progressive: storage === 'progressive',
      },
      decode() {
        throw invalidInput('Cannot decode pixels from a JPEG header')
      },
    }
  }
  get frame() {
    if (!this.#frame) throw unsupportedOperation('Decoder did not supply a working memory bound')
    return this.#frame
  }
  check(frame: JpegWorkingFrame) {
    const before = this.#frame
    if (
      before &&
      (before.width !== frame.width ||
        before.height !== frame.height ||
        before.storage !== frame.storage ||
        before.components.length !== frame.components.length ||
        before.components.some(
          (c, i) =>
            c.horizontalSampling !== frame.components[i]?.horizontalSampling ||
            c.verticalSampling !== frame.components[i]?.verticalSampling,
        ))
    )
      throw invalidInput('JPEG frame changed after memory planning')
    this.#frame = frame
  }
}
