import { readFileSync } from 'node:fs'

// Linux getrusage can retain a higher RSS from the parent at fork. VmHWM
// describes the current address space, starting at exec.
export const peakRssBytes = (): number => {
  if (process.platform !== 'linux') return process.resourceUsage().maxRSS * 1024
  const kb = Number(readFileSync('/proc/self/status', 'utf8').match(/^VmHWM:\s+(\d+)/m)?.[1])
  if (!Number.isFinite(kb) || kb <= 0) throw new Error('Missing process RSS high-water mark')
  return kb * 1024
}
