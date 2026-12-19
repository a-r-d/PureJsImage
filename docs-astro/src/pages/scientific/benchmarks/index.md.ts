import {
  measurementCells,
  measurementBenchmarks as measurements,
} from '../../../data/measurement-benchmarks.ts'
import baseline from '../../../data/scientific-reader-benchmark.json' with { type: 'json' }

export const prerender = true

const table = (columns: string[], rows: string[][]) =>
  [columns, columns.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n')
const pair = (counts: { readonly median: number; readonly p95: number } | null) =>
  counts ? `${counts.median.toFixed(2)} / ${counts.p95.toFixed(2)}` : '-'

export function GET(): Response {
  const sections = measurements.tables.map(
    (item) => `### ${item.title}

${item.task}

${table(Object.values(item.columns), measurementCells(item))}

${item.observation}

\`\`\`sh
${item.command}
\`\`\`

[Method and source](${item.evidence}) · [Try the workflow](https://purejsimage.com${item.guide})`,
  )
  const { generatedFrom: run, summary } = baseline
  const workloads = baseline.workloads.map((row) => [
    row.title,
    row.readerId,
    row.measurementClass,
    row.status,
    pair(row.timing.totalWallMilliseconds),
    pair(row.timing.timeToFirstEmittedBlockMilliseconds),
    pair(row.source.readCalls),
    pair(row.source.overfetchRatio),
    row.memory.absolutePeakRssBytes?.median.toString() ?? '-',
  ])
  const markdown = `# Scientific reader and measurement benchmarks

## Quick Answer

Grouping adjacent Raman spectra reduced the HTTP requests for one 64-channel sum from 895 to 13. Source verification can still read much more than the selected region. [Download the measurements and reader baseline as JSON](https://purejsimage.com/scientific/benchmarks.json).

## Measurement experiments

Unreleased builds on ${measurements.date}. Node ${measurements.node}, ${measurements.platform}, ${measurements.cpu}. Timings are medians. Cold means a fresh client process with no attempt to clear OS caches. Logical reads count requests to the source. HTTP body bytes count actual data returned by the loopback server. Peak RSS includes process startup. Compare rows within one table.

Run npm ci and npm run build in the development checkout. The first experiment generates its own data. For the others, [prepare and sync the measurement corpus](https://purejsimage.com/scientific/corpus/#repeat) in a sibling checkout.

${sections.join('\n\n')}

## Reader baseline

Recorded ${run.createdAt.slice(0, 10)} at [${run.gitCommit?.slice(0, 8)}](https://github.com/PureJsImage/PureJsImage/commit/${run.gitCommit}) with ${run.engine.id} ${run.engine.version} on Node ${run.environment.nodeVersion}. The ${summary.readerCount} readers produced ${summary.supported} supported results across ${summary.workloadCount} operations. Only the ${summary.representativeWorkloadCount} representative workloads are suitable for speed comparisons.

Pairs show median / p95 over ${run.runs} isolated runs after ${run.warmups} warmup. Peak RSS gives the median process peak. Fixture preparation and output checks are outside the timer.

${table(['Workload', 'Reader', 'Class', 'Status', 'Wall ms', 'First block ms', 'Reads', 'Overfetch', 'Peak RSS bytes'], workloads)}

[Reader harness and range tests](https://github.com/PureJsImage/PureJsImage/blob/main/benchmark/README.md#scientific-reader-source-and-memory-harness)

\`\`\`sh
npm run bench:scientific:smoke
npm run bench:scientific:baseline
npm run bench:scientific:range
\`\`\`
`
  return new Response(markdown, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })
}
