import { serveImageWorker } from 'purejsimage/worker'
import { images, limits } from './jpeg.ts'

/** Call once in the dedicated worker created by ImageOptimizerOptions.createWorker. */
export function installImageWorker(): void {
  serveImageWorker(images, { limits })
}
