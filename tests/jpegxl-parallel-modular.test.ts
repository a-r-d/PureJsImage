import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { jpegxlCodec } from '../src/codec-entries/jpegxl.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import type { ImageRuntime } from '../src/runtime.ts'
import { MemorySource } from '../src/source.ts'

const open = async (maxDecodedBytes = defaultImageLimits.maxDecodedBytes) => {
  const bytes = await readFile('tests/fixtures/jpegxl/permuted-large-gray8.jxl')
  const decoder = await jpegxlCodec.createDecoder?.(
    new MemorySource(bytes),
    { ...defaultImageLimits, maxDecodedBytes },
    { threads: 2 },
  )
  if (!decoder) throw new Error('Missing JPEG XL decoder')
  return decoder
}

it('preserves row order when a Modular worker loses a group after one complete band', async () => {
  const decoder = await open()
  let completed = 0,
    closed = 0,
    failed = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    async createJpegXlWorker() {
      const worker = await nodeRuntime.createJpegXlWorker?.()
      if (!worker) throw new Error('Missing worker')
      return {
        async run(job, transfer, signal) {
          if (job.kind !== 'modular') throw new Error('Expected Modular group')
          expect(job.limits.maxDecodedBytes).toBe(64 * 1024 * 1024)
          expect(job.section.buffer.byteLength).toBe(job.section.byteLength)
          if (job.groupId >= 16) {
            failed++
            return new Uint8Array(3)
          }
          const result = await worker.run(job, transfer, signal)
          if (result) completed++
          return result
        },
        async close() {
          closed++
          await worker.close()
        },
      }
    },
  }
  let rows = 0
  const expected = new Uint8Array(decoder.width)
  for await (const block of decoder.decode({ runtime })) {
    try {
      expect(block.y).toBe(rows)
      for (let x = 0; x < expected.length; x++) expected[x] = (3 * x + 5 * rows) & 255
      expect(Buffer.compare(block.data, expected)).toBe(0)
      if (++rows === 257) break
    } finally {
      block.release?.()
    }
  }
  expect({ rows, completed, failed, closed }).toEqual({
    rows: 257,
    completed: 8,
    failed: 1,
    closed: 1,
  })
})

it('avoids workers for small crops and tight Modular budgets', async () => {
  let attempts = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    async createJpegXlWorker() {
      attempts++
      return undefined
    },
  }
  const normal = await open()
  const limited = await open(64 * 1024 * 1024)
  for (const blocks of [
    normal.decode({ runtime, width: 3, height: 1 }),
    limited.decode({ runtime }),
  ]) {
    for await (const block of blocks) {
      expect(block.data.subarray(0, 3)).toEqual(Uint8Array.of(0, 3, 6))
      block.release?.()
      break
    }
  }
  expect(attempts).toBe(0)
})

it('cancels queued Modular groups and closes the worker before publishing a row', async () => {
  const decoder = await open()
  const controller = new AbortController()
  const reason = new Error('Cancel Modular decode')
  let closed = 0
  const runtime: ImageRuntime = {
    ...nodeRuntime,
    async createJpegXlWorker() {
      return {
        async run() {
          controller.abort(reason)
          return new Promise<undefined>(() => {})
        },
        async close() {
          closed++
        },
      }
    },
  }
  const rows = decoder.decode({ runtime, signal: controller.signal })
  await expect(rows[Symbol.asyncIterator]().next()).rejects.toBe(reason)
  expect(closed).toBe(1)
})
