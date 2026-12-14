# Read a HEALPix map or explore a HiPS survey

## Quick Answer

Use `openHealpixMap` for a fixed-resolution FITS sky map. Use `openHips`
for a multiresolution image survey. Both sample a rectangular view using
the [celestial WCS](astronomy-wcs.md) of your choice. These operations
take the value of the cell containing each output center. They do not
integrate flux or change units.

## View M51 from a public survey

Run this example on Node.js 24 after building this branch. In a browser
import `createImageLibrary` from `purejsimage/browser`. The [sky
example](../docs-astro/src/scripts/sky-survey.ts) also implements
cancellation, panning and a choice of fields.

```ts
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createCelestialWcs, openHips, projectHips } from 'purejsimage/scientific/astronomy'

const images = createImageLibrary([jpegCodec])
const survey = await openHips('https://alasky.cds.unistra.fr/DSS/DSSColor')
const cards = Object.entries({
  CTYPE1: 'RA---TAN', CTYPE2: 'DEC--TAN',
  CRPIX1: 32.5, CRPIX2: 32.5, CRVAL1: 202.469575, CRVAL2: 47.195258,
  CDELT1: -0.004, CDELT2: -0.004,
}).map(([keyword, value]) => ({ keyword, value }))
const target = { width: 64, height: 64, wcs: createCelestialWcs({cards}) }
const limits = { maxWidth: 512, maxHeight: 512, maxPixels: 512 * 512 }
for await (const view of projectHips(survey, target, {
  format: 'jpeg', order: 5, fromOrder: 4,
  decode: async bytes => {
    const raw = await (await images.open(bytes, { limits })).toRaw({ format: 'rgba8' })
    if (raw.format !== 'rgba8') throw new Error('Expected RGBA8')
    return raw
  },
})) {
  console.log(view.order, view.tilesRead, view.data.length) // 16384 RGBA bytes per view
}
```

The survey is the [Digitized Sky Survey, STScI/NASA, colored and mapped by CDS](https://doi.org/10.26093/cds/aladin/ht9n-7r).
See the [DSS terms](https://archive.stsci.edu/dss/copyright.html) and
[CDS properties](https://alasky.cds.unistra.fr/DSS/DSSColor/properties)
for the ODbL-1.0 survey license and original plate credits.

## HEALPix geometry and FITS tables

`healpixIndex(nside, lon, lat, ordering)` takes degrees and returns a
zero-based index. `healpixCenter(nside, index, ordering)` returns
`{ lon, lat }`. `convertHealpix(nside, index, from)` returns the other
ordering. Specify `'RING'` or `'NESTED'`. The default for indexing and
centers is NESTED. Use powers of two for NSIDE from 1 to 2^24 inclusive.
Higher resolutions can exceed JavaScript's safe integer range. On a
shared edge the selected cell can differ between implementations.

The algorithm uses [Górski et al. (2005), sections 5.1–5.3](https://arxiv.org/abs/astro-ph/0409513).
It interleaves face coordinates using numeric arithmetic beyond 32 bits,
and uses a half-angle expression for latitude near the poles.
`healpixChildren(nside, index)` and `healpixParent(nside, index)` use NESTED
IDs and return cell numbers at twice and half the input NSIDE.

`healpixCone(nside, lon, lat, radius, options)` selects centers within
the radius in degrees. Partially overlapping cells whose centers lie
outside the cap are excluded. A latitude search selects rings and the
haversine identity bounds each longitude interval. Memory scales with
the result, limited by `maxPixels` (default 1,000,000).

```ts
import { readFile } from 'node:fs/promises'
import { openFits } from 'purejsimage/scientific/readers/fits'
import { openHealpixMap, healpixCenter } from 'purejsimage/scientific/astronomy'

const file = await openFits(await readFile('.tmp/sky/bayestar.fits.gz'))
const map = await openHealpixMap(await file.openTable(1), { column: 'PROB' })
console.log(healpixCenter(map.nside, 1842422, map.ordering))
console.log(await map.read([1842422])) // about 0.00013523643 per cell
```

- Read binary tables marked PIXTYPE=HEALPIX with NSIDE and ORDERING.
  COORDSYS G denotes Galactic. For C, the reader checks RADESYS (or RADECSYS)
  and EQUINOX. It recognizes ICRS, FK4 at B1950 and FK5 at J2000. With only an
  equinox, 1950 selects FK4 and 2000 selects FK5. Without either hint, C defaults
  to ICRS. Conflicting frame names and unsupported equinoxes raise an error.
  If you know the frame independently, set `frame` to override the equatorial
  metadata or supply a missing COORDSYS. This labels the coordinates in the file
  without transforming them. For an FK4 map, use an FK4 target grid.
  [Frame conversion](astronomy-wcs.md) supports ICRS, FK5 and Galactic coordinates.
- IMPLICIT covers the full sky in contiguous fixed-length scalar or vector
  columns (up to 65,536 elements per row). It reads requested rows in
  bounded batches. Whole-file gzip first inflates the complete FITS file
  under the FITS reader limits.
- EXPLICIT uses one integer index and one scalar value per row. Opening
  builds a pixel-to-row index of up to `maxIndexRows` (default 1,000,000).
  Select the index using `indexColumn`. Duplicate IDs fail. Multi-order
  NUNIQ and variable-length columns are unsupported.
- Values are Float64. Unsafe 64-bit integers fail. Missing indices,
  nulls, nonfinite samples and BAD_DATA (default −1.6375e30) have NaN
  and mask 0. A supplied position list is used through the async read.
  `projectHealpix(map, target)` returns a masked scalar frame.

## HiPS limits

The [IVOA image HiPS recommendation](https://www.ivoa.net/documents/HiPS/20170519/REC-HiPS-1.0-20170519.pdf)
defines properties version 1.4, the Norder/Dir/Npix directory layout and
the tile orientation in figure 4. `parseHipsProperties` interprets image
survey fields for equatorial and Galactic grids. A tile edge must be a
power of two up to 2,048 pixels. The combined tile and pixel order must
be at most 24. `selectHipsOrder(properties, degreesPerPixel)` chooses
the first order with sufficient nominal resolution, clamped to the survey.

Use a trusted HTTP(S) directory URL on a server. The reader omits credentials,
rejects redirects and ignores service URLs embedded in the metadata.
Supply a custom `fetch` to apply your own access policy. The default limits
are 64 KiB for properties and 16 MiB for each response after content
decoding. `survey.tile(order, index, format, signal)` returns encoded bytes.
A 404 leaves a gap with mask 0. Other failed responses throw.

`projectHips` reads one tile at a time and yields one new view per level.
It holds output-sized cell indices, pixel lists, a byte mask and either
Float64 samples for primary two-dimensional FITS tiles or RGBA8 values
for JPEG and PNG. The caller supplies a bounded RGBA decoder for the two
color formats. Transparent pixels have mask 0. A finer view may have
different gaps from the previous level. Stop iteration or pass a signal
to cancel. The defaults for both projections are 1,048,576 output pixels
and, for HiPS, 256 total tile requests. Use `maxPixels` and `maxTiles`
to change them. No catalogue, cube, Allsky, MOC or survey generation API
is included.

## Reproduce the independent checks

From the repository root, use a development Python environment with
astropy-healpix 2.0.1 and reproject 0.21.0. No Python package is used at
runtime. The following downloads a single public JPEG and the survey
metadata. The BAYESTAR probability map comes from the reproject test
distribution under its [BSD license](https://github.com/astropy/reproject/blob/main/LICENSE).
The fixture does not identify a specific astronomical event.

```sh
mkdir -p .tmp/sky
curl -fsSL https://alasky.cds.unistra.fr/DSS/DSSColor/properties -o .tmp/sky/properties
curl -fsSL https://alasky.cds.unistra.fr/DSS/DSSColor/Norder5/Dir0/Npix2756.jpg -o .tmp/sky/Npix2756.jpg
python3 -c "import pathlib,reproject,shutil; shutil.copy(pathlib.Path(reproject.__file__).parent / 'healpix/tests/data/bayestar.fits.gz', '.tmp/sky')"
node benchmark/astronomy/healpix.ts .tmp/sky python3
```

The [verifier](../benchmark/astronomy/healpix.ts) checks all three original
SHA-256 hashes before reading the samples. It checks 11,059 centers and
12,000 random directions against astropy-healpix. All indices matched.
The largest center coordinate difference was 8.53e-14 degrees. Two
probability values matched Astropy FITS float32 samples exactly. For
M51 the public JPEG gave RGB (252, 250, 249), within one level of Pillow
at row 275 and column 439. The test allows three levels for JPEG rounding.
