import { createImageWorker, type ImageWorker } from 'purejsimage/worker'

// Accept one photo up to 12 MiB and let smaller photos share 8 MiB of waiting space.
export function createUploadClient(create: () => Worker) {
  return createImageWorker(create, {
    maxInputBytes: 12 * 1024 * 1024,
    maxQueuedJobs: 3,
    maxQueuedBytes: 8 * 1024 * 1024,
  })
}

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
