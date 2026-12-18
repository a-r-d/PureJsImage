import { describe, expect, it, vi } from 'vitest'
import { createEvidenceSession } from '../src/evidence.ts'
import { HttpRangeSource } from '../src/sources/http-range.ts'
import { imageSourceIdentity } from '../src/source-identity.ts'

const bytes = Uint8Array.from({ length: 100 }, (_value, index) => index)

const rangeResponse = (start: number, end: number, size = bytes.byteLength): Response =>
  new Response(bytes.slice(start, end + 1), {
    status: 206,
    headers: { 'content-range': `bytes ${start}-${end}/${size}` },
  })

const parseRange = (init: RequestInit | undefined): { start: number; end: number } | undefined => {
  const raw = new Headers(init?.headers).get('range')
  const match = raw?.match(/^bytes=(\d+)-(\d+)$/)
  if (match === undefined || match === null) return undefined
  return { start: Number(match[1]), end: Number(match[2]) }
}

const immediateFetch: typeof fetch = async (_input, init) => {
  const range = parseRange(init)
  if (range === undefined) return new Response(null, { status: 416 })
  return rangeResponse(range.start, Math.min(range.end, bytes.byteLength - 1))
}

describe('HttpRangeSource cancellation scopes', () => {
  it('quiesces pending physical reads before a measurement baseline changes', async () => {
    let started: (() => void) | undefined
    let cancelled = false
    const readStarted = new Promise<void>((resolve) => {
      started = resolve
    })
    const fetchRange: typeof fetch = async (_input, init) => {
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 416 })
      if (range.start === 0 && range.end === 0) return rangeResponse(0, 0)
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(Uint8Array.of(range.start))
            started?.()
          },
          cancel() {
            cancelled = true
          },
        }),
        {
          status: 206,
          headers: {
            'content-length': String(range.end - range.start + 1),
            'content-range': `bytes ${range.start}-${range.end}/100`,
          },
        },
      )
    }
    const source = await HttpRangeSource.open('https://example.test/quiesce.bin', {
      blockBytes: 16,
      fetch: fetchRange,
    })
    const read = source.read(16, 1)
    await readStarted
    await source.quiesce()

    await expect(read).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancelled).toBe(true)
  })

  it('uses an opt-in HEAD size fallback when Content-Range is hidden by CORS', async () => {
    const methods: string[] = []
    const fetchRange: typeof fetch = async (_input, init) => {
      const method = init?.method ?? 'GET'
      methods.push(method)
      if (method === 'HEAD') {
        return new Response(null, { status: 200, headers: { 'content-length': '100' } })
      }
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 416 })
      return new Response(bytes.slice(range.start, Math.min(range.end, 99) + 1), { status: 206 })
    }
    const source = await HttpRangeSource.open('https://example.test/cors-range.bin', {
      allowHeadSizeFallback: true,
      blockBytes: 16,
      fetch: fetchRange,
    })
    await expect(source.read(16, 2)).resolves.toEqual(Uint8Array.of(16, 17))
    expect(methods).toEqual(['GET', 'HEAD', 'GET'])
    expect(source.size).toBe(100)
    expect(source.stats).toMatchObject({ requests: 3, bytesFetched: 17, uniqueBytes: 17 })
  })

  it('uses a validated expected size without issuing a duplicate HEAD request', async () => {
    const methods: string[] = []
    const fetchRange: typeof fetch = async (_input, init) => {
      methods.push(init?.method ?? 'GET')
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 400 })
      return new Response(bytes.slice(range.start, Math.min(range.end, 99) + 1), { status: 206 })
    }
    const source = await HttpRangeSource.open('https://example.test/known-size.bin', {
      allowHeadSizeFallback: true,
      blockBytes: 16,
      expectedSize: 100,
      fetch: fetchRange,
    })
    await expect(source.read(16, 2)).resolves.toEqual(Uint8Array.of(16, 17))
    expect(methods).toEqual(['GET', 'GET'])
    expect(source.stats).toMatchObject({ requests: 2, bytesFetched: 17, uniqueBytes: 17 })
  })

  it('rejects an invalid HEAD size when Content-Range is hidden', async () => {
    const fetchRange: typeof fetch = async (_input, init) => {
      if (init?.method === 'HEAD') {
        return new Response(null, { status: 200, headers: { 'content-length': '0' } })
      }
      return new Response(Uint8Array.of(0), { status: 206 })
    }
    await expect(
      HttpRangeSource.open('https://example.test/invalid-head-size.bin', {
        allowHeadSizeFallback: true,
        fetch: fetchRange,
      }),
    ).rejects.toThrow('missing a valid Content-Length')
  })

  it('rejects a visible Content-Length that does not match the requested range', async () => {
    let cancelled = false
    const fetchRange: typeof fetch = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(Uint8Array.of(0))
          },
          cancel() {
            cancelled = true
          },
        }),
        {
          status: 206,
          headers: {
            'content-length': '2',
            'content-range': 'bytes 0-0/100',
          },
        },
      )
    await expect(
      HttpRangeSource.open('https://example.test/incorrect-content-length.bin', {
        fetch: fetchRange,
      }),
    ).rejects.toThrow('Content-Length 2 does not match expected 1')
    expect(cancelled).toBe(true)
  })

  it('cancels and rejects an oversized HTTP 206 stream', async () => {
    let cancelled = false
    const fetchRange: typeof fetch = async (_input, init) => {
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 416 })
      if (range.start === 0 && range.end === 0) return rangeResponse(0, 0)
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(range.end - range.start + 2))
          },
          cancel() {
            cancelled = true
            return new Promise<void>(() => undefined)
          },
        }),
        {
          status: 206,
          headers: { 'content-range': `bytes ${range.start}-${range.end}/100` },
        },
      )
    }
    const source = await HttpRangeSource.open('https://example.test/oversized-stream.bin', {
      blockBytes: 16,
      fetch: fetchRange,
    })
    await expect(source.read(16, 1)).rejects.toThrow('more than the expected 16 bytes')
    expect(cancelled).toBe(true)
  })

  it('stops an infinite HTTP 206 stream after the first excess byte', async () => {
    let cancelled = false
    let chunks = 0
    const fetchRange: typeof fetch = async (_input, init) => {
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 416 })
      if (range.start === 0 && range.end === 0) return rangeResponse(0, 0)
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            chunks += 1
            controller.enqueue(new Uint8Array(8))
          },
          cancel() {
            cancelled = true
          },
        }),
        {
          status: 206,
          headers: { 'content-range': `bytes ${range.start}-${range.end}/100` },
        },
      )
    }
    const source = await HttpRangeSource.open('https://example.test/infinite-stream.bin', {
      blockBytes: 16,
      fetch: fetchRange,
    })
    await expect(source.read(16, 1)).rejects.toThrow('more than the expected 16 bytes')
    expect(cancelled).toBe(true)
    expect(chunks).toBeLessThanOrEqual(4)
  })

  it('rejects a truncated HTTP 206 stream', async () => {
    const fetchRange: typeof fetch = async (_input, init) => {
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 416 })
      if (range.start === 0 && range.end === 0) return rangeResponse(0, 0)
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(8))
            controller.close()
          },
        }),
        {
          status: 206,
          headers: { 'content-range': `bytes ${range.start}-${range.end}/100` },
        },
      )
    }
    const source = await HttpRangeSource.open('https://example.test/truncated-stream.bin', {
      blockBytes: 16,
      fetch: fetchRange,
    })
    await expect(source.read(16, 1)).rejects.toThrow('returned 8 of 16 bytes')
  })

  it('rejects an invalid expected size even after a successful range probe', async () => {
    const fetchRange: typeof fetch = async () => new Response(Uint8Array.of(0), { status: 206 })
    await expect(
      HttpRangeSource.open('https://example.test/invalid-known-size.bin', {
        allowHeadSizeFallback: true,
        expectedSize: 0,
        fetch: fetchRange,
      }),
    ).rejects.toThrow('expected size must be a positive safe integer')
  })

  it('keeps missing and malformed Content-Range strict without the opt-in fallback', async () => {
    const missing: typeof fetch = async () => new Response(Uint8Array.of(0), { status: 206 })
    await expect(
      HttpRangeSource.open('https://example.test/missing-content-range.bin', { fetch: missing }),
    ).rejects.toThrow('missing a valid Content-Range')

    const malformed: typeof fetch = async () =>
      new Response(Uint8Array.of(0), {
        status: 206,
        headers: { 'content-range': 'bytes nope' },
      })
    await expect(
      HttpRangeSource.open('https://example.test/malformed-content-range.bin', {
        allowHeadSizeFallback: true,
        fetch: malformed,
      }),
    ).rejects.toThrow('missing a valid Content-Range')
  })

  it('aborts only the probe when openSignal is aborted during open', async () => {
    const controller = new AbortController()
    const fetchProbe: typeof fetch = async (_input, init) => {
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 416 })
      if (range.start === 0 && range.end === 0) {
        controller.abort()
        const signal = init?.signal
        if (signal?.aborted === true) throw signal.reason
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      }
      return rangeResponse(range.start, Math.min(range.end, bytes.byteLength - 1))
    }
    await expect(
      HttpRangeSource.open('https://example.test/probe-abort.tif', {
        fetch: fetchProbe,
        openSignal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('does not retain a deprecated open signal as the source lifetime', async () => {
    const controller = new AbortController()
    const source = await HttpRangeSource.open('https://example.test/open-only.tif', {
      blockBytes: 16,
      fetch: immediateFetch,
      signal: controller.signal,
    })
    controller.abort()
    await expect(source.read(16, 2)).resolves.toEqual(Uint8Array.of(16, 17))
    expect(source.stats.abortedConsumers).toBe(0)
  })

  it('rejects one of two same-block consumers without aborting the shared fetch', async () => {
    let blockFetches = 0
    let finishBlock: ((response: Response) => void) | undefined
    const fetchRange: typeof fetch = async (_input, init) => {
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 416 })
      if (range.start === 0 && range.end === 0) return rangeResponse(0, 0)
      blockFetches += 1
      return new Promise<Response>((resolve) => {
        finishBlock = resolve
      })
    }
    const source = await HttpRangeSource.open('https://example.test/one-of-two.tif', {
      blockBytes: 16,
      fetch: fetchRange,
    })
    const firstController = new AbortController()
    const first = source.read(16, 2, { signal: firstController.signal })
    const second = source.read(18, 2, { signal: new AbortController().signal })
    await Promise.resolve()
    firstController.abort()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    expect(blockFetches).toBe(1)
    finishBlock?.(rangeResponse(16, 31))
    await expect(second).resolves.toEqual(Uint8Array.of(18, 19))
    expect(blockFetches).toBe(1)
    expect(source.stats).toMatchObject({
      requests: 2,
      coalescedConsumers: 1,
      abortedConsumers: 1,
      transferBytes: 17,
      uniqueBytes: 17,
    })
    expect(source.stats.uniqueBytes).toBeLessThanOrEqual(source.size)
  })

  it('aborts the shared fetch after every same-block consumer aborts', async () => {
    let fetchAborted = false
    const fetchRange: typeof fetch = async (_input, init) => {
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 416 })
      if (range.start === 0 && range.end === 0) return rangeResponse(0, 0)
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (signal == null) {
          reject(new Error('Expected a fetch AbortSignal'))
          return
        }
        signal.addEventListener(
          'abort',
          () => {
            fetchAborted = true
            reject(signal.reason)
          },
          { once: true },
        )
      })
    }
    const source = await HttpRangeSource.open('https://example.test/all-consumers.tif', {
      blockBytes: 16,
      fetch: fetchRange,
    })
    const firstController = new AbortController()
    const secondController = new AbortController()
    const first = source.read(16, 1, { signal: firstController.signal })
    const second = source.read(17, 1, { signal: secondController.signal })
    await Promise.resolve()
    firstController.abort()
    secondController.abort()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchAborted).toBe(true)
    expect(source.stats.abortedConsumers).toBe(2)
    expect(source.stats.coalescedConsumers).toBe(1)
  })

  it('cancels a response body when the last consumer aborts during streaming', async () => {
    let bodyStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      bodyStarted = resolve
    })
    let bodyCancelled = false
    const fetchRange: typeof fetch = async (_input, init) => {
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 416 })
      if (range.start === 0 && range.end === 0) return rangeResponse(0, 0)
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(Uint8Array.of(16, 17, 18, 19))
            bodyStarted?.()
          },
          pull() {
            // Leave the exact reader waiting for the rest of the requested block.
          },
          cancel() {
            bodyCancelled = true
          },
        }),
        {
          status: 206,
          headers: { 'content-range': `bytes ${range.start}-${range.end}/100` },
        },
      )
    }
    const source = await HttpRangeSource.open('https://example.test/stream-cancel.bin', {
      blockBytes: 16,
      fetch: fetchRange,
    })
    const controller = new AbortController()
    const reading = source.read(16, 1, { signal: controller.signal })
    await started
    controller.abort()
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(bodyCancelled).toBe(true))
    expect(source.stats.uniqueBytes).toBe(1) // Only the successful probe.
  })
  it('rejects later reads when the source lifetime signal aborts', async () => {
    const lifetime = new AbortController()
    const source = await HttpRangeSource.open('https://example.test/lifetime.tif', {
      blockBytes: 16,
      fetch: immediateFetch,
      lifetimeSignal: lifetime.signal,
    })
    await expect(source.read(0, 2)).resolves.toEqual(Uint8Array.of(0, 1))
    lifetime.abort()
    await expect(source.read(16, 1)).rejects.toMatchObject({ name: 'AbortError' })
    expect(source.stats.abortedConsumers).toBe(1)
  })

  it('leaves a previous source readable after a replacement open fails', async () => {
    const live = await HttpRangeSource.open('https://example.test/keep.tif', {
      blockBytes: 16,
      fetch: immediateFetch,
    })
    const failedOpen = new AbortController()
    failedOpen.abort()
    await expect(
      HttpRangeSource.open('https://example.test/replace.tif', {
        fetch: immediateFetch,
        openSignal: failedOpen.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    await expect(live.read(32, 3)).resolves.toEqual(Uint8Array.of(32, 33, 34))
  })

  it('refetches after LRU eviction without increasing unique coverage past source size', async () => {
    const requests: string[] = []
    const fetchRange: typeof fetch = async (_input, init) => {
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 416 })
      requests.push(`bytes=${range.start}-${range.end}`)
      return rangeResponse(range.start, Math.min(range.end, bytes.byteLength - 1))
    }
    const source = await HttpRangeSource.open('https://example.test/evict.tif', {
      blockBytes: 16,
      maxCacheBytes: 16,
      fetch: fetchRange,
    })
    await source.read(16, 1)
    await source.read(32, 1)
    await source.read(16, 1)
    expect(requests).toEqual(['bytes=0-0', 'bytes=16-31', 'bytes=32-47', 'bytes=16-31'])
    expect(source.stats.transferBytes).toBe(1 + 16 + 16 + 16)
    expect(source.stats.uniqueBytes).toBe(33)
    expect(source.stats.uniqueBytes).toBeLessThanOrEqual(source.size)
    expect(source.stats.cacheHits).toBe(0)
  })

  it('counts each byte once as unordered, adjacent and adaptive ranges overlap', async () => {
    const received = new Set<number>()
    const source = await HttpRangeSource.open('https://example.test/sparse.npy', {
      blockBytes: 8,
      maxCacheBytes: 32,
      rangePolicy: { kind: 'adaptive', maxBlockBytes: 32, sequentialReadsBeforeGrowth: 1 },
      fetch: async (input, init) => {
        const range = parseRange(init)
        if (!range) throw new Error('Expected a range request')
        for (let i = range.start; i <= range.end; ++i) received.add(i)
        return immediateFetch(input, init)
      },
    })
    // Two islands in the first 32 bytes, a clipped tail, then adjacent reads
    // that grow the block size. A larger block spans both original islands.
    for (const offset of [24, 96, 8, 48, 49, 50, 0, 64, 32, 0]) {
      expect(await source.read(offset, 1)).toEqual(Uint8Array.of(offset))
      expect(source.stats.uniqueBytes).toBe(received.size)
    }
    expect(source.stats.uniqueBytes).toBe(bytes.length)
    expect(source.stats.transferBytes).toBeGreaterThan(bytes.length)
  })

  it('rejects a validator or size change on a later range read', async () => {
    let request = 0
    const fetchRange: typeof fetch = async (_input, init) => {
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 416 })
      request += 1
      return new Response(bytes.slice(range.start, Math.min(range.end, bytes.byteLength - 1) + 1), {
        status: 206,
        headers: {
          'content-range': `bytes ${range.start}-${Math.min(range.end, bytes.byteLength - 1)}/${request === 1 ? 100 : 100}`,
          etag: request === 1 ? '"v1"' : '"v2"',
        },
      })
    }
    const source = await HttpRangeSource.open('https://example.test/validator.tif', {
      blockBytes: 16,
      fetch: fetchRange,
    })
    await expect(source.read(16, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })

    request = 0
    const resized: typeof fetch = async (_input, init) => {
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 416 })
      request += 1
      const size = request === 1 ? 100 : 80
      const end = Math.min(range.end, size - 1)
      return new Response(bytes.slice(range.start, end + 1), {
        status: 206,
        headers: { 'content-range': `bytes ${range.start}-${end}/${size}` },
      })
    }
    const resizedSource = await HttpRangeSource.open('https://example.test/resized.tif', {
      blockBytes: 16,
      fetch: resized,
    })
    await expect(resizedSource.read(16, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('coalesces overlapping multi-block signaled reads into one request per block', async () => {
    const requests: string[] = []
    const fetchRange: typeof fetch = async (_input, init) => {
      const range = parseRange(init)
      if (range === undefined) return new Response(null, { status: 416 })
      requests.push(`bytes=${range.start}-${range.end}`)
      await Promise.resolve()
      return rangeResponse(range.start, Math.min(range.end, bytes.byteLength - 1))
    }
    const source = await HttpRangeSource.open('https://example.test/overlap.tif', {
      blockBytes: 16,
      maxCacheBytes: 64,
      fetch: fetchRange,
    })
    const [first, second] = await Promise.all([
      source.read(8, 20, { signal: new AbortController().signal }),
      source.read(12, 20, { signal: new AbortController().signal }),
    ])
    expect(first).toEqual(bytes.slice(8, 28))
    expect(second).toEqual(bytes.slice(12, 32))
    expect(requests).toEqual(['bytes=0-0', 'bytes=0-15', 'bytes=16-31'])
    expect(source.stats.coalescedConsumers).toBeGreaterThan(0)
    expect(source.stats.uniqueBytes).toBe(32)
    expect(source.stats.uniqueBytes).toBeLessThanOrEqual(source.size)
  })
})

describe('HttpRangeSource signed URLs', () => {
  const signed = 'https://example.test/signed.bin?X-Amz-Signature=SECRET#frag'

  it('leaves query tokens and fragments out of probe and size probe errors', async () => {
    const failing: typeof fetch = async () => {
      throw new TypeError('network down')
    }
    // Exact messages prove that neither the query token nor the fragment is printed.
    await expect(HttpRangeSource.open(signed, { fetch: failing })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'HTTP range probe failed for https://example.test/signed.bin',
    })

    const hiddenRange: typeof fetch = async (_input, init) => {
      if (init?.method === 'HEAD') throw new TypeError('network down')
      return new Response(Uint8Array.of(0), { status: 206 })
    }
    await expect(
      HttpRangeSource.open(signed, { allowHeadSizeFallback: true, fetch: hiddenRange }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'HTTP size probe failed for https://example.test/signed.bin',
    })
  })

  it('records the identity URL in identity and evidence while requesting the signed URL', async () => {
    const requested: string[] = []
    const fetchRange: typeof fetch = async (input, init) => {
      requested.push(String(input))
      return immediateFetch(input, init)
    }
    const session = createEvidenceSession({ mode: 'trace', includeSourceNames: true })
    const source = await HttpRangeSource.open(signed, {
      blockBytes: 16,
      fetch: fetchRange,
      identityUrl: 'https://example.test/signed.bin?version=2',
      evidence: session.context,
    })
    await expect(source.read(16, 2)).resolves.toEqual(Uint8Array.of(16, 17))
    expect(requested).toEqual([signed, new URL(signed).href])
    expect(source[imageSourceIdentity]()).toMatchObject({
      url: 'https://example.test/signed.bin?version=2',
    })
    const report = session.finalize()
    expect(report.sources).toEqual([
      expect.objectContaining({ kind: 'remote', name: 'https://example.test/signed.bin' }),
    ])
    expect(JSON.stringify(report)).not.toContain('SECRET')
  })

  it('rejects an identity URL that names another object before any request', async () => {
    const fetchRange = vi.fn(immediateFetch)
    for (const identityUrl of [
      'https://example.test/other.bin',
      'https://elsewhere.test/signed.bin',
      'not a url',
    ]) {
      await expect(
        HttpRangeSource.open(signed, { fetch: fetchRange, identityUrl }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    expect(fetchRange).not.toHaveBeenCalled()
  })
})
