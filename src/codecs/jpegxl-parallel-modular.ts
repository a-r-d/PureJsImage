import { throwIfAborted, waitForPromise } from '../abort.ts'
import type { ImageLimits } from '../limits.ts'
import type { ImageRuntime, JpegXlWorker } from '../runtime.ts'
import { decodeJpegXlModularTile, type JpegXlFrameStructure } from './jpegxl-decode.ts'
import { invalidJpegXlInput } from './jpegxl-errors.ts'

export interface JpegXlModularJob {
  readonly kind: 'modular'
  readonly frame: Readonly<JpegXlFrameStructure>
  readonly limits: Readonly<ImageLimits>
  readonly groupId: number
  readonly global: Uint8Array
  readonly section: Uint8Array
}

// A worker reconstructs one group at a time. Reserve its compressed inputs,
// predictor and entropy storage, temporary planes and transfer buffer together.
const workerBudget = 64 * 1024 * 1024

export const runJpegXlModularJob = async (job: JpegXlModularJob): Promise<Uint8Array> => {
  const planes = decodeJpegXlModularTile(
    job.frame,
    job.limits,
    job.global,
    job.section,
    job.groupId,
  )
  const samples = planes[0]?.length ?? 0
  if (
    samples > 1_048_576 ||
    planes.length !== job.frame.channelCount ||
    planes.some((plane) => plane.length !== samples)
  ) {
    throw invalidJpegXlInput('worker output dimensions are invalid')
  }
  const packed = new Int32Array(samples * planes.length)
  for (const [channel, plane] of planes.entries()) packed.set(plane, channel * samples)
  return new Uint8Array(packed.buffer)
}

export const openJpegXlModularWorkers = async (
  frame: Readonly<JpegXlFrameStructure>,
  limits: Readonly<ImageLimits>,
  runtime: ImageRuntime,
  threads: number,
  global: Uint8Array,
  signal?: AbortSignal,
) => {
  if (
    !runtime.createJpegXlWorker ||
    !Number.isSafeInteger(threads) ||
    threads < 2 ||
    frame.width * frame.height < 6_000_000 ||
    frame.groupsAcross < 2 ||
    frame.channelCount > 4 ||
    frame.sampleFormat !== 'unsigned-integer' ||
    frame.bitDepth > 16 ||
    (frame.alphaBitDepth ?? 0) > 16 ||
    frame.groupDimension > 1024 ||
    frame.iccProfile ||
    frame.sections.length > 4096 ||
    global.buffer.byteLength !== global.byteLength ||
    global.length > 262_144
  )
    return undefined

  const bandBytes =
    frame.width * Math.min(frame.groupDimension, frame.height) * frame.channelCount * 4
  const count = Math.min(
    threads,
    4,
    frame.groupsAcross,
    1 + Math.floor((limits.maxDecodedBytes - bandBytes) / workerBudget),
  )
  if (count < 2) return undefined
  const workers: JpegXlWorker[] = []
  const close = async () => {
    await Promise.allSettled(workers.map((worker) => worker.close()))
    workers.length = 0
  }
  try {
    for (let i = 1; i < count; i++) {
      throwIfAborted(signal)
      const worker = await runtime.createJpegXlWorker()
      if (!worker) break
      workers.push(worker)
    }
    throwIfAborted(signal)
  } catch {
    await close()
    throwIfAborted(signal)
  }
  if (!workers.length) return undefined

  // Keep the first group local so its entropy decode overlaps worker startup.
  // A worker can have only one outstanding message. Queue later groups in
  // this band without cloning any of their input until the worker is ready.
  const workerLimits = { ...limits, maxDecodedBytes: workerBudget }
  const pending: Promise<void>[] = []
  let failed = false
  const schedule = (
    groupId: number,
    section: Uint8Array,
    samples: number,
    workingBytes: bigint,
  ) => {
    const index = ((groupId % frame.groupsAcross) % (workers.length + 1)) - 1
    const worker = workers[index]
    if (
      !worker ||
      failed ||
      section.buffer.byteLength !== section.byteLength ||
      section.length > 8 * 1024 * 1024 ||
      workingBytes + BigInt(workers.length * workerBudget) > BigInt(limits.maxDecodedBytes)
    )
      return undefined
    const previous = pending[index]
    const run = async () => {
      if (previous) await previous
      if (failed || signal?.aborted || !workers.length) return undefined
      const job: JpegXlModularJob = {
        kind: 'modular',
        frame,
        limits: workerLimits,
        groupId,
        section,
        global,
      }
      const bytes = await waitForPromise(worker.run(job, [], signal), signal)
      if (
        !bytes ||
        bytes.byteLength !== samples * frame.channelCount * 4 ||
        bytes.byteLength !== bytes.buffer.byteLength
      ) {
        failed = true
        return undefined
      }
      return Array.from(
        { length: frame.channelCount },
        (_, channel) =>
          new Int32Array(bytes.buffer, bytes.byteOffset + channel * samples * 4, samples),
      )
    }
    const result = run().catch(() => {
      failed = true
      return undefined
    })
    pending[index] = result.then(() => {})
    return result
  }
  return { schedule, close }
}
