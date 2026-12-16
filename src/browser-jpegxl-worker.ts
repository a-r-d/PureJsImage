import { runJpegXlJob } from './codecs/jpegxl-worker-job.ts'
import type { JpegXlJob } from './runtime.ts'

// Never install a codec endpoint on a Window, shared worker or service worker.
const scope = globalThis
if (
  'DedicatedWorkerGlobalScope' in scope &&
  typeof scope.DedicatedWorkerGlobalScope === 'function' &&
  scope instanceof scope.DedicatedWorkerGlobalScope
) {
  globalThis.addEventListener('message', async (event: MessageEvent<JpegXlJob>) => {
    // A dedicated worker's implicit owner port normally supplies an empty origin.
    if (event.origin !== '' && event.origin !== globalThis.location.origin) return
    if (!event.isTrusted || event.source !== null) return
    const bytes = await runJpegXlJob(event.data)
    globalThis.postMessage(bytes, {
      transfer: bytes?.buffer instanceof ArrayBuffer ? [bytes.buffer] : [],
    })
  })
}
