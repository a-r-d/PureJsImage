import type { Image, ImageExecutionOptions } from './image-core.ts'

function encode(bytes: Uint8Array & { toBase64?: () => string }): string {
  return bytes.toBase64?.() ?? btoa(String.fromCharCode(...bytes))
}

/** Encode once, collecting Base64 text without first concatenating the file bytes. */
export async function toBase64<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: Readonly<ImageExecutionOptions> = {},
): Promise<string> {
  // Whole triplets keep padding out of the middle of the result. The bounded
  // size is safe to pass to fromCharCode on runtimes without native Base64.
  const pending = new Uint8Array(12 * 1024)
  let used = 0
  const text: string[] = []
  await image.toSink(
    {
      async write(chunk) {
        for (let start = 0; start < chunk.length; ) {
          const length = Math.min(chunk.length - start, pending.length - used)
          pending.set(chunk.subarray(start, start + length), used)
          start += length
          used += length
          if (used === pending.length) {
            text.push(encode(pending))
            used = 0
          }
        }
      },
      async close() {
        if (used) text.push(encode(pending.subarray(0, used)))
        used = 0
      },
      async abort() {
        text.length = 0
      },
    },
    options,
  )
  options.signal?.throwIfAborted()
  return text.join('')
}

/** Return a data URL with the selected output codec's MIME type. */
export async function toDataURL<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: Readonly<ImageExecutionOptions> = {},
): Promise<string> {
  return `data:${image.outputMimeType};base64,${await toBase64(image, options)}`
}
