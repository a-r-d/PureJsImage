// Run each workload in an isolated Node 24 process. These are generated
// memory-source reads. There is no FITS parsing, filesystem or network I/O.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpus } from 'node:os'
import type { AstroSource } from '../../src/scientific/astronomy/frame.ts'
import { stackTiles } from '../../src/scientific/astronomy/stack.ts'

const workloads = [
  { method: 'mean', side: 512, count: 9 },
  { method: 'median', side: 512, count: 9 },
  { method: 'sigma-clipped', side: 512, count: 9 },
  { method: 'mean', side: 512, count: 72 },
  { method: 'median', side: 512, count: 72 },
  { method: 'mean', side: 2048, count: 72 },
] as const

async function run(test: (typeof workloads)[number]) {
  const { method, side, count } = test
  let reads = 0,
    bytes = 0,
    largestTile = 0,
    first = 0,
    valid = 0,
    error = 0
  const inputs = Array.from(
    { length: count },
    (_, i): AstroSource => ({
      width: side,
      height: side,
      async read({ width, height, x, y }) {
        const data = new Float32Array(width * height)
        for (let j = 0; j < height; j++) {
          let value = x + 0.5 * (y + j) + (i % 9) - 4
          for (let k = 0; k < width; k++) data[j * width + k] = value++
        }
        reads++
        bytes += data.byteLength
        largestTile = Math.max(largestTile, data.byteLength)
        return { width, height, data }
      },
    }),
  )
  const start = performance.now()
  for await (const tile of stackTiles(inputs, { method })) {
    if (!first) first = performance.now() - start
    for (let j = 0; j < tile.height; j++) {
      for (let k = 0; k < tile.width; k++) {
        const i = j * tile.width + k
        if (tile.coverage[i] === count && tile.mask[i]) valid++
        error = Math.max(error, Math.abs((tile.data[i] ?? NaN) - (tile.x + k + 0.5 * (tile.y + j))))
      }
    }
  }
  const elapsed = performance.now() - start
  assert.equal(valid, side * side)
  assert.equal(error, 0)
  assert.equal(bytes, side * side * count * 4)
  return {
    ...test,
    reads,
    bytes,
    largestTile,
    firstTileMs: first,
    totalMs: elapsed,
    sourceMiBPerSecond: bytes / 1048.576 / elapsed,
    maxAbsoluteError: error,
    peakRssKiB: process.resourceUsage().maxRSS,
  }
}

if (process.argv[2] === undefined) {
  const tasks = workloads.map((_, i) => {
    const output = execFileSync(process.execPath, [import.meta.filename, String(i)], {
      encoding: 'utf8',
    })
    const record: unknown = JSON.parse(output)
    return record
  })
  console.log(
    JSON.stringify(
      { node: process.version, cpu: cpus()[0]?.model, source: 'generated Float32, no I/O', tasks },
      null,
      2,
    ),
  )
} else {
  const workload = workloads[Number(process.argv[2])]
  assert(workload)
  console.log(JSON.stringify(await run(workload)))
}
