// Run the same file against src from both checkouts. Disk I/O is outside the timed region.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { openFits } from '../../src/scientific/formats/fits.ts'
import { encodeFits } from '../../src/scientific/formats/fits-writer.ts'

const bytes = readFileSync('docs-astro/public/fixtures/astronomy/galaxy.fits')
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
assert.equal(sha(bytes), '4231fcbd83b9f0b1c5d3aeac21e778f87fabb943ffdd650fe6254e5de1c767e1')
const region = { x: 48, y: 48, width: 448, height: 384 }
const runs = []
let hash: string | undefined
for (let i = 0; i < 21; i++) {
  let reads = 0
  const start = performance.now()
  const doc = await openFits({
    size: bytes.length,
    async read(offset, length) {
      reads++
      return bytes.subarray(offset, offset + length)
    },
  })
  const image = await doc.openImage(0)
  const opened = performance.now()
  let first = 0
  async function* blocks() {
    for await (const block of image.readPlane({ ...region, z: 1, t: 0 })) {
      if (!first) first = performance.now()
      yield block
    }
  }
  const saved = await encodeFits({
    dimensions: [region.width, region.height],
    sampleType: 'uint16',
    blocks: blocks(),
  })
  const end = performance.now()
  hash ??= sha(saved)
  assert.equal(sha(saved), hash)
  runs.push({
    openMs: opened - start,
    firstBlockMs: first - start,
    elapsedMs: end - start,
    sourceBytes: doc.sourceBytesRead,
    reads,
    outputBytes: saved.length,
    peakRssKiB: process.resourceUsage().maxRSS,
  })
}
console.log(
  JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, region, hash, runs }, null, 2),
)
