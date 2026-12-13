// Pass the SHA-256-pinned L1448 cube and a Python executable with spectral-cube installed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  extractSpectrum,
  fitsSpectralCube,
  spectralMoments,
} from '../../src/scientific/astronomy/cube.ts'
import { openFits } from '../../src/scientific/formats/fits.ts'

const path = process.argv[2]
assert(path, 'Provide l1448_13co.fits')
const bytes = readFileSync(path)
const hash = createHash('sha256').update(bytes).digest('hex')
assert.equal(hash, 'de4d44cd2841d34cfe98915ab322f83e302f13b9599ef8629079249e53ad6d49')
// Use the same Float64 input in both paths. C-order rows for each map.
const data = execFileSync(process.argv[3] ?? 'python3', [
  '-c',
  `
from spectral_cube import SpectralCube
import numpy as np,sys
from astropy.io import fits
h=fits.open(sys.argv[1])[0]
h.data=h.data.astype('float64')
c=SpectralCube.read(h)
for m in (c.moment0(),c.moment1(),c.moment2(),c.mean(axis=0),c[:,52,52],c.spectral_axis):
    sys.stdout.buffer.write(np.array(m.value,dtype='<f8').tobytes())
`,
  path,
])
const start = performance.now()
const doc = await openFits(bytes)
const cube = fitsSpectralCube(await doc.openImage(0))
const spectrum = await extractSpectrum(cube, { x: 52, y: 52 })
const first = performance.now()
const spectrumBytes = doc.sourceBytesRead
const maps = await spectralMoments(cube)
const end = performance.now()
let offset = 0
const results = []
for (const [name, values] of [
  ['moment0', maps.moment0.data],
  ['moment1', maps.moment1.data],
  ['moment2', maps.moment2.data],
  ['mean', maps.mean.data],
  ['spectrum', spectrum.values],
  ['velocity', spectrum.coordinates],
] as const) {
  let maxAbs = 0,
    maxScaled = 0
  for (const value of values) {
    const reference = data.readDoubleLE(offset)
    offset += 8
    if (Number.isNaN(reference)) {
      assert(Number.isNaN(value))
      continue
    }
    maxAbs = Math.max(maxAbs, Math.abs(reference - value))
    maxScaled = Math.max(maxScaled, Math.abs(reference - value) / Math.max(1, Math.abs(reference)))
  }
  results.push({ name, count: values.length, maxAbs, maxScaled })
}
assert.equal(offset, data.length)
console.log(
  JSON.stringify(
    {
      hash,
      node: process.version,
      spectrumBytes,
      totalBytes: doc.sourceBytesRead,
      spectrumMs: first - start,
      mapsMs: end - first,
      peakRssKiB: process.resourceUsage().maxRSS,
      results,
    },
    null,
    2,
  ),
)
for (const result of results) assert(result.maxScaled < 1e-8, result.name)
