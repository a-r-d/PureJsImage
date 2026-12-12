import { createImageWorker } from '../../src/worker.ts'

const client = createImageWorker(() => new Worker('/entry.js', { type: 'module' }))
export const thumbnail = (input: ArrayBuffer, onProgress: () => void) =>
  client.run(
    input,
    { resize: { width: 800, kernel: 'lanczos3' }, format: 'jpeg', quality: 80 },
    { transfer: true, onProgress },
  )
