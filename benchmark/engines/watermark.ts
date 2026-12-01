import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { Workflow } from '../types.ts'

let watermark: Buffer | undefined

export const prepareWatermark = (workflow: Workflow): void => {
  if (watermark || !workflow.operations?.some((op) => op.type === 'composite')) return
  // Keep the source logo decoder and its 1200x480 bitmap out of each measured engine's RSS.
  watermark = execFileSync(process.execPath, [
    fileURLToPath(new URL('./prepare-watermark.ts', import.meta.url)),
  ])
}

export const preparedWatermark = (): Buffer => {
  if (!watermark) throw new Error('Watermark must be prepared before timing')
  return watermark
}
