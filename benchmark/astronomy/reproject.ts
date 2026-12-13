// Node 24. Compare identical 96x96 reprojections with two source window budgets.
// Run outside the test worker. Each process reports its own high-water mark.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { astroPlane } from '../../src/scientific/astronomy/frame.ts'
import { reprojectSky } from '../../src/scientific/astronomy/reproject.ts'
import { createCelestialWcs } from '../../src/scientific/astronomy/wcs.ts'
import { openFits } from '../../src/scientific/formats/fits.ts'

const bytes = readFileSync('docs-astro/public/fixtures/astronomy/galaxy.fits')
assert.equal(
  createHash('sha256').update(bytes).digest('hex'),
  '4231fcbd83b9f0b1c5d3aeac21e778f87fabb943ffdd650fe6254e5de1c767e1',
)
const maxSourcePixels = process.argv[2] === 'small' ? 256 : 262144
const method = process.argv[3] === 'area' ? 'area' : 'bilinear'
const runs = []
let hash: string | undefined
for (let run = 0; run < 6; run++) {
  let reads = 0
  const doc = await openFits({
    size: bytes.length,
    async read(offset, length) {
      reads++
      return bytes.subarray(offset, offset + length)
    },
  })
  const image = await doc.openImage(0)
  const source = astroPlane(image, { fixedIndices: [{ axisId: 'z', index: 1 }] })
  const wcs = createCelestialWcs(image.hdu)
  const center = wcs.pixelToSky(310, 250)
  const target = {
    width: 96,
    height: 96,
    wcs: createCelestialWcs({
      cards: Object.entries({
        CTYPE1: 'RA---TAN',
        CTYPE2: 'DEC--TAN',
        CRPIX1: 48.5,
        CRPIX2: 48.5,
        CRVAL1: center.lon,
        CRVAL2: center.lat,
        CD1_1: -0.00021,
        CD1_2: 0.00007,
        CD2_1: 0.00007,
        CD2_2: 0.00021,
      }).map(([keyword, value]) => ({ keyword, value })),
    }),
  }
  reads = 0
  const before = doc.sourceBytesRead
  const start = performance.now()
  const result = await reprojectSky({ source, wcs }, target, {
    method,
    limits: { maxSourcePixels },
  })
  const elapsedMs = performance.now() - start
  assert(result.mask.every((v) => v === 1))
  assert(result.data.every((v) => Number.isFinite(v)))
  assert(result.footprint.every((v) => Math.abs(1 - v) < 1e-9))
  const digest = createHash('sha256')
    .update(result.data)
    .update(result.mask)
    .update(result.footprint)
    .digest('hex')
  hash ??= digest
  assert.equal(digest, hash)
  runs.push({
    elapsedMs,
    reads,
    sourceBytes: doc.sourceBytesRead - before,
    peakRssKiB: process.resourceUsage().maxRSS,
  })
}
console.log(
  JSON.stringify({
    node: process.version,
    cpu: cpus()[0]?.model,
    maxSourcePixels,
    method,
    hash,
    runs,
  }),
)
