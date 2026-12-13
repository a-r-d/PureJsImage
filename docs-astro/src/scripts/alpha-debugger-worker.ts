import { createImageLibrary, ImageError } from '../../../src/browser.ts'
import { jpegCodec } from '../../../src/codec-entries/jpeg.ts'
import { pngCodec } from '../../../src/codec-entries/png.ts'
import { webpCodec } from '../../../src/codec-entries/webp.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

const images = createImageLibrary([pngCodec, webpCodec, jpegCodec])
const limits = {
  maxInputBytes: 16 * 1024 * 1024,
  maxWidth: 4096,
  maxHeight: 4096,
  maxPixels: 4194304,
  maxDecodedBytes: 64 * 1024 * 1024,
  maxFrames: 1,
}

self.addEventListener('message', async (event: MessageEvent<unknown>) => {
  if (!isDedicatedWorkerMessage(event) || !(event.data instanceof File)) return
  try {
    const image = await images.open(event.data, { limits, tolerantDecoding: false })
    const { width, height, data } = await image.toRaw({ format: 'rgba8' })
    self.postMessage({ width, height, data }, { transfer: [data.buffer] })
  } catch (error) {
    self.postMessage(
      error instanceof ImageError && error.code === 'LIMIT_EXCEEDED'
        ? 'Image exceeds a limit. Choose a smaller still image.'
        : 'Could not decode this file. Choose a valid still PNG, WebP or JPEG.',
    )
  }
})
