import { throwIfAborted, waitForPromise } from '../abort.ts'
import type { EncodeRequest } from '../codec.ts'
import type { JpegXlWorker } from '../runtime.ts'
import { JpegXlEncoderMemory } from './jpegxl-encoder-memory.ts'
import { invalidJpegXlInput, rethrowJpegXlNonLimitError } from './jpegxl-errors.ts'
import {
  createJpegXlLocalCoder,
  type JpegXlLocalGroup,
  type VarDctCoefficientGeometry,
} from './jpegxl-jpeg-encode.ts'
import { prepareJpegXlLossyTile } from './jpegxl-vardct-encode.ts'

export interface JpegXlLossyJob {
  readonly kind: 'lossy'
  readonly aligned: boolean
  readonly group: number
  readonly count: number
  readonly width: number
  readonly height: number
  readonly pixels: Uint8Array
  readonly distance: number
  readonly outputLimit: number
}

const workerBytes = 16 * 1024 * 1024
const histogramSize = 512
const groupWords = 2 * histogramSize + 1

// One transferable packet holds the two histogram candidates, three compact DC
// planes, then the encoded AC section. No source-wide coefficient grid is shared.
export const runJpegXlLossyJob = async (job: JpegXlLossyJob): Promise<Uint8Array> => {
  const memory = new JpegXlEncoderMemory(workerBytes - job.pixels.byteLength, job.outputLimit)
  try {
    const tile = prepareJpegXlLossyTile(
      job.pixels,
      job.width,
      job.height,
      job.distance,
      memory,
      job.aligned,
    )
    const coder = createJpegXlLocalCoder(tile)
    const groups = Array.from({ length: tile.groupsAcross }, (_, index) =>
      coder.encode(index, job.group + index, job.count),
    )
    const blocks = tile.blocksWide * tile.blocksHigh
    const headerWords = groupWords * groups.length + 3 * blocks
    const packet = memory.allocate(
      Uint8Array,
      groups.reduce((sum, g) => sum + g.section.length, headerWords * 4),
    )
    const header = new Int32Array(packet.buffer, 0, headerWords)
    let offset = headerWords * 4
    for (const [index, group] of groups.entries()) {
      header[index * groupWords] = group.section.length
      header.set(group.counts, index * groupWords + 1)
      header.set(group.prefix, index * groupWords + 1 + histogramSize)
      packet.set(group.section, offset)
      offset += group.section.length
    }
    for (const [c, plane] of tile.dcComponents.entries())
      header.set(plane.coefficients, groupWords * groups.length + c * blocks)
    return packet
  } finally {
    memory.close()
  }
}

// Keep sections independently owned. The global prefix fallback can discard
// every AC section after comparing its length with the histogram candidate.
const merge = (
  packet: Uint8Array,
  geometry: VarDctCoefficientGeometry,
  memory: JpegXlEncoderMemory,
  groups: JpegXlLocalGroup[],
  x: number,
  y: number,
  job: JpegXlLossyJob,
) => {
  const cols = Math.ceil(job.width / 8),
    rows = Math.ceil(job.height / 8)
  const n = Math.ceil(job.width / 256)
  const words = groupWords * n + 3 * cols * rows
  if (
    packet.byteOffset !== 0 ||
    packet.byteLength <= words * 4 ||
    packet.buffer.byteLength > workerBytes
  )
    return false
  const header = new Uint32Array(packet.buffer, 0, groupWords * n)
  let end = words * 4
  for (let i = 0; i < n; i++) {
    const length = header[i * groupWords]
    if (!length) return false
    end += length
  }
  if (end !== packet.byteLength) return false
  const dc = new Int32Array(packet.buffer, groupWords * n * 4, 3 * cols * rows)
  for (const [c, plane] of geometry.dcComponents.entries()) {
    for (let row = 0; row < rows; row++) {
      const start = (c * rows + row) * cols
      plane.coefficients.set(
        dc.subarray(start, start + cols),
        (y / 8 + row) * geometry.blocksWide + x / 8,
      )
    }
  }
  let offset = words * 4
  for (let i = 0; i < n; i++) {
    const start = i * groupWords
    const section = memory.allocate(Uint8Array, header[start] ?? 0)
    const counts = memory.allocate(Uint32Array, histogramSize)
    const prefix = memory.allocate(Uint32Array, histogramSize)
    counts.set(header.subarray(start + 1, start + 1 + histogramSize))
    prefix.set(header.subarray(start + 1 + histogramSize, start + groupWords))
    section.set(packet.subarray(offset, offset + section.length))
    offset += section.length
    groups[job.group + i] = { counts, prefix, section }
  }
  return true
}

export const tryParallelLossyGroups = async (
  request: EncodeRequest,
  geometry: VarDctCoefficientGeometry,
  pixels: Uint8Array,
  distance: number,
  memory: JpegXlEncoderMemory,
  checkpoint: () => Promise<void>,
): Promise<readonly JpegXlLocalGroup[] | undefined> => {
  const { threads, runtime, signal, width, height } = request
  const count = geometry.groupsAcross * geometry.groupsDown
  if (
    !threads ||
    !Number.isSafeInteger(threads) ||
    threads < 2 ||
    !runtime?.createJpegXlWorker ||
    width * height < 2_097_152 ||
    count > 256
  )
    return undefined
  const jobs = Math.min(
    threads,
    4,
    Math.floor((memory.remainingBytes - 32 * 1024 * 1024) / workerBytes),
  )
  if (jobs < 2) return undefined
  const workers: JpegXlWorker[] = []
  try {
    for (let i = 1; i < jobs; i++) {
      throwIfAborted(signal)
      const worker = await runtime.createJpegXlWorker().catch(() => undefined)
      if (!worker) break
      workers.push(worker)
    }
    if (!workers.length) return undefined
    return await memory.withWorkerReservation(workers.length * workerBytes, () =>
      memory.runAsync(async () => {
        const groups: JpegXlLocalGroup[] = []
        const coder = createJpegXlLocalCoder(geometry)
        let next = 0
        const run = async (worker?: JpegXlWorker) => {
          while (next < count) {
            throwIfAborted(signal)
            const group = next++
            if (worker) {
              const x = (group % geometry.groupsAcross) * 256
              const y = Math.floor(group / geometry.groupsAcross) * 256
              // Four adjacent groups amortize entry, transfer and worker startup.
              const w = Math.min(width - x, 4 * 256)
              const length = Math.ceil(w / 256)
              next += length - 1
              const h = Math.min(height - y, 256)
              const tile = new Uint8Array(w * h * 3)
              for (let row = 0; row < h; row++) {
                const start = ((y + row) * width + x) * 3
                tile.set(pixels.subarray(start, start + w * 3), row * w * 3)
              }
              const job: JpegXlLossyJob = {
                kind: 'lossy',
                aligned: width % 8 === 0 && height % 8 === 0,
                group,
                count,
                width: w,
                height: h,
                pixels: tile,
                distance,
                outputLimit: memory.outputLimit,
              }
              const packet = await waitForPromise(
                worker.run(job, [tile.buffer], signal),
                signal,
              ).catch(() => undefined)
              throwIfAborted(signal)
              if (packet && merge(packet, geometry, memory, groups, x, y, job)) continue
              // The staged input is intact even if a worker lost its entire reply.
              for (let index = group; index < group + length; index++) {
                groups[index] = coder.encode(index, index, count)
                await checkpoint()
              }
              return
            }
            groups[group] = coder.encode(group, group, count)
            await checkpoint()
          }
        }
        const results = await Promise.allSettled([...workers.map((worker) => run(worker)), run()])
        for (const result of results) if (result.status === 'rejected') throw result.reason
        if (groups.length !== count) throw invalidJpegXlInput('incomplete parallel groups')
        return groups
      }),
    )
  } catch (error) {
    throwIfAborted(signal)
    rethrowJpegXlNonLimitError(error)
    return undefined
  } finally {
    await Promise.allSettled(workers.map((worker) => worker.close()))
  }
}
