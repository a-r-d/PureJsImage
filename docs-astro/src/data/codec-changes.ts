import trials from '../../../benchmark/results/public/codec-changes.json' with { type: 'json' }

export { trials }

const median = (samples: number[]) => {
  const ordered = samples.toSorted((a, b) => a - b)
  const left = ordered[Math.floor((ordered.length - 1) / 2)]
  const right = ordered[Math.floor(ordered.length / 2)]
  if (left === undefined || right === undefined) throw new Error('Missing codec timings')
  return (left + right) / 2
}

// Each input contributes one warm median, regardless of the number of trials.
const times = (rows: { baseMs: number[]; currentMs: number[] }[]) => ({
  before: rows.reduce((total, row) => total + median(row.baseMs), 0),
  after: rows.reduce((total, row) => total + median(row.currentMs), 0),
})

export const comparisons = [
  { label: 'Write 256-color PNG and APNG', ...times(trials.png) },
  { label: 'Decode Zstd with checksums', ...times(trials.zstd.filter((row) => row.checksum)) },
  { label: 'Decode Zstd without checksums', ...times(trials.zstd.filter((row) => !row.checksum)) },
]
export const webp = times(trials.webp)
export const baseBytes = trials.webp.reduce((total, row) => total + row.baseBytes, 0)
export const currentBytes = trials.webp.reduce((total, row) => total + row.currentBytes, 0)
export const ms = (value: number) =>
  `${value.toLocaleString('en-US', { maximumFractionDigits: 1 })} ms`
