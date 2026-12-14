// Run after npm run build with Astropy, NumPy and asdf on the Python path.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { extractSpectrum, fitsSpectralCube } from 'purejsimage/scientific/astronomy'
import { openFits } from 'purejsimage/scientific/readers/fits'
import { encodeAsdf } from 'purejsimage/scientific/writers/asdf'
import {
  encodeFits,
  encodeFitsCompressed,
  encodeFitsCutout,
} from 'purejsimage/scientific/writers/fits'

// Check the whole path, including the case where the stored and physical types coincide.
const cubes = []
for (const Type of [Int16Array, Float32Array, Float64Array]) {
  const source = {
    dimensions: [2, 1, 2],
    values: new Type([1, 2, 3, 4]),
    bscale: 2,
    bzero: 10,
    header: { CTYPE3: 'FREQ', CUNIT3: 'Hz', CRVAL3: 4, CRPIX3: 1, CDELT3: 2, BUNIT: 'Jy' },
  }
  for (const compression of ['raw', 'GZIP_1', 'GZIP_2'] as const) {
    const bytes =
      compression === 'raw'
        ? await encodeFits(source)
        : await encodeFitsCompressed({ ...source, compression })
    const hdu = compression === 'raw' ? 0 : 1
    const image = await (await openFits(bytes)).openImage(hdu)
    const spectrum = await extractSpectrum(fitsSpectralCube(image), { x: 0, y: 0 })
    assert.deepEqual([...spectrum.values], [12, 16])
    const cut = await encodeFitsCutout(bytes, {
      hdu,
      x: 0,
      y: 0,
      width: 2,
      height: 1,
      higherAxisIndices: [1],
      checksum: true,
    })
    cubes.push({
      source: Buffer.from(bytes).toString('base64'),
      cutout: Buffer.from(cut).toString('base64'),
    })
  }
}

const values = {
  int8: Int8Array.of(-128, 127),
  uint8: Uint8Array.of(0, 255),
  int16: Int16Array.of(-32768, 32767),
  uint16: Uint16Array.of(0, 65535),
  int32: Int32Array.of(-(2 ** 31), 2 ** 31 - 1),
  uint32: Uint32Array.of(0, 2 ** 32 - 1),
  int64: BigInt64Array.of(-(2n ** 63n), 2n ** 63n - 1n),
  uint64: BigUint64Array.of(0n, 2n ** 64n - 1n),
  float32: Float32Array.of(-1.25, 0.5),
  float64: Float64Array.of(-1.25, 0.5 + 2 ** -40),
}
const arrays = Object.entries(values).map(([name, values]) => ({ name, values, shape: [1, 2] }))
const files = []
for (const compression of ['raw', 'zlib'] as const)
  files.push(Buffer.from(await encodeAsdf({ compression, arrays })).toString('base64'))

const oracle = `
import io, json, sys, asdf, numpy as np
from base64 import b64decode
from astropy.io import fits
cases = json.load(sys.stdin)
for item in cases['cubes']:
    source = fits.getdata(io.BytesIO(b64decode(item['source'])))
    np.testing.assert_array_equal(source, [[[12, 14]], [[16, 18]]])
    with fits.open(io.BytesIO(b64decode(item['cutout']))) as out:
        hdu = out[0]
        assert hdu.verify_checksum() == hdu.verify_datasum() == 1
        assert hdu.header['BUNIT'] == 'Jy'
        np.testing.assert_array_equal(hdu.data, source[1:2])
for item in cases['files']:
    with asdf.open(io.BytesIO(b64decode(item)), validate_checksums=True) as doc:
        for key in cases['types']:
            data = doc[key][:]
            assert data.dtype.name == key
            if key.startswith('float'):
                expected = [-1.25, 0.5 + (2**-40 if key == 'float64' else 0)]
            else:
                limits = np.iinfo(key)
                expected = [limits.min, limits.max]
            np.testing.assert_array_equal(data, np.array([expected], dtype=key))
`
execFileSync('python3', ['-c', oracle], {
  input: JSON.stringify({ cubes, files, types: Object.keys(values) }),
})
console.log(
  `Verified ${cubes.length} scaled FITS cubes and cutouts, ${files.length * arrays.length} ASDF arrays`,
)
