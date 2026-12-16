import { runJpegXlJob } from './codecs/jpegxl-worker-job.ts'
import type { JpegXlJob } from './runtime.ts'

globalThis.addEventListener('message', async (event: MessageEvent<JpegXlJob>) => {
  const bytes = await runJpegXlJob(event.data)
  globalThis.postMessage(bytes, {
    transfer: bytes?.buffer instanceof ArrayBuffer ? [bytes.buffer] : [],
  })
})
