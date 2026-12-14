import { addAbortSignal, Readable, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import type { AbortOptions } from './abort.ts'
import { invalidInput } from './errors.ts'
import type { ImageSink } from './sink.ts'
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
  if (!(stream instanceof Writable)) throw invalidInput('Expected a Node writable stream')
  let rejectWrite: ((error: unknown) => void) | undefined
  const completion = finished(stream, { readable: false, cleanup: true })
  // Some writables can close while a write is pending without calling its callback.
  void completion.then(
    () => rejectWrite?.(invalidInput('Writable ended during a write')),
    (error) => rejectWrite?.(error),
  )
  if (signal) addAbortSignal(signal, stream)
  return {
    async write(chunk) {
      if (rejectWrite) throw invalidInput('Concurrent sink writes')
      if (!stream.writable) throw stream.errored ?? invalidInput('Writable is closed')
      try {
        await new Promise<void>((resolve, reject) => {
          rejectWrite = reject
          stream.write(chunk, (error) => (error ? reject(error) : resolve()))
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
  return streamSource(Readable.toWeb(stream, { strategy: { highWaterMark: 1 } }), options)
}
