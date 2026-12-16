import durations from './test-durations.json' with { type: 'json' }

// Timing hints only. Vitest discovery determines membership, even for untimed files.
const history: Readonly<Record<string, number>> = durations
// Keep the long photo and memory searches at the front of the full-size shards.
export const durationKey = (
  path: string,
  exhaustive = process.env.PUREJSIMAGE_JPEGXL_EXHAUSTIVE === '1',
) => (exhaustive && path.startsWith('tests/jpegxl') ? `exhaustive:${path}` : path)

export const duration = (path: string) => history[durationKey(path)] ?? history[path] ?? 0

export const slowShardCount = 2
export const shardWorkers = 3

export function balanceFiles(
  files: readonly string[],
  count: number,
  workers: number,
  estimate = duration,
) {
  if (!Number.isInteger(count) || count < 1 || count > files.length)
    throw new Error(`Cannot distribute ${files.length} files across ${count} shards`)
  if (!Number.isInteger(workers) || workers < 1) throw new Error('Invalid worker count')
  if (new Set(files).size !== files.length) throw new Error('Duplicate test file')
  const shards = Array.from(
    { length: count },
    (): { files: string[]; loads: number[]; total: number } => ({
      files: [],
      loads: new Array<number>(workers).fill(0),
      total: 0,
    }),
  )
  // Break ties by total work so the longest searches land on separate runners.
  // Use the same worker count on every machine, independent of host CPU detection.
  const sorted = [...files].sort().sort((a, b) => estimate(b) - estimate(a))
  for (const file of sorted) {
    const shard = shards.reduce((a, b) => {
      const difference = Math.min(...a.loads) - Math.min(...b.loads)
      return (difference || a.total - b.total) <= 0 ? a : b
    })
    const start = Math.min(...shard.loads)
    const ms = estimate(file) || 60_000
    shard.loads[shard.loads.indexOf(start)] = start + ms
    shard.files.push(file)
    shard.total += ms
  }
  return shards.map(({ files, loads }) => ({ files, wallMs: Math.max(...loads) }))
}
