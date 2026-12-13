import { strict as assert } from 'node:assert'
import { writeFile } from 'node:fs/promises'
import { extractSpectrum, fitsSpectralCube } from 'purejsimage/scientific/astronomy'
import { openFits } from 'purejsimage/scientific/readers/fits'
import {
  encodeFits,
  encodeFitsCutout,
  verifyFitsChecksums,
} from 'purejsimage/scientific/writers/fits'

// A 2 × 2 field at three frequencies. Replace this with the bytes of your FITS cube.
const input = await encodeFits({
  dimensions: [2, 2, 3],
  values: Float32Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12),
  header: { CTYPE3: 'FREQ', CUNIT3: 'MHz', CRPIX3: 1, CRVAL3: 1420, CDELT3: 0.5, BUNIT: 'K' },
})

const image = await (await openFits(input)).openImage(0)
const point = { x: 1, y: 0 }
const spectrum = await extractSpectrum(fitsSpectralCube(image), point)
console.log(spectrum.coordinates, spectrum.unit, spectrum.values, spectrum.intensityUnit)

// Keep channel 1 (the second channel). The selected pixel becomes (0, 0).
const output = await encodeFitsCutout(input, {
  ...point,
  width: 1,
  height: 1,
  higherAxisIndices: [1],
  checksum: true,
})
const saved = await (await openFits(output)).openImage(0)
const check = await extractSpectrum(fitsSpectralCube(saved), { x: 0, y: 0 })
assert.equal(check.coordinates[0], spectrum.coordinates[1])
assert.equal(check.values[0], spectrum.values[1])
assert.equal(check.mask[0], 1)
assert.equal(check.unit, spectrum.unit)
assert.equal(check.intensityUnit, spectrum.intensityUnit)
assert.deepEqual(await verifyFitsChecksums(output), [
  { hdu: 0, checksum: 'valid', datasum: 'valid' },
])
await writeFile('channel.fits', output)
