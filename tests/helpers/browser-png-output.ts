import { createImageLibrary } from '../../src/browser.ts'
import { pngCodec } from '../../src/codec-entries/png.ts'
import { acceleratePngCodec } from '../../src/codecs/png.ts'

export async function borrowedPngRows() {
  const pixels = Uint8Array.from({ length: 96 }, (_, i) => i)
  const scratch = new Uint8Array(pixels.length * 2)
  const codec = acceleratePngCodec(pngCodec, {
    async encode() {
      return {
        filter(data, stride, rows) {
          for (let i = 0; i < rows; i++) scratch[i * 2 + 1] = data[i * stride] ?? 0
          return scratch.subarray(0, rows * 2)
        },
        release() {},
      }
    },
  })
  const images = createImageLibrary([codec])
  const image = images.fromRaw(pixels, { width: 1, height: pixels.length, format: 'gray8' })
  const reopened = await images.open(await image.png().toUint8Array())
  return Array.from((await reopened.toRaw()).data)
}

export async function failPngOutput() {
  // Keep the compressor busy after its first output chunk reaches the sink.
  const data = Uint8Array.from(
    { length: 512 * 256 * 4 },
    (_, i) => Math.imul(i * i, 2654435761) >>> 24,
  )
  const image = createImageLibrary([pngCodec]).fromRaw(data, {
    width: 512,
    height: 256,
    format: 'rgba8',
  })
  const failure = new Error('Destination disconnected')
  let aborted = false
  const result = await image
    .png({ palette: false })
    .toSink({
      async write(chunk) {
        if (chunk.length === 4 && String.fromCharCode(...chunk) === 'IDAT') throw failure
      },
      async close() {},
      async abort(reason) {
        aborted = reason === failure
      },
    })
    .catch((error: unknown) => error)
  return { reported: result === failure, aborted }
}
