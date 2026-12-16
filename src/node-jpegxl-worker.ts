import { parentPort } from 'node:worker_threads'
import { runJpegXlJob } from './codecs/jpegxl-worker-job.ts'
import type { JpegXlJob } from './runtime.ts'

parentPort?.on('message', async (job: JpegXlJob) => {
  const bytes = await runJpegXlJob(job)
  parentPort?.postMessage(bytes, bytes?.buffer instanceof ArrayBuffer ? [bytes.buffer] : [])
})
