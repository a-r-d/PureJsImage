// Optional development oracle. Run with Node 24 and the Python environment in docs/astronomy-fits.md.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import {
  encodeFits,
  encodeFitsCutout,
  verifyFitsChecksums,
} from '../../src/scientific/writers/fits.ts'
import { HttpRangeSource } from '../../src/sources/http-range.ts'

const directory = '.tmp/astronomy-writing'
await mkdir(directory, { recursive: true })
const sample = 'docs-astro/public/fixtures/astronomy/galaxy.fits'
const data = await readFile(sample)
assert.equal(
  createHash('sha256').update(data).digest('hex'),
  '4231fcbd83b9f0b1c5d3aeac21e778f87fabb943ffdd650fe6254e5de1c767e1',
)
let requests = 0
let bytes = 0
const source = {
  size: data.byteLength,
  async read(offset: number, length: number) {
    requests++
    bytes += length
    return data.subarray(offset, offset + length)
  },
}
const region = {
  x: 48,
  y: 57,
  width: 127,
  height: 83,
  higherAxisIndices: [1],
  checksum: true,
}
const start = performance.now()
const cutout = await encodeFitsCutout(source, region)
const elapsedMs = performance.now() - start
const remoteCheck = async () => {
  const url = 'https://purejsimage.com/fixtures/astronomy/galaxy.fits'
  const t = performance.now()
  const remote = await HttpRangeSource.open(url, {
    allowHeadSizeFallback: true,
    expectedSize: source.size,
  })
  const probeMs = performance.now() - t
  assert.equal(remote.size, source.size)
  const output = await encodeFitsCutout(remote, region)
  const totalMs = performance.now() - t
  assert.deepEqual(output, cutout)
  return { url, probeMs, totalMs, ...remote.stats, matchedBytes: output.length }
}
const remote = process.argv.includes('--remote') ? await remoteCheck() : undefined
const mixed = await encodeFits({
  values: new Uint16Array([0, 1, 2, 65535]),
  dimensions: [2, 2],
  checksum: true,
  extensions: [
    {
      kind: 'ascii',
      header: { EXTNAME: 'CATALOG' },
      columns: [
        { name: 'ID', format: 'I4' },
        { name: 'FLUX', format: 'D22.8' },
        { name: 'NOTE', format: 'A5' },
        { name: 'MARK', format: 'I4', nullValue: 'N/A' },
      ],
      rows: [
        [1, 1.5, 'star', null],
        [2, -0.1, 'sky', 3],
      ],
    },
    {
      kind: 'binary',
      header: { EXTNAME: 'SENSORS' },
      columns: [
        { name: 'ID', format: 'K' },
        { name: 'MAG', format: '3E' },
        { name: 'SAMPLES', format: '1PJ' },
        { name: 'NAME', format: '1QA' },
        { name: 'STATUS', format: 'L' },
        { name: 'FLUX', format: '1QD' },
      ],
      rows: [
        [2n ** 62n, [1, 2, 3], [0, -120], 'A', true, [3.14, 123.4]],
        [-20n, [3.5, 4, null], [], 'xy', null, []],
      ],
    },
    { dimensions: [1], values: new Float64Array([Math.PI]) },
  ],
})
await writeFile(`${directory}/cutout.fits`, cutout)
await writeFile(`${directory}/mixed.fits`, mixed)
const result = execFileSync(
  'python3',
  [
    '-c',
    `
from astropy.io import fits
from astropy.wcs import WCS
import astropy, fitsio, sys, json
import numpy as np
root, sample = sys.argv[1:]
with fits.open(sample) as src, fits.open(root+'/cutout.fits') as out:
    np.testing.assert_array_equal(out[0].data, src[0].data[1:2,57:140,48:175])
    pts = np.array([[0,0,0], [60.5,40.5,0], [126,82,0]])
    sky = WCS(src[0].header).all_pix2world(pts + [48,57,1], 0)
    actual = WCS(out[0].header).all_pix2world(pts, 0)
    error = float(np.max(np.abs(sky-actual)))
    assert error < 1e-10
for filename in ['mixed','cutout']:
    p = root+'/'+filename+'.fits'
    with fits.open(p,checksum=True) as hdus:
        for h in hdus:
            h.verify('exception')
            assert h.verify_checksum()==h.verify_datasum()==1
        if filename=='mixed':
            cat, s = hdus[1].data, hdus[2].data
            np.testing.assert_array_equal(cat['FLUX'],[1.5,-0.1])
            np.testing.assert_array_equal(s['ID'],[2**62,-20])
            assert np.isnan(s['MAG'][1,2])
            assert list(s['SAMPLES'][0]) == [0,-120] and len(s['SAMPLES'][1])==0
            np.testing.assert_array_equal(s['FLUX'][0],[3.14,123.4])
            assert hdus[3].data[0]==np.pi
    with fitsio.FITS(p) as hdus:
        for h in hdus:
            h.verify_checksum()
        if filename=='mixed':
            np.testing.assert_array_equal(hdus[0].read(),[[0,1],[2,65535]])
            np.testing.assert_array_equal(hdus[1].read()['FLUX'],[1.5,-0.1])
            s = hdus[2]
            np.testing.assert_array_equal(s.read_column('ID'),[2**62,-20])
            np.testing.assert_array_equal(s.read_column('FLUX',vstorage='object')[0],[3.14,123.4])
            np.testing.assert_array_equal(s.read_column('SAMPLES',vstorage='object')[0],[0,-120])
            assert list(s.read_column('NAME',vstorage='object')) == ['A','xy']
fits.PrimaryHDU(np.array([[1.5,np.nan],[-2.5,np.inf]])).writeto(root+'/reference.fits',checksum=True,overwrite=True)
print(json.dumps(dict(astropy=astropy.__version__, fitsio=fitsio.__version__, cfitsio=fitsio.cfitsio_version(), checkedHDUs=5, wcsMaxAbsoluteError=error)))
`,
    directory,
    sample,
  ],
  { encoding: 'utf8' },
)
assert.deepEqual(await verifyFitsChecksums(await readFile(`${directory}/reference.fits`)), [
  { hdu: 0, checksum: 'valid', datasum: 'valid' },
])
console.log(
  JSON.stringify(
    {
      node: process.version,
      sourceBytes: source.size,
      requests,
      bytes,
      elapsedMs,
      cutoutBytes: cutout.length,
      mixedBytes: mixed.length,
      oracle: JSON.parse(result),
      remote,
    },
    null,
    2,
  ),
)
