import { describe, expect, it } from 'vitest'
import type { ImageEncoder } from '../src/codec.ts'
import { JpegXlEncoderMemory } from '../src/codecs/jpegxl-encoder-memory.ts'
import { createJpegXlModularEncoder, JpegXlBitWriter } from '../src/codecs/jpegxl-modular-encode.ts'
import { defaultImageLimits } from '../src/limits.ts'
import type { JpegXlEncodeOptions } from '../src/pipeline.ts'
import type { ImageSink } from '../src/sink.ts'
import { exhaustiveJpegXl } from './helpers/jpegxl-parity.ts'

const counters = (encoder: ImageEncoder) => {
  if (
    !('managedPeakBytes' in encoder) ||
    typeof encoder.managedPeakBytes !== 'number' ||
    !('managedLiveBytes' in encoder) ||
    typeof encoder.managedLiveBytes !== 'number' ||
    !('managedLiveAllocations' in encoder) ||
    typeof encoder.managedLiveAllocations !== 'number'
  )
    throw new Error('Missing encoder allocation counters')
  return {
    peak: encoder.managedPeakBytes,
    live: encoder.managedLiveBytes,
    allocations: encoder.managedLiveAllocations,
  }
}
const prepare = async (
  options: JpegXlEncodeOptions = {},
  config: {
    width?: number
    height?: number
    maxDecodedBytes?: number
    metadata?: boolean
    failAt?: number
    failAbort?: boolean
    signal?: AbortSignal
    checksum?: boolean
    onWrite?: (index: number) => Promise<void>
  } = {},
) => {
  const width = config.width ?? 48,
    height = config.height ?? 32
  const pixels = new Uint8Array(width * height * 3)
  // The pattern repeats after 256 width-sized spans. Keep a fresh allocation for each run.
  const period = width * 256
  for (let i = 0; i < Math.min(period, pixels.length); i++)
    pixels[i] = (i * 17 + Math.floor(i / width) * 23) & 255
  for (let i = period; i < pixels.length; i += period) pixels.copyWithin(i, 0, period)
  let writes = 0,
    bytes = 0,
    aborts = 0
  let encodedChecksum = 2_166_136_261
  const failure = new Error('deliberate sink failure')
  const sink: ImageSink = {
    async write(data) {
      writes += 1
      if (writes === config.failAt) throw failure
      await config.onWrite?.(writes)
      bytes += data.byteLength
      if (config.checksum)
        for (let i = 0; i < data.length; i++)
          encodedChecksum = Math.imul(encodedChecksum ^ (data[i] ?? 0), 16_777_619) >>> 0
    },
    async close() {},
    async abort() {
      aborts += 1
      if (config.failAbort) throw new Error('secondary abort error')
    },
  }
  const encoder = await createJpegXlModularEncoder(sink, {
    width,
    height,
    pixelFormat: 'rgb8',
    colorSemantics: {
      family: 'rgb',
      primaries: 'srgb',
      transfer: { kind: 'srgb' },
      matrix: 'identity',
      range: 'full',
      alpha: 'none',
      provenance: 'assumed-default',
      renderingIntent: 'relative',
    },
    options,
    limits: {
      ...defaultImageLimits,
      maxDecodedBytes: config.maxDecodedBytes ?? defaultImageLimits.maxDecodedBytes,
    },
    ...(config.metadata ? { metadata: { xmp: Uint8Array.of(60, 120, 47, 62) } } : {}),
    ...(config.signal ? { signal: config.signal } : {}),
  })
  await encoder.write({
    x: 0,
    y: 0,
    width,
    height,
    stride: width * 3,
    format: 'rgb8',
    data: pixels,
  })
  return { encoder, failure, result: () => ({ writes, bytes, aborts, encodedChecksum }) }
}
const expectClosed = (encoder: ImageEncoder) =>
  expect(counters(encoder)).toMatchObject({ live: 0, allocations: 0 })

describe('JPEG XL optional encoder scratch', () => {
  it('reclaims inactive copies before admitting required storage and preserves the active bytes', () => {
    const memory = new JpegXlEncoderMemory(24)
    const active = memory.allocate(Uint8Array, 8)
    const optional = memory.allocate(Uint8Array, 16)
    optional.set([1, 2, 3, 4, 5, 6, 7, 8])
    active.set(optional.subarray(0, 8))
    let reclaimed = 0
    memory.registerReclaimer(() => {
      memory.release(optional)
      reclaimed++
    })
    const required = memory.allocate(Uint8Array, 16)
    expect([...active]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(required.length).toBe(16)
    expect(reclaimed).toBe(1)
    expect(memory.liveBytes).toBe(24)
    expect(memory.peakBytes).toBe(24)
    memory.release(required)
    expect(() => memory.allocate(Uint8Array, 17)).toThrow()
    expect(reclaimed).toBe(1)
    memory.close()
    expect(memory.liveAllocations).toBe(0)
  })

  it('still refuses storage beyond the original limit after reclaiming scratch', () => {
    const memory = new JpegXlEncoderMemory(24)
    const required = memory.allocate(Uint8Array, 16)
    const optional = memory.allocate(Uint8Array, 8)
    const unregister = memory.registerReclaimer(() => {
      memory.release(optional)
      unregister()
    })
    expect(() => memory.allocate(Uint8Array, 9)).toThrow()
    expect(memory.liveBytes).toBe(16)
    expect(required.length).toBe(16)
    expect(memory.allocate(Uint8Array, 8).length).toBe(8)
    expect(memory.peakBytes).toBe(24)
    memory.close()
  })

  it.each([false, true])(
    'forgets reclaimers when a nested async=%s scope finishes',
    async (async) => {
      const memory = new JpegXlEncoderMemory(24)
      let reclaimed = 0
      const action = () => {
        const optional = memory.allocate(Uint8Array, 16)
        memory.registerReclaimer(() => {
          reclaimed++
          memory.release(optional)
        })
      }
      if (async) await memory.runAsync(async () => action())
      else memory.run(action)
      expect(memory.liveBytes).toBe(0)
      memory.allocate(Uint8Array, 24)
      expect(() => memory.allocate(Uint8Array, 1)).toThrow()
      expect(reclaimed).toBe(0)
      memory.close()
    },
  )

  it('unregisters idempotently without silently discarding required storage', () => {
    const memory = new JpegXlEncoderMemory(24)
    const optional = memory.allocate(Uint8Array, 24)
    const unregister = memory.registerReclaimer(() => memory.release(optional))
    unregister()
    unregister()
    expect(() => memory.allocate(Uint8Array, 1)).toThrow()
    expect(memory.liveBytes).toBe(24)
    memory.close()
  })

  it('rejects registration after the allocation scope closes', () => {
    const memory = new JpegXlEncoderMemory(24)
    memory.close()
    expect(() => memory.registerReclaimer(() => {})).toThrow('closed')
  })
})

describe('JPEG XL actual encoder allocations', () => {
  it.each([1, 7] as const)(
    'cancels grouped lossless search at effort %i without output or retained storage',
    async (effort) => {
      const controller = new AbortController()
      const run = await prepare(
        { mode: 'lossless', effort },
        { width: 513, height: 512, signal: controller.signal },
      )
      const reason = new Error('cancel grouped lossless search')
      const timer = setTimeout(() => controller.abort(reason), 0)
      try {
        await expect(run.encoder.finish()).rejects.toBe(reason)
        expect(run.result()).toMatchObject({ writes: 0, aborts: 1 })
        expectClosed(run.encoder)
      } finally {
        clearTimeout(timer)
      }
    },
    60_000,
  )
  it('admits grouped effort-1 lossy scratch and unwinds a rejected allocation', async () => {
    const options = { mode: 'lossy', distance: 1, effort: 1 } as const
    const dimensions = { width: 513, height: 257 }
    const baseline = await prepare(options, dimensions)
    await baseline.encoder.finish()
    const { peak } = counters(baseline.encoder)
    expectClosed(baseline.encoder)
    const at = await prepare({ ...options, maxWorkingBytes: peak }, dimensions)
    await at.encoder.finish()
    expect(at.result().bytes).toBe(baseline.result().bytes)
    expect(counters(at.encoder).peak).toBe(peak)
    expectClosed(at.encoder)
    const below = await prepare({ ...options, maxWorkingBytes: peak - 1 }, dimensions)
    await expect(below.encoder.finish()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(below.result()).toMatchObject({ writes: 0, aborts: 1 })
    expectClosed(below.encoder)
  })
  it('retains asynchronous scratch through yields and promotes only returned buffers', async () => {
    const memory = new JpegXlEncoderMemory(1024)
    const retained = await memory.runAsync(async () => {
      memory.allocate(Uint8Array, 100)
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      expect(memory.liveBytes).toBe(100)
      return memory.run(() => ({ pixels: memory.allocate(Uint16Array, 50) }))
    })
    expect(retained.pixels.length).toBe(50)
    expect(memory.liveBytes).toBe(100)
    memory.release(retained.pixels)
    await expect(
      memory.runAsync(async () => {
        memory.allocate(Uint8Array, 200)
        await Promise.resolve()
        throw new Error('cancelled search')
      }),
    ).rejects.toThrow('cancelled search')
    expect(memory.liveBytes).toBe(0)
    memory.close()
  })
  it.each([513, 1025])('cancels a timer during effort-7 search at width %i', async (width) => {
    const controller = new AbortController()
    const run = await prepare({ effort: 7 }, { width, height: 17, signal: controller.signal })
    const reason = new Error('cancel during candidate search')
    let timer = setTimeout(() => {
      timer = setTimeout(() => controller.abort(reason), 0)
    }, 0)
    try {
      await expect(run.encoder.finish()).rejects.toBe(reason)
      expect(counters(run.encoder).peak).toBeGreaterThan(width * 17 * 3 * 2)
      expect(run.result()).toMatchObject({ writes: 0, aborts: 1 })
      expectClosed(run.encoder)
    } finally {
      clearTimeout(timer)
    }
  })
  it('checks capacity before the allocating constructor runs', () => {
    let allocations = 0
    class CountedBytes extends Uint8Array {
      constructor(length: number) {
        super(length)
        allocations += 1
      }
    }
    const memory = new JpegXlEncoderMemory(16)
    memory.allocate(CountedBytes, 16)
    expect(() => memory.allocate(CountedBytes, 1)).toThrow(/maxWorkingBytes/)
    expect(allocations).toBe(1)
    expect(memory.peakBytes).toBe(16)
    memory.close()
    expect(memory.liveBytes).toBe(0)
  })
  it('counts aliases once and unwinds nested scopes on exceptions', () => {
    const memory = new JpegXlEncoderMemory(1024)
    const escaped = memory.run(() => {
      const buffer = memory.allocate(Uint8Array, 100)
      memory.run(() => memory.allocate(Uint16Array, 50))
      return { first: buffer.subarray(0, 10), second: buffer.subarray(10) }
    })
    expect(memory.liveBytes).toBe(100)
    expect(memory.peakBytes).toBe(200)
    expect(() =>
      memory.run(() => {
        memory.allocate(Uint8Array, 50)
        throw new Error('failed')
      }),
    ).toThrow('failed')
    expect(memory.liveBytes).toBe(100)
    memory.release(escaped.first)
    expect(() => memory.release(escaped.second)).toThrow(/released twice/)
    memory.close()
  })
  it('accounts for the old and new writer capacities while growing', () => {
    const memory = new JpegXlEncoderMemory(767)
    const writer = new JpegXlBitWriter(memory)
    for (let i = 0; i < 256; i += 1) writer.writeBits(0, 8)
    expect(() => writer.writeBits(0, 8)).toThrow(/maxWorkingBytes/)
    expect(memory.liveBytes).toBe(256)
    memory.close()
  })
  it('recovers the original effort-1 stream at its budget and rejects below the new minimum', async () => {
    const required = 103_131
    const baseline = await prepare({ effort: 1 }, { checksum: true })
    await baseline.encoder.finish()
    expect(baseline.result()).toMatchObject({ bytes: 578, encodedChecksum: 1595657910 })
    expectClosed(baseline.encoder)
    const originalBudget = await prepare(
      { effort: 1, maxWorkingBytes: 104_966 },
      { checksum: true },
    )
    await originalBudget.encoder.finish()
    expect(originalBudget.result()).toMatchObject({ bytes: 1888, encodedChecksum: 979580636 })
    expect(counters(originalBudget.encoder).peak).toBeLessThanOrEqual(104_966)
    expectClosed(originalBudget.encoder)
    const at = await prepare({ effort: 1, maxWorkingBytes: required }, { checksum: true })
    await at.encoder.finish()
    expect(at.result()).toMatchObject({ bytes: 1888, encodedChecksum: 979580636 })
    expect(counters(at.encoder).peak).toBe(required)
    expectClosed(at.encoder)
    const below = await prepare({ effort: 1, maxWorkingBytes: required - 1 })
    await expect(below.encoder.finish()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(below.result()).toMatchObject({ writes: 0, aborts: 1 })
    expect(counters(below.encoder).peak).toBeLessThan(required)
    expectClosed(below.encoder)
  })
  it.each([3, 5] as const)(
    'effort %i succeeds at its measured budget and fails one byte below it',
    async (effort) => {
      const baseline = await prepare({ effort })
      await baseline.encoder.finish()
      const { peak } = counters(baseline.encoder)
      expectClosed(baseline.encoder)
      const at = await prepare({ effort, maxWorkingBytes: peak })
      await at.encoder.finish()
      expect(counters(at.encoder).peak).toBe(peak)
      expect(at.result().bytes).toBe(baseline.result().bytes)
      expectClosed(at.encoder)
      const below = await prepare({ effort, maxWorkingBytes: peak - 1 })
      await expect(below.encoder.finish()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
      expect(below.result()).toMatchObject({ writes: 0, aborts: 1 })
      expect(counters(below.encoder).peak).toBeLessThan(peak)
      expectClosed(below.encoder)
    },
  )
  it('retains the original effort-7 minimum and rejects one byte below it', async () => {
    // Independently exact prior stream, before optional learned palette search.
    const required = 221_988
    const at = await prepare({ effort: 7, maxWorkingBytes: required }, { checksum: true })
    await at.encoder.finish()
    expect(counters(at.encoder).peak).toBe(required)
    expect(at.result()).toMatchObject({ bytes: 586, encodedChecksum: 3_265_037_986 })
    expectClosed(at.encoder)
    const below = await prepare({ effort: 7, maxWorkingBytes: required - 1 })
    await expect(below.encoder.finish()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(below.result()).toMatchObject({ writes: 0, aborts: 1 })
    expect(counters(below.encoder).peak).toBeLessThan(required)
    expectClosed(below.encoder)
  })
  it('retains exact effort-7 output below the optional palette search peak', async () => {
    const baseline = await prepare({ effort: 7 }, { checksum: true })
    await baseline.encoder.finish()
    const { peak } = counters(baseline.encoder)
    expectClosed(baseline.encoder)
    for (const maxWorkingBytes of [peak, peak - 1]) {
      const bounded = await prepare({ effort: 7, maxWorkingBytes }, { checksum: true })
      await bounded.encoder.finish()
      expect(bounded.result().bytes).toBe(baseline.result().bytes)
      expect(bounded.result().encodedChecksum).toBe(baseline.result().encodedChecksum)
      expect(counters(bounded.encoder).peak).toBeLessThanOrEqual(maxWorkingBytes)
      expectClosed(bounded.encoder)
    }
  })
  it('bounds single-group effort-7 storage at the 1024-pixel edge', async () => {
    // A 65th row crosses the 65,536-sample training threshold.
    const height = exhaustiveJpegXl ? 768 : 65
    const maxWorkingBytes = (exhaustiveJpegXl ? 96 : 8) * 1024 * 1024
    const run = await prepare({ effort: 7, maxWorkingBytes }, { width: 1024, height })
    await run.encoder.finish()
    expect(counters(run.encoder).peak).toBeLessThanOrEqual(maxWorkingBytes)
    expect(run.result().bytes).toBeGreaterThan(0)
    expectClosed(run.encoder)
  }, 120_000)
  it('rejects the reviewed 512x512 effort-7 reproduction before workspace allocation', async () => {
    const run = await prepare(
      { effort: 7 },
      { width: 512, height: 512, maxDecodedBytes: 1_048_577 },
    )
    await expect(run.encoder.finish()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(counters(run.encoder).peak).toBe(786432)
    expect(run.result()).toMatchObject({ writes: 0, aborts: 1 })
    expectClosed(run.encoder)
  })
  it.each([1, 3, 5, 7] as const)(
    'bounds effort %i storage across groups ending with a one-column group',
    async (effort) => {
      const height = 17
      const maxWorkingBytes = 4 * 1024 * 1024
      const peakAboveInput = async (width: number) => {
        const run = await prepare({ effort, maxWorkingBytes }, { width, height })
        await run.encoder.finish()
        const { peak } = counters(run.encoder)
        expect(peak).toBeGreaterThan(width * height * 3)
        expect(peak).toBeLessThanOrEqual(maxWorkingBytes)
        expect(run.result().bytes).toBeGreaterThan(0)
        expectClosed(run.encoder)
        return peak - width * height * 3
      }
      // Two more full groups can retain their compressed sections, but even
      // one additional set of 1024 × 17 RGB Int32 planes would exceed 128 KiB.
      const twoGroups = await peakAboveInput(1025)
      expect(await peakAboveInput(3073)).toBeLessThanOrEqual(twoGroups + 128 * 1024)
    },
    30_000,
  )
  if (exhaustiveJpegXl)
    it.each([1, 3, 5, 7] as const)(
      'bounds native 24 MP effort %i owned storage',
      async (effort) => {
        const run = await prepare(
          { effort, maxWorkingBytes: 256 * 1024 * 1024 },
          { width: 6000, height: 4000 },
        )
        await run.encoder.finish()
        expect(counters(run.encoder).peak).toBeGreaterThan(72_000_000)
        expect(counters(run.encoder).peak).toBeLessThanOrEqual(256 * 1024 * 1024)
        expectClosed(run.encoder)
      },
      // Allow compression-first effort-7 search to finish on shared CI CPUs.
      240_000,
    )
  it.each([1, 2, 3, 4])(
    'cleans up sink failure at output stage %i, including failed abort',
    async (failAt) => {
      const run = await prepare({ effort: 7 }, { metadata: true, failAt, failAbort: true })
      await expect(run.encoder.finish()).rejects.toBe(run.failure)
      expect(run.result().aborts).toBe(1)
      expectClosed(run.encoder)
    },
  )
  it('retains in-flight write ownership until explicit abort settles the encoder', async () => {
    let entered: () => void = () => {},
      resume: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const pending = new Promise<void>((resolve) => {
      resume = resolve
    })
    const run = await prepare(
      { effort: 7 },
      {
        onWrite: async (index) => {
          if (index === 1) {
            entered()
            await pending
          }
        },
      },
    )
    const finishing = run.encoder.finish()
    const reason = new Error('cancel pending output')
    const rejection = expect(finishing).rejects.toBe(reason)
    await started
    await run.encoder.abort?.(reason)
    expect(counters(run.encoder).live).toBeGreaterThan(0)
    resume()
    await rejection
    expectClosed(run.encoder)
    expect(run.result().aborts).toBe(1)
  })
  it('cancels after the last metadata write without reporting success', async () => {
    const controller = new AbortController()
    const run = await prepare(
      {},
      {
        metadata: true,
        signal: controller.signal,
        onWrite: async (index) => {
          if (index === 4) controller.abort()
        },
      },
    )
    await expect(run.encoder.finish()).rejects.toMatchObject({ name: 'AbortError' })
    expectClosed(run.encoder)
  })
  it('bounds encoded output before writing any bytes, including metadata', async () => {
    const run = await prepare({ maxOutputBytes: 64 }, { metadata: true })
    await expect(run.encoder.finish()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(run.result().writes).toBe(0)
    expectClosed(run.encoder)
  })
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid working limit %s',
    async (maxWorkingBytes) => {
      await expect(prepare({ maxWorkingBytes })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    },
  )
})
