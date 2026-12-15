import { type AbortOptions, combineAbortSignals, waitForPromise } from './abort.ts'
import { invalidInput, limitExceeded } from './errors.ts'
import { type ImageSink, sinkSignal } from './sink.ts'
import type { ImageSource } from './source.ts'

/** The sink owns the writable until close or abort. Acquire the lock on first use. */
export function webSink(
  stream: WritableStream<Uint8Array>,
  { signal }: AbortOptions = {},
): ImageSink {
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined
  let closed = false
  const ownSignal = signal
  // Direct callers have no pipeline to call abort() between writes.
  function cancel() {
    void writer?.abort(ownSignal?.reason).catch(() => {})
    release()
  }
  function acquire() {
    if (closed) throw invalidInput('Stream sink is closed')
    if (!writer) {
      writer = stream.getWriter()
      ownSignal?.addEventListener('abort', cancel, { once: true })
    }
    return writer
  }
  function release() {
    closed = true
    ownSignal?.removeEventListener('abort', cancel)
    writer?.releaseLock()
    writer = undefined
  }
  return {
    [sinkSignal](execution) {
      signal = combineAbortSignals(execution, signal)
    },
    async write(chunk) {
      signal?.throwIfAborted()
      // A TransformStream can queue the chunk for a reader after write resolves.
      await waitForPromise(acquire().write(Uint8Array.from(chunk)), signal)
    },
    async close() {
      signal?.throwIfAborted()
      try {
        await waitForPromise(acquire().close(), signal)
      } finally {
        release()
      }
    },
    async abort(error) {
      if (closed) return
      try {
        // Web Streams may defer abort until an outstanding write completes.
        // Cancellation must still release our lock if that write never settles.
        const cleanup = acquire().abort(error)
        if (signal?.aborted) void cleanup.catch(() => {})
        else await cleanup.catch(() => {})
      } finally {
        release()
      }
    },
  }
}

export interface StreamSourceOptions extends AbortOptions {
  /** Limit on retained encoded bytes. Defaults to 32 MiB. */
  readonly maxInputBytes?: number
}

const pageSize = 65536

function checkLimit(maxInputBytes: number) {
  if (!Number.isSafeInteger(maxInputBytes) || maxInputBytes < 1)
    throw invalidInput('Invalid stream byte limit')
}

/** Make a replayable random-access source, keeping the compressed input in bounded pages. */
export async function streamSource(
  stream: {
    getReader(): {
      read(): Promise<{ done?: boolean; value?: unknown }>
      cancel(reason?: unknown): Promise<void>
      releaseLock(): void
    }
  },
  { signal, maxInputBytes = 32 * 1024 * 1024 }: StreamSourceOptions = {},
): Promise<ImageSource> {
  checkLimit(maxInputBytes)
  signal?.throwIfAborted()
  const reader = stream.getReader()
  const pages: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      signal?.throwIfAborted()
      const { done, value } = await waitForPromise(reader.read(), signal)
      if (done) break
      if (!(value instanceof Uint8Array)) throw invalidInput('Expected a byte stream')
      if (value.length > maxInputBytes - size) throw limitExceeded('Stream exceeds maxInputBytes')
      for (let start = 0; start < value.length; ) {
        const offset = size % pageSize
        let page = pages.at(-1)
        if (!page || !offset) {
          page = new Uint8Array(Math.min(pageSize, maxInputBytes - size))
          pages.push(page)
        }
        const length = Math.min(value.length - start, page.length - offset)
        page.set(value.subarray(start, start + length), offset)
        start += length
        size += length
      }
    }
  } catch (error) {
    // Cancelling a tee (including a cloned Response) waits for its sibling.
    // Start cancellation and release our lock independently of that reader.
    void reader.cancel(error).catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  return {
    size,
    async read(offset, length, options) {
      options?.signal?.throwIfAborted()
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(length) ||
        length < 0
      )
        throw invalidInput('Invalid stream read')
      const count = Math.min(length, Math.max(0, size - offset))
      const output = new Uint8Array(count)
      for (let i = 0; i < count; ) {
        const page = pages[Math.floor(offset / pageSize)]
        if (!page) throw invalidInput('Missing stream page')
        const first = offset % pageSize
        const n = Math.min(page.length - first, count - i)
        output.set(page.subarray(first, first + n), i)
        i += n
        offset += n
      }
      return output
    },
  }
}

/** Fetch a trusted URL or consume a successful response. Redirects are disabled for URLs. */
export async function responseSource(
  input: Response | URL | string,
  options: StreamSourceOptions = {},
) {
  if (options.maxInputBytes !== undefined) checkLimit(options.maxInputBytes)
  options.signal?.throwIfAborted()
  const response =
    typeof input === 'string' || input instanceof URL
      ? await fetch(input, { redirect: 'error', ...(options.signal && { signal: options.signal }) })
      : input
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {})
    throw invalidInput(`Cannot read image response (HTTP ${response.status})`)
  }
  return streamSource(response.body, options)
}
