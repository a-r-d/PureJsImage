# Reproject and combine sky images

## Quick Answer

Use `reprojectSky` to read a scalar plane on a different celestial grid.
Use `mosaicSky` to average measurements of the same surface brightness.
Specify `quantity: 'integrated-flux'` and `method: 'area'` to redistribute
flux between undistorted TAN images.

Run this Node.js 24 example after building this branch. It extracts two
areas of the same exposure to demonstrate overlapping inputs. In a browser,
replace `readFile` with `fetch` and pass the response bytes to `openFits`.

```ts
import { readFile } from 'node:fs/promises'
import { openFits } from 'purejsimage/scientific/readers/fits'
import { astroPlane, createCelestialWcs, mosaicSky } from 'purejsimage/scientific/astronomy'

const file = await openFits(await readFile('docs-astro/public/fixtures/astronomy/galaxy.fits'))
const image = await file.openImage(0)
const plane = astroPlane(image, { fixedIndices: [{ axisId: 'z', index: 1 }] })
const wcs = createCelestialWcs(image.hdu)
const left = await plane.read({ x: 0, y: 0, width: 400, height: 472 })
const result = await mosaicSky(
  [{ source: left, wcs, weight: 1 }, { source: plane, wcs, weight: 2 }],
  { width: 696, height: 472, wcs },
  { region: { x: 399, y: 250, width: 2, height: 1 } },
)
console.log(result.weights) // Float64Array [3, 2]
```

For separate observations, supply each plane with its own
[celestial WCS](astronomy-wcs.md). Choose the output WCS and dimensions
independently. A nonzero crop origin requires subtracting the crop origin
from CRPIX1 and CRPIX2. The optional output `region` is in absolute,
zero-based target coordinates. A fixed index selects one cube channel.
Channels must already match in physical meaning. There is no spectral
resampling, beam matching, photometric calibration or background matching.

## Samples and masks

The default quantity is `surface-brightness`. Reprojection returns a packed
Float64 plane, a byte validity mask and a Float64 footprint. Nonfinite or
masked source samples never contribute. A missing output sample has mask 0,
footprint 0 and data NaN. A valid sample has mask 1. Projection-domain gaps
are missing data. Inverse distortion convergence errors propagate to the caller.

| Method | Measurement and footprint |
| --- | --- |
| `nearest` | Closest center. Footprint 1 when valid. Ties go to the higher index. |
| `bilinear` (default) | Linear in both axes. Divide by the sum of the valid weights and report that sum as the footprint. |
| `bicubic` | Catmull-Rom cubic convolution on a 4 × 4 neighborhood. All nonzero taps must be valid. Footprint 1 when valid. Negative lobes can overshoot. |
| `area` | Intersect input and output pixels. Report the solid angle covered by valid samples divided by the output solid angle. |

Point methods sample at pixel centers and clamp taps at image edges.
They can alias when downsampling. The sky must project inside the image
from −0.5 inclusive to size − 0.5 exclusive on each axis.
For mosaics the footprint is the **sum** of all individual footprints.
Each positive scalar weight is multiplied by that exposure's footprint.
`weights` reports the total applied to the weighted mean. Choose weights
such as inverse variances only after matching units and calibration.

## Area and flux

For overlap solid angle Ω, input solid angle A and input value v, area
resampling returns Σ(v Ω) / ΣΩ for surface brightness. For integrated
flux it returns Σ(v Ω / A) and keeps a partial edge pixel partial.
The latter conserves the sum over valid input pixels when the target
covers the whole source. Both assume constant brightness within each
input pixel. An interpolating kernel or a weighted mosaic cannot request
integrated flux. Distorted and non-TAN grids cannot use area mode.

[Jacob et al., Montage, sections 3.1 and 3.2](https://arxiv.org/abs/1005.4454)
describe spherical pixel intersections and the tangent-plane simplification.
Here TAN lines map exactly to great-circle arcs. We map each output corner
into the source tangent plane and use
[Sutherland and Hodgman clipping](https://doi.org/10.1145/360767.360802)
against input pixel boundaries. We triangulate each convex intersection
and apply the [van Oosterom and Strackee solid angle](https://doi.org/10.1109/TBME.1983.325207)
to rays (u,v,1), with tangent coordinates in radians. Factoring out the
linear matrix determinant lets us difference nearby vertices in pixel
units before evaluating the numerator. Grids with the same TAN reference
direction, pole and frame use a direct affine map between pixel planes.
This avoids tiny interpolation weights at masked pixel boundaries when
separate input files have identical grids. The target must stay on one side
of the source tangent horizon. Very small angular scales and nearly
singular WCS matrices can amplify floating-point coordinate errors.

### Independent checks

[Tests](../tests/astronomy-reproject.test.ts) compare a rotated, skewed pair
of TAN grids across RA 0° with Astropy 8.0.3 and reproject 0.21.0.
Absolute tolerances are 1e−10 for bilinear samples, 1e−9 for area footprints
and 1e−8 for area brightness and integrated flux. Signed totals also agree
within 1e−10 on fully covering, rotated grids at 1.8 and 0.00001 degrees per pixel.
The reference uses Astropy separations and L’Huilier’s formula for independent
pixel areas. Regenerate the four reference arrays with this Python snippet.

```python
import numpy as np
from astropy.wcs import WCS
from reproject import reproject_exact, reproject_interp

def grid(crpix, crval, cd):
    w = WCS(naxis=2)
    w.wcs.ctype = ['RA---TAN', 'DEC--TAN']
    w.wcs.crpix, w.wcs.crval, w.wcs.cd = crpix, crval, cd
    return w

def omega(grid, shape):
    y, x = np.mgrid[:shape[0]+1, :shape[1]+1]
    p = grid.pixel_to_world(x-.5, y-.5)
    def tri(i,j,k):
        a,b,c = [u.separation(v).rad for u,v in ((i,j),(j,k),(k,i))]
        s = (a+b+c)/2
        return 4*np.arctan(np.sqrt(np.prod([np.tan(t/2) for t in [s,s-a,s-b,s-c]], axis=0)))
    a,b,c,d = p[:-1,:-1],p[:-1,1:],p[1:,1:],p[1:,:-1]
    return tri(a,b,c)+tri(a,c,d)

src = grid([2.25, 1.9], [359.4, 80.5], [[-1.1, .12], [.04, .92]])
dst = grid([2.1, 2.3], [0.5, 80.1], [[-.97, -.41], [-.35, 1.22]])
a = np.array([[1., 2., 4., 8.], [3., -5., 7., 9.], [5., 11., -13., 17.]])
shape = (4, 4)
b,p = reproject_interp((a,src), dst, shape_out=shape)
c,f = reproject_exact((a,src), dst, shape_out=shape)
g,q = reproject_exact((a/omega(src,a.shape),src), dst, shape_out=shape)
for v in (b,c,f,g*q*omega(dst,shape)):
    print(v.ravel().tolist())
```

### Working memory and measurements

The geometric mapping processes 64 × 64 output blocks. It caches at most
65 × 65 mapped vertices, then reads a bounding source window. Oversize
windows cause recursive subdivision. A single output pixel that needs a
larger window than allowed raises `LIMIT_EXCEEDED`. Limits default to
262,144 source pixels per read, 64 inputs, 16,777,216 output pixels,
64 MiB output and 128 MiB working storage. Budget 17 bytes per output
pixel or 25 for a mosaic, plus 9 bytes per source pixel and at most
68,624 bytes for geometry. Reader buffers, the original input, the JS
runtime and caller-held results are separate. Use `region` to process
larger targets incrementally and pass `signal` to cancel between reads.

Main had no equivalent operation. [These measurements](../benchmark/astronomy/reproject.json)
compare two source budgets for the same 96 × 96 Hubble F555W reprojection.
Each row ran in a separate Node 24.22.3 process, with an in-memory FITS
file on a shared Xeon Platinum 8573C. Times exclude header parsing and
disk I/O. The five calls after the first were noisy. Hashes of samples,
masks and footprints matched between budgets for each method.

| Method | Source pixel budget | First ms | Warm median ms | Source reads | Source bytes | Peak RSS KiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Bilinear | 256 | 186.2 | 67.7 | 1042 | 34952 | 94920 |
| Bilinear | 262144 | 120.9 | 28.6 | 244 | 30968 | 96532 |
| Area | 256 | 348.0 | 120.1 | 1154 | 35320 | 95184 |
| Area | 262144 | 185.2 | 111.8 | 244 | 30968 | 95648 |

```sh
node benchmark/astronomy/reproject.ts small bilinear
node benchmark/astronomy/reproject.ts default bilinear
node benchmark/astronomy/reproject.ts small area
node benchmark/astronomy/reproject.ts default area
```
