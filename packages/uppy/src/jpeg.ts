import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

export const images = createImageLibrary([jpegCodec])
export const limits = { maxPixels: 24_000_000, maxDecodedBytes: 96_000_000, maxFrames: 1 }

export interface JpegJob {
  format: 'jpeg'
  autoOrient: boolean
  quality: number
  resize: { width: number; height: number; fit: 'inside'; withoutEnlargement: true }
  sizeTarget: { maxBytes: number; minQuality: number; maxAttempts: number; fallbackWidth?: number }
}

export async function compress(file: Blob, job: JpegJob, signal: AbortSignal) {
  const image = await images.open(file, { limits, signal })
  const photo = (job.autoOrient ? image.autoOrient() : image).resize(job.resize)
  const result = await encodeToSize(photo.jpeg({ quality: job.quality }), {
    ...job.sizeTarget,
    signal,
  })
  return result.data
}
