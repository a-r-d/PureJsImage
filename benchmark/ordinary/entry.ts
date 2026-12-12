import { createImageLibrary } from '../../src/browser.ts'
import { jpegCodec } from '../../src/codec-entries/jpeg.ts'
import { serveImageWorker } from '../../src/worker.ts'

serveImageWorker(createImageLibrary([jpegCodec]))
