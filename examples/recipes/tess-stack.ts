// Node.js 24. Run from a source build with a new output directory.
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  astroPlane,
  autoAlignExposure,
  celestialFitsHeader,
  createCelestialWcs,
  detectStars,
  stackFrames,
} from 'purejsimage/scientific/astronomy'
import { openFits } from 'purejsimage/scientific/readers/fits'
import {
  encodeFits,
  encodeFitsCutout,
  verifyFitsChecksums,
} from 'purejsimage/scientific/writers/fits'
import { HttpRangeSource } from 'purejsimage/sources/http-range'

import { tessCutouts, tessName } from './tess-cutouts.ts'

const directory = process.argv[2]
if (!directory || directory.startsWith('--'))
  throw new Error('Choose a new output directory, e.g. node examples/recipes/tess-stack.ts tess')
await mkdir(directory)
const root = 'https://stpubdata.s3.amazonaws.com/tess/public/ffi/s0001/2018/206/1-1/'
const dimensions = [256, 256]
const exposures = []
const history = ['TESS sector 1 camera 1 CCD 1. HDU 1, zero-based cutouts.']
let transferred = 0
for (const [i, [time, sha]] of tessCutouts.entries()) {
  const name = tessName(time)
  // Choose different crop origins to make the alignment visible.
  const x = 920 + 3 * i,
    y = 880 - 2 * i
  let bytes: Uint8Array
  if (process.argv.includes('--offline')) {
    bytes = await readFile(join('docs-astro/public/fixtures/tess', name))
  } else {
    const remote = await HttpRangeSource.open(root + name, { blockBytes: 524288 })
    bytes = await encodeFitsCutout(remote, {
      hdu: 1,
      x,
      y,
      width: 256,
      height: 256,
      checksum: true,
    })
    transferred += remote.stats.bytesFetched
  }
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha)
  await writeFile(join(directory, name), bytes)
  const image = await (await openFits(bytes)).openImage(0)
  const source = await astroPlane(image).read({ x: 0, y: 0, width: 256, height: 256 })
  assert.equal(image.channels[0]?.unit, 'electrons/s')
  const stars = detectStars(source, { maxStars: 128 }).stars.filter(
    (star) => !star.touchesEdge && star.fwhm >= 1 && star.fwhm < 20,
  )
  exposures.push({ source, stars, wcs: createCelestialWcs(image.hdu), header: image.hdu })
  history.push(`${name} x=${x} y=${y}`)
}
console.log('Archive bytes read', transferred)
const reference = exposures[0]
assert.ok(reference)
const aligned = exposures.slice(1).map((exposure, i) => {
  const fit = autoAlignExposure(exposure, reference)
  console.log(
    'Frame',
    i + 2,
    fit.method,
    fit.matches,
    'of',
    fit.checked,
    'RMS',
    fit.rms.toFixed(4),
    'px',
  )
  assert.equal(fit.method, 'wcs')
  assert.ok(fit.matches >= 100 && fit.rms < 0.1)
  return fit.source
})
const stack = await stackFrames([reference.source, ...aligned], {
  method: 'sigma-clipped',
  sigma: 2.3,
})
const grid = celestialFitsHeader(reference.header)
const output = await encodeFits({
  dimensions,
  values: stack.data,
  checksum: true,
  header: { ...grid, BUNIT: 'electrons/s', NCOMBINE: exposures.length },
  history: [...history, 'Bilinear WCS to frame 1. Mean with 2.3 sigma clipping.'],
  extensions: [
    { dimensions, values: stack.coverage, header: { ...grid, EXTNAME: 'COVERAGE' } },
    { dimensions, values: stack.rejected, header: { ...grid, EXTNAME: 'REJECTED' } },
    { dimensions, values: stack.invalid, header: { ...grid, EXTNAME: 'INVALID' } },
  ],
})
const path = join(directory, 'stack.fits')
await writeFile(path, output)
const saved = await readFile(path)
const checks = await verifyFitsChecksums(saved)
assert.equal(checks.length, 4)
assert.ok(checks.every((hdu) => hdu.checksum === 'valid' && hdu.datasum === 'valid'))
const file = await openFits(saved)
for (const hdu of file.hdus) {
  assert.deepEqual(createCelestialWcs(hdu).pixelToSky(128, 128), reference.wcs.pixelToSky(128, 128))
}
const plane = await astroPlane(await file.openImage(0)).read({
  x: 0,
  y: 0,
  width: 256,
  height: 256,
})
assert.deepEqual(plane.data, stack.data)
for (const [i, n] of stack.coverage.entries())
  assert.equal(n + (stack.invalid[i] ?? 0) + (stack.rejected[i] ?? 0), exposures.length)
console.log(
  'Samples rejected',
  stack.rejected.reduce((sum, n) => sum + n, 0),
)
console.log('Verified', path)
