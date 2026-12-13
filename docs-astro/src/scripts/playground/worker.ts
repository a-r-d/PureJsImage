import { createImageLibrary, ImageError } from '../../../../src/browser.ts'
import { jpegCodec } from '../../../../src/codec-entries/jpeg.ts'
import { pngCodec } from '../../../../src/codec-entries/png.ts'
import { isDedicatedWorkerMessage } from '../worker-message.ts'
import { limits, settingsFrom } from './settings.ts'

const images = createImageLibrary([jpegCodec, pngCodec])

self.addEventListener('message', async (event: MessageEvent<unknown>) => {
  if (!isDedicatedWorkerMessage(event)) return
  const request = event.data
  if (
    !request ||
    typeof request !== 'object' ||
    !('input' in request) ||
    !(request.input instanceof Blob) ||
    !('settings' in request)
  )
    return
  try {
    const { width, height, fit, format, quality, x, y } = settingsFrom(request.settings)
    const image = await images.open(request.input, { limits })
    const metadata = await image.metadata()
    const resized = image.autoOrient().resize({
      width,
      height,
      fit,
      ...(fit === 'cover' && { position: { x: x / 100, y: y / 100 } }),
    })
    const blob = await (format === 'png' ? resized.png() : resized.jpeg({ quality })).toBlob()
    // Use the decoder's format for the preview, regardless of the file picker's MIME type.
    const type = metadata.mimeType
    if (type !== 'image/jpeg' && type !== 'image/png') throw new Error('Unsupported image')
    const original = request.input.slice(0, request.input.size, type)
    self.postMessage({ blob, original })
  } catch (error) {
    self.postMessage({
      error:
        error instanceof ImageError && error.code === 'LIMIT_EXCEEDED'
          ? 'Try a still image up to 12 MB and 16 megapixels, with neither side over 8192 pixels.'
          : 'Could not resize this file. Try a different JPEG or PNG, or reset to the sample.',
    })
  }
})
