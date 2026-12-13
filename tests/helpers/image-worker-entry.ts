import { createImageLibrary, type ImageCodec, ImageError } from '../../src/browser.ts'
import { avifCodec } from '../../src/codec-entries/avif.ts'
import { jpegCodec } from '../../src/codec-entries/jpeg.ts'
import { pngCodec } from '../../src/codec-entries/png.ts'
import { webpCodec } from '../../src/codec-entries/webp.ts'
import { serveImageWorker } from '../../src/worker.ts'

// Count source reads on multi-attempt uploads when the worker disables sample caching.
let decodes = 0
const jpeg: ImageCodec = {
  ...jpegCodec,
  createDecoder(...args) {
    if (!jpegCodec.createDecoder) throw new Error('Missing JPEG decoder')
    decodes++
    return jpegCodec.createDecoder(...args)
  },
}
globalThis.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
  if (data === 'decode-count') globalThis.postMessage(decodes)
  decodes = 0
})
const images = createImageLibrary([jpeg, pngCodec, webpCodec, avifCodec])
for (const maxCacheBytes of [-1, 0.5, Infinity]) {
  try {
    serveImageWorker(images, { maxCacheBytes })
    throw new Error('Worker accepted an invalid cache size')
  } catch (error) {
    if (!(error instanceof ImageError && error.code === 'INVALID_INPUT')) throw error
  }
}
serveImageWorker(images, {
  maxCacheBytes: 0,
  maxOutputBytes: 2048,
  limits: { maxPixels: 4096 },
})
