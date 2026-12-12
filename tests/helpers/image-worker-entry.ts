import { createImageLibrary } from '../../src/browser.ts'
import { avifCodec } from '../../src/codec-entries/avif.ts'
import { jpegCodec } from '../../src/codec-entries/jpeg.ts'
import { pngCodec } from '../../src/codec-entries/png.ts'
import { webpCodec } from '../../src/codec-entries/webp.ts'
import { serveImageWorker } from '../../src/worker.ts'

serveImageWorker(createImageLibrary([jpegCodec, pngCodec, webpCodec, avifCodec]), {
  maxOutputBytes: 2048,
  limits: { maxPixels: 4096 },
})
