import { createImageLibrary, ImageError, Uint8ArraySink } from '../../src/browser.ts'
import { jpegCodec } from '../../src/codec-entries/jpeg.ts'
import { webpCodec } from '../../src/codec-entries/webp.ts'
import { encodeToSize } from '../../src/encode-to-size.ts'

export const run = async (data: number[]) => {
  const source = await createImageLibrary([jpegCodec, webpCodec]).open(
    new Blob([Uint8Array.from(data)]),
  )
  const image = source.resize({ width: 64 })
  const results = []
  for (const format of ['jpeg', 'webp'] as const) {
    const maxBytes = (await image[format]({ quality: 52 }).toUint8Array()).length
    const sink = new Uint8ArraySink()
    const result = await encodeToSize(image[format](), {
      maxBytes,
      ...(format === 'webp' && { sink }),
    })
    const output = result.data ?? sink.toUint8Array()
    const expected = await image[format]({ quality: result.quality }).toUint8Array()
    if (
      result.attempts < 2 ||
      result.bytes !== output.length ||
      output.length > maxBytes ||
      output.length !== expected.length ||
      output.some((byte, i) => expected[i] !== byte)
    )
      throw new Error(`Invalid ${format} result`)
    results.push({ quality: result.quality, attempts: result.attempts, output: Array.from(output) })
  }
  try {
    await encodeToSize(image.jpeg(), { maxBytes: 1, maxAttempts: 2 })
    throw new Error('Expected an impossible target')
  } catch (error) {
    if (!(error instanceof ImageError && error.code === 'LIMIT_EXCEEDED')) throw error
  }
  return results
}
