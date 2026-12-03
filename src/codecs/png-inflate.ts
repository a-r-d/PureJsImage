import { ImageError, invalidInput, limitExceeded } from '../errors.ts'

export const inflateWebPng = async function* (
  compressed: AsyncIterable<Uint8Array<ArrayBuffer>>,
  maximumDecodedBytes: number,
): AsyncGenerator<Uint8Array> {
  const decompressor = new DecompressionStream('deflate')
  const writer = decompressor.writable.getWriter()
  const reader = decompressor.readable.getReader()
  let feedError: unknown
  const feeding = (async () => {
    try {
      for await (const chunk of compressed) {
        await writer.write(chunk)
      }
      await writer.close()
    } catch (error) {
      feedError = error
      try {
        await writer.abort(error)
      } catch {
        // The stored feed error is reported after the readable side settles.
      }
    }
  })()
  let readError: unknown
  let completed = false
  let decodedBytes = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) {
        completed = true
        break
      }
      if (next.value.byteLength > maximumDecodedBytes - decodedBytes) {
        readError = limitExceeded(
          `PNG decompressed data exceeds maxDecodedBytes ${maximumDecodedBytes}`,
        )
        try {
          await reader.cancel(readError)
        } catch {
          // The explicit limit error below is authoritative.
        }
        break
      }
      decodedBytes += next.value.byteLength
      yield next.value
    }
  } catch (error) {
    readError = error
  } finally {
    if (!completed && readError === undefined) {
      try {
        await reader.cancel()
      } catch {
        // The downstream consumer's error remains authoritative.
      }
    }
    reader.releaseLock()
    await feeding
  }
  if (readError instanceof ImageError) throw readError
  if (feedError instanceof ImageError) throw feedError
  if (feedError !== undefined || readError !== undefined) {
    throw invalidInput('PNG image data could not be decompressed')
  }
}
