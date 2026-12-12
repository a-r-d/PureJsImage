import { ImageError } from 'purejsimage/browser'
import { preparePhoto } from './photo.ts'

self.onmessage = async ({ data }: MessageEvent<unknown>) => {
  if (
    !data ||
    typeof data !== 'object' ||
    !('file' in data) ||
    !(data.file instanceof File) ||
    !('maxBytes' in data) ||
    typeof data.maxBytes !== 'number'
  ) {
    self.postMessage('Choose a JPEG and a file size limit.')
    return
  }
  try {
    self.postMessage(await preparePhoto(data.file, data.maxBytes))
  } catch (error) {
    self.postMessage(
      error instanceof ImageError && error.code === 'LIMIT_EXCEEDED'
        ? 'Try a smaller photo or raise the output limit.'
        : 'Cannot read this photo. Try a different JPEG.',
    )
  }
}
