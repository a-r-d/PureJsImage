# Pixel, sky and spectral coordinates

## Quick Answer

Use `createCelestialWcs(hdu)` for a primary FITS celestial solution on the
first two axes of an image or cube. It returns angles in degrees in the
header's reference frame. The first pixel center is (0, 0). The sign of
each axis comes from the WCS. Do not flip rows for display before computing
coordinates.

Run this with Node.js 24 after building this branch. In a browser pass a
fetched Uint8Array to `openFits`. The M51 demo file has an approximate
WCS for display.

```ts
import { readFile } from 'node:fs/promises'
import { openFits } from 'purejsimage/scientific/readers/fits'
import { createCelestialWcs, convertCelestial } from 'purejsimage/scientific/astronomy'

const file = await openFits(await readFile('docs-astro/public/fixtures/astronomy/galaxy.fits'))
const image = await file.openImage(0)
const wcs = createCelestialWcs(image.hdu)
const { lon, lat } = wcs.pixelToSky(347.5, 235.5)
console.log(wcs.frame, lon, lat) // ICRS, about 202.4682364 and 47.2118471
console.log(wcs.skyToPixel(lon, lat)) // about (347.5, 235.5)
console.log(convertCelestial(lon, lat, wcs.frame, 'Galactic'))
```

## Projection boundaries

- TAN, orthographic and slant SIN, ZEA, CAR, SFL, AIT and MOL follow
  [FITS WCS II](https://www.atnf.csiro.au/people/mcalabre/WCS/ccs.pdf),
  sections 2 and 5. The code rotates Cartesian directions. This avoids
  resolving the native longitude at a tangent point. MOL solves its
  implicit latitude relation by Newton iteration in the angular distance
  from the pole. The legacy `createFitsTanProjection` API remains available.
- Specify both CTYPE, CRVAL and CRPIX pairs. Equatorial RA/DEC and
  Galactic GLON/GLAT may appear in either order. Output always gives
  longitude first, wrapped to [0, 360). Latitude ranges from −90 to 90.
  Pixel coordinates may lie outside the image.
- CD or PC with row scaling by CDELT follows
  [FITS WCS I](https://www.atnf.csiro.au/people/mcalabre/WCS/wcs.pdf),
  section 2.1. CD takes precedence over CDELT. Missing CD elements default
  to zero, PC to identity and CDELT to one. Mixed CD and PC are rejected.
  Use deg, rad, arcmin, arcsec or mas. The default is deg. LONPOLE and
  LATPOLE are degrees. For a cylindrical or all-sky reference at zero
  latitude with LONPOLE ±90, only polar LATPOLE is supported. WCSLIB 8.6
  and the special case in WCS II section 2.4 differ for other values.
- Independent higher axes are allowed. Alternate WCS versions, coupled
  axes, CROTA-only rotations, lookup-table distortions and nonstandard
  projection parameters are unsupported. SIN accepts the two slant
  parameters on the latitude axis. Aitoff, Mollweide, sinusoidal and
  cylindrical grids use one principal longitude interval. At seams,
  poles and the ZEA antipode the inverse can be ambiguous. Compare
  directions, not longitude alone, at a pole. `WcsDomainError` identifies
  points outside the projection or its single-valued inverse.
- ICRS, Galactic and FK5 J2000 direction conversion uses orthogonal
  matrices measured by transforming the Cartesian unit basis in
  [Astropy Coordinates](https://docs.astropy.org/en/stable/coordinates/)
  8.0.3. Equatorial headers lacking RADESYS and EQUINOX default to ICRS.
  EQUINOX alone implies FK5 for J2000 and FK4 for B1950. FK4 B1950
  coordinates stay in their original frame. There is no precession,
  motion, aberration or observation-time correction.

## Distortion

[TAN-SIP](https://fits.gsfc.nasa.gov/registry/sip/SIP_distortion_v1_0.pdf)
applies the A/B polynomials of orders 2 through 9 in pixel offsets before
the linear transformation. AP/BP are optional starting estimates.
[TPV](https://fits.gsfc.nasa.gov/registry/tpvwcs/tpv.html) applies terms
0 through 39 including odd radial powers after a CD matrix in degrees,
longitude first. Supply both PV1_1 and PV2_1 explicitly for agreement
with WCSLIB. Missing linear terms default to one per the registered TPV
convention. PC with CDELT can cause other software to apply TPV before
scaling and is unsupported.

Both inverses use a damped Newton method with analytic derivatives.
The residual and update must be within 1e-8 pixels for SIP. TPV uses
the corresponding degree tolerance divided by the maximum absolute row
sum of the inverse CD matrix. A singular Jacobian or failure within 30
iterations raises `WcsConvergenceError`. Distortion polynomials can fold.
An inverse is local and does not establish a unique solution outside the
calibration field.

TAN plus SIP coefficients without the `-SIP` suffix is ambiguous. The
default rejects it. Check instrument documentation and preprocessing.
Pass `{ unmarkedSip: 'ignore' }` for an already distortion-corrected
mosaic such as the M51 drizzled images. Pass `{ unmarkedSip: 'apply' }`
only when the coefficients still describe the pixels. See the
[Astropy warning about drizzled files](https://docs.astropy.org/en/stable/wcs/note_sip.html).

## Spectral axes

`createSpectralAxis(hdu, 3)` selects FITS axis 3 by default.
`pixelToWorld(channel)` and `worldToPixel(value)` use zero-based channels
and the original CUNIT. The signed `step` includes the diagonal matrix
element. Use absolute channel widths for a positive integration interval.
The implementation supports independent linear FREQ (Hz through THz),
WAVE (m, cm, mm, um, nm or Angstrom), VRAD, VOPT and VELO (m/s, km/s,
m s-1 or km s-1). Nonlinear axes and air wavelengths are unsupported.

```ts
import { convertSpectral } from 'purejsimage/scientific/astronomy'

const speed = convertSpectral(1.420e9, 'FREQ', 'VRAD', 1420405751)
console.log(speed) // about 85638.27 m/s
```

`convertSpectral` uses SI units. Multiply native values by `axis.siScale`
first. The conversion follows [FITS WCS III](https://www.atnf.csiro.au/people/mcalabre/WCS/scs.pdf),
tables 3 and 4. It distinguishes radio, optical and relativistic
velocity. Converting between velocity and frequency or vacuum wavelength
requires a rest frequency in Hz. `axis.restFrequencyHz` reads RESTFRQ,
RESTFREQ or RESTWAV when supplied. No line identification is inferred.
`referenceFrame` records SPECSYS. There is no barycentric correction or
spectral reference frame conversion.

## Verify the results

Run `npx vitest run tests/astronomy-wcs.test.ts tests/fits-tan.test.ts`.
The [golden coordinates](../tests/astronomy-wcs-oracles.json) were computed
with Astropy 8.0.3 and WCSLIB 8.6. They include spatial headers from the
[L1448 carbon monoxide cube](../benchmark/astronomy/measurements.ts)
and synthetic rotated, polar, swapped and distorted grids.
The 54 reference positions exercise both directions. Tolerances are
1e-9 degrees and 1e-7 pixels on these samples. They are numerical checks
of the model, independent of the positional accuracy of the observations.

The following optional cross-check uses Python only as an external oracle
from the repository root.

```py
import json
import numpy as np
from astropy.wcs import WCS

for case in json.load(open("tests/astronomy-wcs-oracles.json")):
    w = WCS(case["header"])
    data = np.array(case["expected"])
    points = np.zeros((len(data), w.pixel_n_dim))
    points[:, :2] = data[:, :2]
    angles = w.all_pix2world(points, 0)[:, [w.wcs.lng, w.wcs.lat]]
    np.testing.assert_allclose(angles, data[:, 2:], rtol=0, atol=1e-9)
```
