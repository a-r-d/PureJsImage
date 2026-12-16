import { throwIfAborted, waitForPromise } from '../abort.ts'
import type { EncodeRequest } from '../codec.ts'
import { pixelBytesPerPixel } from '../pixel.ts'
import type { JpegXlWorker } from '../runtime.ts'
import { JpegXlEncoderMemory } from './jpegxl-encoder-memory.ts'
import { isJpegXlLimitExceeded } from './jpegxl-errors.ts'
import { encodeFastModularTile, type ModularPixelFormat } from './jpegxl-modular-encode.ts'

export interface JpegXlEncodeJob {
  readonly kind: 'encode'
  readonly width: number
  readonly height: number
  readonly format: ModularPixelFormat
  readonly pixels: Uint8Array
  readonly limit: number
  readonly outputLimit: number
  readonly workingBytes: number
}

export const runJpegXlEncodeJob = async (job: JpegXlEncodeJob): Promise<Uint8Array> => {
  const memory = new JpegXlEncoderMemory(job.workingBytes - job.pixels.byteLength, job.outputLimit)
  try {
    return await encodeFastModularTile(
      job.width,
      job.height,
      job.pixels,
      job.format,
      job.limit,
      memory,
    )
  } finally {
    memory.close()
  }
}

// One local group and up to three remote groups. A remote group owns its packed
// input, encoder scratch and compressed result within a single reservation.
const tileBudget = (dimension: number) => (dimension === 256 ? 16 : 128) * 1024 * 1024

export const openJpegXlTileWorkers = async (
  request: EncodeRequest,
  memory: JpegXlEncoderMemory,
) => {
  const { width, height, threads, runtime, signal } = request
  if (
    !threads ||
    !Number.isSafeInteger(threads) ||
    threads < 2 ||
    !runtime?.createJpegXlWorker ||
    width * height < 1_048_576
  )
    return undefined
  const jobs = Math.min(
    4,
    threads,
    Math.ceil(width / 1024) * Math.ceil(height / 1024),
    Math.floor(memory.remainingBytes / tileBudget(1024)),
  )
  if (jobs < 2) return undefined
  const workers: JpegXlWorker[] = []
  const close = async () => {
    await Promise.allSettled(workers.map((worker) => worker.close()))
    workers.length = 0
  }
  try {
    for (let id = 1; id < jobs; id++) {
      throwIfAborted(signal)
      const worker = await runtime.createJpegXlWorker()
      if (!worker) break
      workers.push(worker)
    }
  } catch {
    await close()
    throwIfAborted(signal)
  }
  if (workers.length === 0) return undefined

  const encode = async (
    pixels: Uint8Array,
    format: ModularPixelFormat,
    dimension: number,
    index: number,
    limit: number,
    active: number,
  ) => {
    const stride = pixelBytesPerPixel(format)
    const across = Math.ceil(width / dimension)
    return Promise.all(
      workers.slice(0, active).map(async (worker, offset) => {
        const group = index + offset
        const x = (group % across) * dimension
        const y = Math.floor(group / across) * dimension
        const w = Math.min(dimension, width - x)
        const h = Math.min(dimension, height - y)
        // Never transfer an input view. The staged frame remains available for replay.
        const tile = new Uint8Array(w * h * stride)
        for (let row = 0; row < h; row++) {
          const start = ((y + row) * width + x) * stride
          tile.set(pixels.subarray(start, start + w * stride), row * w * stride)
        }
        try {
          return await worker.run(
            {
              kind: 'encode',
              pixels: tile,
              format,
              width: w,
              height: h,
              limit,
              outputLimit: memory.outputLimit,
              workingBytes: tileBudget(dimension),
            },
            [tile.buffer],
            signal,
          )
        } catch {
          return undefined
        }
      }),
    )
  }
  return {
    close,
    async batch(
      pixels: Uint8Array,
      format: ModularPixelFormat,
      dimension: number,
      index: number,
      remaining: number,
      limit: number,
      local: () => Promise<Uint8Array>,
    ) {
      const budget = tileBudget(dimension)
      const active = Math.min(
        workers.length,
        remaining - 1,
        Math.floor(memory.remainingBytes / budget) - 1,
      )
      if (active < 1) return [await local()]
      const result = await memory
        .withWorkerReservation(active * budget, () =>
          Promise.all([
            waitForPromise(
              encode(pixels, format, dimension, index + 1, limit, active),
              signal,
            ).catch(() => [undefined]),
            local(),
          ]),
        )
        .catch(async (error: unknown) => {
          if (!isJpegXlLimitExceeded(error)) throw error
          // The reservation may have left too little space for the local group.
          // Release all remote work before replaying it with the serial budget.
          await close()
          return undefined
        })
      throwIfAborted(signal)
      if (!result) return [await local()]
      const [remote, first] = result
      const sections = [first]
      for (const section of remote) {
        if (
          !section?.byteLength ||
          !(section.buffer instanceof ArrayBuffer) ||
          section.buffer.byteLength > budget
        ) {
          // Resume the serial loop at the first missing section. Later replies
          // are discarded so output order is independent of scheduling.
          await close()
          break
        }
        memory.adopt(section.buffer)
        sections.push(section)
      }
      return sections
    },
  }
}

export type JpegXlTileWorkers = Awaited<ReturnType<typeof openJpegXlTileWorkers>>
