import { type AbortOptions, waitForPromise } from './abort.ts'
import { invalidInput, limitExceeded } from './errors.ts'
import type { ImageSink } from './sink.ts'
import type { ImageSource } from './source.ts'

/** The sink owns the writable until close or abort. Acquire the lock on first use. */
export function webSink(
  stream: WritableStream<Uint8Array>,
  { signal }: AbortOptions = {},
): ImageSink {
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined
  let closed = false
  function acquire() {
    if (closed) throw invalidInput('Stream sink is closed')
    writer ??= stream.getWriter()
    return writer
  }
  function release() {
    closed = true
    writer?.releaseLock()
  }
  return {
    async write(chunk) {
      signal?.throwIfAborted()
      // Encoders can recycle a chunk immediately after this promise settles.
      await waitForPromise(acquire().write(chunk), signal)
    },
    async close() {
      try {
        await acquire().close()
      } finally {
        release()
      }
    },
    async abort(error) {
      if (closed) return
      try {
        await acquire().abort(error)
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
  if (!Number.isSafeInteger(maxInputBytes) || maxInputBytes < 1)
    throw invalidInput('Invalid stream byte limit')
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
    await reader.cancel(error).catch(() => {})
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
  options.signal?.throwIfAborted()
  const response =
    typeof input === 'string' || input instanceof URL
      ? await fetch(input, { redirect: 'error', ...(options.signal && { signal: options.signal }) })
      : input
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {})
    throw invalidInput(`Cannot read image response (HTTP ${response.status})`)
  }
  return streamSource(response.body, options)
}
