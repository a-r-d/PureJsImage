import type { ImageWorker } from 'purejsimage/worker'

// Use a client whose worker registers the JPEG codec and any other input codecs.
export function compressUpload(
  client: ImageWorker,
  file: File,
  maxBytes: number,
  signal: AbortSignal,
) {
  return client.run(
    file,
    {
      format: 'jpeg',
      autoOrient: true,
      resize: { width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true },
      quality: 90,
      sizeTarget: { maxBytes, minQuality: 45, fallbackWidth: 640 },
    },
    { signal },
  )
}
