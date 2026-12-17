import { throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'

export const inflateBlock = async (
  format: string,
  encoded: Uint8Array<ArrayBuffer>,
  output: Uint8Array,
  signal?: AbortSignal,
  encoding: 'deflate' | 'gzip' = 'deflate',
): Promise<void> => {
  if (typeof DecompressionStream !== 'function')
    throw unsupportedOperation(`${format} zlib requires DecompressionStream`)
  let cursor = 0
  // Feed bounded compressed spans so an expanding stream cannot queue an entire image.
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (cursor >= encoded.length) controller.close()
      else {
        controller.enqueue(encoded.subarray(cursor, cursor + 8192))
        cursor += 8192
      }
    },
  })
  const reader = stream.pipeThrough(new DecompressionStream(encoding)).getReader()
  let written = 0
  try {
    for (;;) {
      throwIfAborted(signal)
      const next = await reader.read()
      if (next.done) break
      if (next.value.byteLength > output.length - written)
        throw limitExceeded(`${format} zlib exceeds declared size`)
      output.set(next.value, written)
      written += next.value.byteLength
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throwIfAborted(signal)
    if (error instanceof ImageError) throw error
    throw invalidInput(`Invalid ${format} zlib stream`)
  } finally {
    reader.releaseLock()
  }
  if (written !== output.length)
    throw invalidInput(`${format} zlib output is shorter than declared`)
}

/** Compress one bounded zlib member using the runtime's web stream primitive. */
export const deflateBlock = async (
  data: Uint8Array,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> => {
  throwIfAborted(signal)
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw limitExceeded('No available zlib output space')
  let stream: CompressionStream
  try {
    stream = new CompressionStream('deflate')
  } catch {
    throw unsupportedOperation('This runtime does not provide zlib CompressionStream')
  }
  const chunks: Uint8Array[] = []
  let total = 0
  let cursor = 0
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (cursor >= data.length) controller.close()
      else {
        controller.enqueue(Uint8Array.from(data.subarray(cursor, cursor + 65536)))
        cursor += 65536
      }
    },
  })
  await input.pipeThrough(stream).pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        total += chunk.length
        if (total > Math.min(0xffff_ffff, maxBytes))
          throw limitExceeded('Compressed zlib block exceeds output limit')
        chunks.push(chunk)
      },
    }),
    signal === undefined ? {} : { signal },
  )
  const result = new Uint8Array(total)
  let pos = 0
  for (const chunk of chunks) {
    result.set(chunk, pos)
    pos += chunk.length
  }
  return result
}
