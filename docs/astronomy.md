# Astronomical image processing in TypeScript

## Quick answer

Open [a Hubble image](https://purejsimage.com/astronomy/hubble/),
[stack your exposures](https://purejsimage.com/astronomy/stack/) or
[measure a spectrum](https://purejsimage.com/astronomy/cube/) in your browser.
For code, use `purejsimage/scientific/astronomy` in a source build. It works in
Node.js and browser bundlers. Measurements use the original samples. Display
functions produce a separate buffer.

## Open a Hubble image and save a preview

Use Node.js 24 in a [checkout of PureJsImage](https://github.com/a-r-d/PureJsImage).
The astronomy module requires a source build and is unavailable in npm 0.22.0.
The example includes a small
[Whirlpool Galaxy observation](../benchmark/astronomy/samples/SOURCES.md).

```sh
npm ci
npm run build
node benchmark/astronomy/example.ts
```

The [script](../benchmark/astronomy/example.ts) lists the FITS data units (HDUs).
HDU 0 holds three 696 × 472 planes. It opens the second filter with
`openImageSlice(0, [1])` and reads pixel (272, 240) with `astroPlane`.
Look for a sample of 6223 near sky coordinates (202.46971°, 47.19507°).
This fixture was binned and converted to 16 bits for display.
Use the original observation for scientific measurements.

Open `.tmp/astronomy-example/m51-f555w.png` to see the spiral arms in false
color. The matching `.fits` cutout keeps the numbers and sky grid. The script
reopens it and checks all 172,032 samples before it renders the PNG.

## Try a FITS cube

After the [source build](#open-a-hubble-image-and-save-a-preview), run
[the example](../examples/recipes/fits-channel.ts) from the same directory.
It creates a tiny cube in memory, so you need no observation files.

```sh
node examples/recipes/fits-channel.ts
```

At pixel (1, 0) you should see 2, 6 and 10 K at 1420, 1420.5 and 1421 MHz.
The script saves the middle channel as `channel.fits` in your working directory.
It reopens the cutout and checks the value, coordinate, units, mask and checksums.
To try a real cube, follow [Measure a spectrum](#measure-a-spectrum).

## Use the astronomy module in a separate project

If `purejsimage/scientific/astronomy` gives you `ERR_PACKAGE_PATH_NOT_EXPORTED`,
check your installed version with `npm ls purejsimage`. Version 0.22.0 on npm
has the FITS reader but lacks the astronomy module.
For [a PNG preview or a single pixel](https://purejsimage.com/scientific/fits/),
you can use 0.22.0 directly.

To try the new imports with Node.js 24, start in the checkout after `npm ci`.
These shell commands create a new sibling directory called `fits-demo`.
`npm pack` builds the local package and saves a tarball there.

```sh
mkdir ../fits-demo
npm pack --pack-destination ../fits-demo
cp examples/recipes/fits-channel.ts ../fits-demo/
cd ../fits-demo
npm init -y
npm pkg set type=module
npm install ./purejsimage-*.tgz
node fits-channel.ts
```

The same three measurements and a new `channel.fits` confirm the new project
is reading the package you built. For an existing project, install the tarball
by its path. Check the filename in your lockfile. The development build can
carry the same version number as the npm package.

## Choose a workflow

| Task | Runnable example | What to check |
| --- | --- | --- |
| Save part of a remote observation | [HTTP cutout](astronomy-fits.md#save-a-remote-region) | Compare the new CRPIX and verify both checksums |
| Convert pixels to sky positions | [Celestial WCS](astronomy-wcs.md) | Angles are degrees. Pixel centers start at zero |
| Combine telescope images | [Mosaics](astronomy-reprojection.md) | Match physical units, bandpass, calibration, frame and quantity |
| Calibrate, align and stack exposures | [Stack seven TESS exposures](astronomy-stack.md#stack-seven-tess-exposures) | Inspect fit residuals, coverage, rejection and invalid counts |
| Measure stellar flux | [Weighted aperture](#measure-a-star) | Check flags and valid area before using a flux |
| Extract a spectral line | [Velocity channels](#measure-a-spectrum) | Check axis type, frame, channel width and sample units |
| Convert without display quantization | [Lossless FITS](astronomy-tiles.md), [XISF](astronomy-xisf.md), [ASDF](astronomy-asdf.md) | Preserve native types, record metadata and masks separately when required |
| Explore a public sky survey | [DSS2 and HEALPix](astronomy-healpix.md) | Survey JPEGs are visual products |
| Reduce lunar video | [Astronomical SER](astronomy-ser.md) | Choose byte order and frame quality region explicitly |
| Read radio sky planes | [XRADIO](#select-a-radio-plane) | Apply flags and check beam metadata |

For lossless HCOMPRESS and PLIO mask tiles, import `fitsTileDecoders` from
`purejsimage/scientific/astronomy` and use
[`openFits(bytes, { tileDecoders: fitsTileDecoders })`](astronomy-hcompress.md).
Rice and gzip work with the default reader.

### Read a plane or a region

For the two examples below, use one of these definitions of `load`. Run Node examples
from the repository root. In the browser, serve the files on the same origin as your
application or use a server that allows CORS.

```ts
// Node.js 24
import { readFile } from 'node:fs/promises'
const load = (name: string) => readFile(name)
```

```ts
// Browser
async function load(name: string) {
  const response = await fetch(name)
  if (!response.ok) throw new Error(response.statusText)
  return new Uint8Array(await response.arrayBuffer())
}
```

`astroPlane(dataset, options)` fixes the axes once. Use `fixedIndices` for all
non-singleton axes except the two display axes. Select `component` for a color image.
A source reads an absolute rectangular region and returns local, packed rows.
A mask byte of zero means invalid. Nonfinite values are invalid even without a mask.
Pass an AbortSignal as the second argument of `read`. The default 128 MiB per-region
budget covers Float64 output and the mask. The reader may hold an additional tile,
or a full decoded block for some formats. Each read releases its source tiles.
The adapter rejects 64-bit integer images. Keep those as native numeric tiles or send
their blocks straight to a writer to avoid rounding integers through Number.

### Measure a star

This example measures a bright compact region in the M51 F555W mosaic. It can include
diffuse light or blended objects. Use a known isolated star for calibration. The
aperture uses the same coordinate system as the frame passed to it.

```ts
import { openFits } from 'purejsimage/scientific/readers/fits'
import { astroPlane, aperturePhotometry, createCelestialWcs, detectStars } from 'purejsimage/scientific/astronomy'

const root = 'docs-astro/public/fixtures/astronomy/' // browser site uses /fixtures/astronomy/
const file = await openFits(await load(root + 'm51-f555w.fits'))
const image = await file.openImage(0)
const source = astroPlane(image)
const frame = await source.read({ x: 0, y: 0, width: source.width, height: source.height })
const star = detectStars(frame).stars[0]
if (!star) throw new Error('No detections')
const result = aperturePhotometry(frame, {
  x: star.x, y: star.y, radius: 4, annulus: [7, 10], wcs: createCelestialWcs(image.hdu),
})
console.log(result.flux, result.sky, result.area, result.flags)
```

Apertures use analytic circle and square intersections in the image plane. The disk
primitive integrates the chord height with the antiderivative of √(r²−x²). Subtracting
two disks gives an annulus. The local sky is its area-weighted mean. For valid disk
weights w and annulus weights b, net flux is Σ(w − b Σw/Σb) I. No missing-area
correction, exposure normalization, background source rejection, aperture correction
or solid-angle conversion is implied. Convert brightness per solid angle to flux per
pixel first. Very large radii can lose precision at the edge through cancellation.

Supply `error` as the total per-pixel 1σ uncertainty, scalar or Float32/64 map, including
shot noise. For independent pixels, variance is Σ[(w − b Σw/Σb) σ]². The shared-pixel
term matters when two fractional areas touch the same pixel. SNR is signed flux divided
by positive uncertainty. Resampling and detector correlations require a separate
covariance model. Errors and SNR are omitted if unknown. Flags include `edge`, `masked`,
`empty`, `no-background`, `invalid-error` and `overflow`. An empty disk or requested
but unavailable sky gives NaN flux. A failed WCS transformation raises an error.

### Measure a spectrum

In the [cube viewer](https://purejsimage.com/astronomy/cube/), open a local FITS
image, choose the image HDU and spectral axis, then click a pixel or use the arrow
keys. For 4D data, choose the extra axis index as well. Use the coordinate unit
selector to rescale the chart and moments. For example, changing MHz to GHz
divides an integrated intensity by 1,000. It does not change the input samples.
Gaps in the spectrum mark missing data.

The viewer reads linear FREQ, WAVE, VRAD, VOPT and VELO axes. It caches one
selection of up to 6,291,456 samples. The saved map keeps a supported primary sky
grid on FITS axes 1 and 2. When frequencies run along rows or columns, the viewer
reorders the values and omits the sky grid. For a larger cube stored as XY planes
with channels on axis 3, extract a region in code.

Save the [L1448 sample](https://raw.githubusercontent.com/astropy/astropy-data/406636dfa28fbb3a844e9ff6440bc98692b8d6f8/l1448/l1448_13co.fits)
as `l1448_13co.fits` in your working directory, or pass its URL to the browser
loader. See the [sample checksum and reference results](../benchmark/astronomy/README.md#l1448).
The original file supplies velocity in m/s and no brightness unit.

```ts
import { openFits } from 'purejsimage/scientific/readers/fits'
import { fitsSpectralCube, extractSpectrum, spectralMoments } from 'purejsimage/scientific/astronomy'

const file = await openFits(await load('l1448_13co.fits'))
const cube = fitsSpectralCube(await file.openImage(0))
const point = await extractSpectrum(cube, { x: 52, y: 52 })
const disk = await extractSpectrum(cube, { x: 52, y: 52, radius: 3 })
const maps = await spectralMoments(cube, {
  start: 0, end: 53, region: { x: 52, y: 52, width: 1, height: 1 },
})
console.log(point.coordinates[0], disk.areas[0], maps.moment0.data[0]) // 2528.19…, 28.27…, 2330.11…
```

Use `openImage` on a three-dimensional cube with a separable linear spectral axis 3.
To keep a single channel and its coordinates, call `encodeFitsCutout` with
`higherAxisIndices: [channel]`. A 2D `openImageSlice` result loses the channel axis.
For other storage provide
a `SpectralCube` with center and positive width per channel in a common unit. Channel
ranges start at zero and exclude `end`. Aperture spectra sum valid fractional pixels
without background subtraction. Read `areas` and `mask` alongside the flux.
Moment 0 is Σ I Δv, moment 1 is Σ v I Δv divided by moment 0, and moment 2 is the
corresponding variance in squared coordinate units. Channel mean is unweighted.
Coordinates are shifted to the first selected channel to reduce cancellation. No
continuum subtraction, channel response correction or positive-signal threshold is
applied. A zero integral invalidates the higher moments. Negative weights can produce
negative variances or unstable centroids. Use the validity masks and coverage.
Storage is one input region plus 40 bytes per output pixel for four maps, masks and
coverage. Use smaller regions for large cubes. Spectra retain 33 bytes per channel.

### Select a radio plane

```ts
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { openXradioImage } from 'purejsimage/scientific/astronomy'

const context = await createScientificPathContext('tests/fixtures/astro-zarr/xradio.zarr/.zgroup')
const image = await openXradioImage(context)
try {
  const sky = await image.plane({ time: 0, frequency: 1, polarization: 1 })
  const frame = await sky.read({ x: 1, y: 1, width: 3, height: 2 })
  console.log(image.axes, image.unit, sky.beam, frame.mask) // second pixel is flagged
} finally {
  await image.close()
}
```

Use a directory context with companion resources in a browser. The explicit reader
targets [XRADIO 1.4.0](https://pypi.org/project/xradio/1.4.0/) image schema 0.0.4,
Zarr v2 with one selected data group (default `base`), Float32/64 SKY and ordered
time, frequency, polarization, l, m axes. Flags are same-shaped boolean arrays with
true meaning invalid. Beam parameters are Float64 radians per time, frequency and
polarization, with one little-endian U5 label chunk in major, minor, pa order.
There is no beam matching, complex visibility handling, coordinate projection,
Taylor-term support or full schema validation. The [fixture](../tests/fixtures/astro-zarr/README.md)
was created and checked with the reference implementation.

### Display without changing measurements

Use `renderScientificPlane` for linear, log, asinh and percentile scales, histograms
and scientific palettes. Use `zScale(frame)` for a display interval estimated from up
to 1,000 valid pixels by default. It divides the valid pixels into equal-sized
groups and varies the position it samples within each group. If every sample
has the same value, it uses the full range of valid pixels. Otherwise it fits
a line to the sorted samples and clips outlying residuals at 2.5σ for up to
five passes. This IRAF-style estimate can differ from Astropy ZScale because
it does not reject neighboring pixels.

`luptonRgb(r, g, b, { stretch, q, gains, minimum })` applies an intensity-based asinh
stretch with common saturation scaling. `narrowbandRgb({ palette: 'SHO', sii, ha, oiii })`
assigns S II, Hα and O III to red, green and blue. HOO uses Hα and O III twice.
All input frames must already be aligned. Missing colors produce transparent RGBA.
The output defaults to a 128 MiB limit and never overwrites the measurement arrays.
See [Lupton et al. (2004)](https://doi.org/10.1086/382245) and the
[Astropy RGB implementation](https://docs.astropy.org/en/stable/visualization/rgb.html).
These false colors are a display choice.
