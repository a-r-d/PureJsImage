import { throwIfAborted, waitForPromise } from '../abort.ts'
import type { ImageLimits } from '../limits.ts'
import { pixelBytesPerPixel } from '../pixel.ts'
import type { ImageRuntime, JpegXlWorker } from '../runtime.ts'
import {
  type JpegXlFrameStructure,
  jpegXlDecodedPixelFormat,
  jpegXlXybOutputIsLinear,
} from './jpegxl-decode.ts'
import { invalidJpegXlInput } from './jpegxl-errors.ts'
import { JpegXlVarDctMemoryLedger } from './jpegxl-vardct-memory.ts'
import {
  decodeJpegXlDct8SectionCancellable,
  type JpegXlVarDctBandRange,
  type JpegXlVarDctPixels,
} from './jpegxl-vardct-render.ts'

export interface JpegXlDecodeJob {
  readonly kind: 'decode'
  readonly frame: Readonly<JpegXlFrameStructure>
  readonly limits: Readonly<ImageLimits>
  readonly sections: readonly Uint8Array[]
  readonly range: JpegXlVarDctBandRange
}

// Includes cloned compressed sections, partial output and each decoder's scratch.
// The final assembled frame and original compressed sections count separately.
const bandBudget = 160 * 1024 * 1024

export const runJpegXlDecodeJob = async (
  job: JpegXlDecodeJob,
  signal?: AbortSignal,
): Promise<Uint8Array> => {
  const { frame, sections, range } = job
  const first = sections[0]
  if (!first) throw invalidJpegXlInput('Missing VarDCT global section')
  const memory = new JpegXlVarDctMemoryLedger(bandBudget)
  memory.retain(
    'jpegxl-vardct-band-sections',
    sections.reduce((sum, bytes) => sum + bytes.length, 0),
  )
  const pixels = await decodeJpegXlDct8SectionCancellable(
    signal,
    first,
    frame,
    job.limits,
    memory,
    sections.slice(1),
    undefined,
    false,
    undefined,
    undefined,
    frame.passCount,
    undefined,
    range,
  )
  return pixels.data
}

export const tryParallelJpegXlDecode = async (
  frame: Readonly<JpegXlFrameStructure>,
  sections: readonly Uint8Array[],
  limits: Readonly<ImageLimits>,
  memory: JpegXlVarDctMemoryLedger,
  runtime: ImageRuntime,
  threads: number,
  signal?: AbortSignal,
): Promise<JpegXlVarDctPixels | undefined> => {
  if (
    !runtime.createJpegXlWorker ||
    !Number.isSafeInteger(threads) ||
    frame.encoding !== 'vardct' ||
    frame.colorTransform !== 'xyb' ||
    frame.sampleFormat !== 'unsigned-integer' ||
    frame.bitDepth < 8 ||
    frame.bitDepth > 16 ||
    frame.extraChannels.length > 1 ||
    (frame.extraChannels.length === 1 &&
      (frame.selectedAlphaChannel !== 0 ||
        frame.extraChannels[0]?.type !== 0 ||
        frame.extraChannels[0].bitDepth.sampleFormat !== 'unsigned-integer' ||
        frame.extraChannels[0].dimShift !== 0 ||
        frame.extraChannelUpsampling[0] !== 1 ||
        frame.alphaBitDepth === undefined ||
        frame.alphaBitDepth > 16)) ||
    frame.upsampling !== 1 ||
    frame.iccProfile ||
    jpegXlXybOutputIsLinear(frame) ||
    (frame.frameFlags & ~128) !== 0 ||
    frame.codedWidth !== frame.width ||
    frame.codedHeight !== frame.height ||
    memory.liveBytes >= bandBudget ||
    sections.some((section) => section.byteLength !== section.buffer.byteLength)
  )
    return undefined

  const format = jpegXlDecodedPixelFormat(frame)
  const stride = frame.width * pixelBytesPerPixel(format)
  const outputBytes = stride * frame.height
  const slots = Math.floor((limits.maxDecodedBytes - memory.liveBytes - outputBytes) / bandBudget)
  const count = Math.min(threads, 3, slots, frame.groupsDown)
  if (count < 2) return undefined

  const workers: JpegXlWorker[] = []
  const reservation = memory.retain('jpegxl-vardct-parallel-bands', count * bandBudget)
  const outputLease = memory.retain('jpegxl-vardct-output-pixels', outputBytes)
  let complete = false
  try {
    for (let index = 1; index < count; index++) {
      throwIfAborted(signal)
      const worker = await runtime.createJpegXlWorker()
      if (!worker) return undefined
      workers.push(worker)
    }

    // Keep the absolute group IDs used by the entropy contexts. Clone the global
    // and DC sections, then only assigned AC rows plus adjacent restoration edges.
    const halo = frame.gaborish || frame.epfIterations > 0 ? 1 : 0
    const acStart = 2 + frame.dcGroupCount
    const empty = new Uint8Array()
    const jobs: JpegXlDecodeJob[] = []
    for (let index = 0; index < count; index++) {
      // Give the calling thread two shares to cover worker startup and JIT.
      const start = Math.round((index * frame.groupsDown) / (count + 1))
      const end =
        index === count - 1
          ? frame.groupsDown
          : Math.round(((index + 1) * frame.groupsDown) / (count + 1))
      const firstInput = Math.max(0, start - halo)
      const endInput = Math.min(frame.groupsDown, end + halo)
      const band = sections.map((section, i) => {
        if (i < acStart) return section
        const row = Math.floor((i - acStart) / frame.groupsAcross) % frame.groupsDown
        return row >= firstInput && row < endInput ? section : empty
      })
      jobs.push({
        kind: 'decode',
        frame,
        limits,
        sections: band,
        range: { start, end, firstInput, endInput },
      })
    }
    // The caller handles the last band while the other threads start. Inputs
    // stay intact for serial replay. No row is published until all bands finish.
    const data = new Uint8Array(outputBytes)
    const results = await Promise.all(
      jobs.map(async (job, index) => {
        const worker = workers[index]
        const { start, end } = job.range
        const bandBytes = frame.groupDimension * stride
        const destination = data.subarray(start * bandBytes, end * bandBytes)
        if (!worker) {
          await runJpegXlDecodeJob({ ...job, range: { ...job.range, destination } }, signal)
          return true
        }
        const bytes = await waitForPromise(worker.run(job, [], signal), signal).catch(
          () => undefined,
        )
        if (bytes?.length !== destination.length) return false
        destination.set(bytes)
        return true
      }),
    )
    throwIfAborted(signal)
    if (results.includes(false)) return undefined
    complete = true
    return {
      width: frame.width,
      height: frame.height,
      format,
      data,
      managedPeakBytes: memory.peakBytes,
      release: outputLease.release,
    }
  } catch {
    throwIfAborted(signal)
    return undefined
  } finally {
    await Promise.all(workers.map((worker) => worker.close().catch(() => undefined)))
    reservation.release()
    if (!complete) outputLease.release()
  }
}
