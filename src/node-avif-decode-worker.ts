import { parentPort } from 'node:worker_threads'
import { decodeRestrictedAv1Intra } from './codecs/av1-intra.ts'
import type { AvifDecodeCell } from './runtime.ts'

parentPort?.on('message', (cells: readonly AvifDecodeCell[]) => {
  const transfer = new Set<ArrayBuffer>()
  const decoded = cells.map(({ sequence, frame }) => {
    const result = decodeRestrictedAv1Intra(sequence, frame)
    for (const plane of [result.y, result.u, result.v])
      if (plane.byteLength && plane.buffer instanceof ArrayBuffer) transfer.add(plane.buffer)
    return result
  })
  parentPort?.postMessage(decoded, [...transfer])
})
