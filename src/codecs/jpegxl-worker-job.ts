import type { JpegXlJob } from '../runtime.ts'

/** Only loaded in a codec worker. The owner retries rejected jobs locally. */
export const runJpegXlJob = async (job: JpegXlJob): Promise<Uint8Array | undefined> => {
  try {
    if (job.kind === 'lossy') {
      const { runJpegXlLossyJob } = await import('./jpegxl-parallel-lossy.ts')
      return await runJpegXlLossyJob(job)
    }
    if (job.kind === 'modular') {
      const { runJpegXlModularJob } = await import('./jpegxl-parallel-modular.ts')
      return await runJpegXlModularJob(job)
    }
    if (job.kind === 'encode') {
      const { runJpegXlEncodeJob } = await import('./jpegxl-parallel-encode.ts')
      return await runJpegXlEncodeJob(job)
    }
    const { runJpegXlDecodeJob } = await import('./jpegxl-parallel-decode.ts')
    return await runJpegXlDecodeJob(job)
  } catch {
    return undefined
  }
}
