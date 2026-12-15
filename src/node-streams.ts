import { addAbortListener } from 'node:events'
import { ServerResponse } from 'node:http'
import { addAbortSignal, Duplex, Readable, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import type { AbortOptions } from './abort.ts'
import { invalidInput } from './errors.ts'
import { type ImageSink, sinkSignal } from './sink.ts'
import { type StreamSourceOptions, streamSource } from './streams.ts'

// The packed declarations must remain usable without installing Node's type definitions.
interface NodeWritable {
  write(chunk: Uint8Array, done: (error?: Error | null) => void): boolean
  end(): unknown
  destroy(error?: Error): unknown
}
interface NodeReadable extends AsyncIterable<unknown> {
  destroy(error?: Error): unknown
}

/** Take ownership of a writable and await each write callback before releasing the encoder's bytes. */
export function nodeSink(stream: NodeWritable, { signal }: AbortOptions = {}): ImageSink {
  // HTTP/1 responses implement Writable but inherit directly from Stream at runtime.
  if (!(stream instanceof Writable || stream instanceof ServerResponse))
    throw invalidInput('Expected a Node writable stream')
  let rejectWrite: ((error: unknown) => void) | undefined
  const completion = finished(stream, { readable: false, cleanup: true })
  // Some writables can close while a write is pending without calling its callback.
  void completion.then(
    () => rejectWrite?.(invalidInput('Writable ended during a write')),
    (error) => rejectWrite?.(error),
  )
  // Duplex streams such as PassThrough can retain the original bytes in
  // their readable queue after the write callback fires.
  const queued = stream instanceof Duplex
  const bindAbort = (trigger: AbortSignal) => {
    if (!queued || trigger.aborted) {
      addAbortSignal(trigger, stream)
      return
    }
    // addAbortSignal alone stays bound until both sides finish. Only let
    // cancellation destroy a duplex while we still own the writable.
    const listener = addAbortListener(trigger, () => {
      if (!stream.writableFinished) addAbortSignal(trigger, stream)
    })
    const detach = () => listener[Symbol.dispose]()
    void completion.then(detach, detach)
  }
  if (signal) bindAbort(signal)
  return {
    [sinkSignal](execution) {
      if (execution !== signal) bindAbort(execution)
    },
    async write(chunk) {
      if (rejectWrite) throw invalidInput('Concurrent sink writes')
      if (!stream.writable) throw stream.errored ?? invalidInput('Writable is closed')
      try {
        await new Promise<void>((resolve, reject) => {
          rejectWrite = reject
          stream.write(queued ? Buffer.from(chunk) : chunk, (error) =>
            error ? reject(error) : resolve(),
          )
        })
      } finally {
        rejectWrite = undefined
      }
    },
    async close() {
      stream.end()
      await completion
    },
    async abort(reason) {
      stream.destroy(reason instanceof Error ? reason : undefined)
      await completion.catch(() => {})
    },
  }
}

/** Read a Node binary stream into the portable paged source. */
export function nodeSource(stream: NodeReadable, options?: StreamSourceOptions) {
  if (!(stream instanceof Readable)) throw invalidInput('Expected a Node readable stream')
  return streamSource(
    {
      getReader: () => Readable.toWeb(stream, { strategy: { highWaterMark: 1 } }).getReader(),
    },
    options,
  )
}
