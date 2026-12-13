// Optional independent checks. See docs/astronomy-healpix.md for pinned data and setup.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { jpegCodec } from '../../src/codec-entries/jpeg.ts'
import { createImageLibrary } from '../../src/image.ts'
import {
  convertHealpix,
  healpixCenter,
  healpixIndex,
  openHealpixMap,
  openHips,
  projectHips,
} from '../../src/scientific/astronomy/healpix.ts'
import { createCelestialWcs } from '../../src/scientific/astronomy/wcs.ts'
import { openFits } from '../../src/scientific/formats/fits.ts'

const folder = process.argv[2]
assert(folder, 'Provide a directory containing the pinned fixtures')
function pinned(name: string, expected: string) {
  const data = readFileSync(join(folder ?? '', name))
  assert.equal(createHash('sha256').update(data).digest('hex'), expected, name)
  return data
}
const oracle = execFileSync(
  process.argv[3] ?? 'python3',
  [
    '-c',
    `
import sys, numpy as np, astropy.units as u
from astropy_healpix import HEALPix
rng=np.random.default_rng(415151)
def send(nside,kind,lon,lat,pix,ring):
    out=np.empty((len(lon),6),dtype='<f8')
    out[:]=np.stack([np.full(len(lon),nside),np.full(len(lon),kind),lon,lat,pix,ring],axis=1)
    sys.stdout.buffer.write(out.tobytes())
for n in [1,2,4,8,16,32,64,256,1024,1<<15,1<<20,1<<24]:
    h=HEALPix(nside=n,order='nested')
    p=np.unique(np.concatenate([rng.integers(12*n**2,size=1000), [0,n*n-1,12*n*n-1,8*n*n-1], np.arange(12*n*n if n<=16 else 0)]))
    l,b=h.healpix_to_lonlat(p)
    send(n,0,l.deg,b.deg,p,h.nested_to_ring(p))
    l=rng.uniform(0,360,size=1000)
    b=rng.uniform(-90,90,size=1000)
    p=h.lonlat_to_healpix(l*u.deg,b*u.deg)
    send(n,1,l,b,p,h.nested_to_ring(p))
`,
  ],
  { maxBuffer: 2 * 1024 * 1024 },
)
let centers = 0
let directions = 0
let maxErrorDegrees = 0
for (let i = 0; i < oracle.length; i += 48) {
  const n = oracle.readDoubleLE(i)
  const kind = oracle.readDoubleLE(i + 8)
  const lon = oracle.readDoubleLE(i + 16)
  const lat = oracle.readDoubleLE(i + 24)
  const pixel = oracle.readDoubleLE(i + 32)
  const ring = oracle.readDoubleLE(i + 40)
  assert.equal(healpixIndex(n, lon, lat), pixel)
  assert.equal(healpixIndex(n, lon, lat, 'RING'), ring)
  assert.equal(convertHealpix(n, pixel, 'NESTED'), ring)
  assert.equal(convertHealpix(n, ring, 'RING'), pixel)
  if (kind === 0) {
    const p = healpixCenter(n, pixel)
    maxErrorDegrees = Math.max(maxErrorDegrees, Math.abs(p.lon - lon), Math.abs(p.lat - lat))
    centers++
  } else directions++
}
assert.equal(centers, 11059)
assert.equal(directions, 12000)
assert(maxErrorDegrees < 1e-10)

const file = await openFits(
  pinned('bayestar.fits.gz', '18823330e933185c7bb8df402d1abbf20da7dffe34b2a7b94d171a961d224515'),
)
const map = await openHealpixMap(await file.openTable(1), { column: 'PROB' })
assert.equal(map.nside, 512)
const probabilities = await map.read([0, 1842422])
assert.deepEqual([...probabilities.data], [Math.fround(1.9026538e-30), Math.fround(0.00013523643)])

const base = 'https://alasky.cds.unistra.fr/DSS/DSSColor/'
const properties = pinned(
  'properties',
  '464c6de690685769187e1e99d87c425b6d4a0273096436c4e53e3e5b1071ccd8',
)
const m51 = pinned(
  'Npix2756.jpg',
  '8c3fd626df9e4e4290217beb8609f7d1072e656d2c61125db6d7b2ef286d0073',
)
const survey = await openHips(base, {
  fetch: async (url) => {
    if (url === `${base}properties`) return new Response(properties)
    assert.equal(url, `${base}Norder5/Dir0/Npix2756.jpg`)
    return new Response(m51)
  },
})
const cards = Object.entries({
  CTYPE1: 'RA---TAN',
  CTYPE2: 'DEC--TAN',
  CRPIX1: 1,
  CRPIX2: 1,
  CRVAL1: 202.469575,
  CRVAL2: 47.195258,
}).map(([keyword, value]) => ({ keyword, value }))
const grid = { width: 1, height: 1, wcs: createCelestialWcs({ cards }) }
const images = createImageLibrary([jpegCodec])
const decode = async (bytes: Uint8Array) => {
  const raw = await (await images.open(bytes)).toRaw({ format: 'rgba8' })
  assert(raw.format === 'rgba8')
  return raw
}
const pixels = []
for await (const view of projectHips(survey, grid, { format: 'jpeg', order: 5, decode })) {
  pixels.push(...view.data)
}
assert.equal(pixels.length, 4)
// astropy-healpix index 722701103 and Pillow RGB from JPEG row 275, column 439.
assert.equal(healpixIndex(512 * 32, 202.469575, 47.195258), 722701103)
for (const [i, expected] of [251, 250, 248, 255].entries())
  assert(Math.abs((pixels[i] ?? NaN) - expected) <= 3)
console.log(
  JSON.stringify(
    {
      centers,
      directions,
      maxErrorDegrees,
      probabilities: [...probabilities.data],
      m51Rgba: pixels,
    },
    null,
    2,
  ),
)
