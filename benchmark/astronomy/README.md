# Astronomy workflows and validation

## Quick answer

This branch adds a path from a remote FITS window to a checksummed observation,
from unregistered exposures to a masked stack, and from a velocity cube to a
spectrum and moment maps. Start with the [runnable examples](../../docs/astronomy.md)
and [baseline audit](AUDIT.md). The processing entry point is
`purejsimage/scientific/astronomy`. File readers and writers are separate imports.
All calculations run in TypeScript. Python and CFITSIO are independent test tools.

![M51, left in the green filter and right in three registered filters](m51.png)

The left panel displays Hubble ACS F555W. The right uses F814W, F555W and F435W
as red, green and blue on the F555W TAN grid. These are false-color, asinh-stretched
views of original Float32 cutouts with each band scaled between its 1st and 99th percentiles. The [rendering script](figures.ts) changes the
display only. The three drizzled mosaics have unmarked SIP terms that the example
intentionally ignores. Use the archive products for precision astrometry.
Credit to NASA, ESA, S. Beckwith (STScI), and the Hubble Heritage Team (STScI/AURA)
via [MAST](https://archive.stsci.edu/prepds/m51/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
See [source hashes and preprocessing](samples/SOURCES.md).

## What changed and how to verify it

| Workflow | Independent comparison | Scope and limits |
| --- | --- | --- |
| [FITS tables, checksums and cutouts](../../docs/astronomy-fits.md) | [Astropy and fitsio](writing.json) checked five HDUs, samples and sky coordinates. The tested cutout coordinates agreed exactly. | ASCII and binary tables, fixed and P/Q variable fields, multiple HDUs. Cutouts shift common image WCS cards and preserve an explicit metadata list. |
| [Rice, gzip and quantization](../../docs/astronomy-tiles.md) | [42 cases](tiles-oracle.json) agreed with Astropy 8.0.3. CFITSIO 4.060 through fitsio 1.4.2 matched 34. Four 64-bit gzip cases failed in that reader. Four scaled BLANK or infinity cases differed. | Float gzip is lossless. Rice float quantization needs an explicit step and mode. Whole-file gzip retains the bounded inflated file. Compressed writing buffers the table and heap. |
| [HCOMPRESS and PLIO](../../docs/astronomy-hcompress.md) | [Two-way oracle](hcompress-oracle.ts) checked 6,552 integer samples across 54 tiles. | Supply `fitsTileDecoders` to the reader. Lossless unsmoothed HCOMPRESS requires edge tiles of at least 4 × 4. PLIO accepts nonnegative masks up to 24 bits. |
| [Celestial and spectral coordinates](../../docs/astronomy-wcs.md) | 54 Astropy/WCSLIB 8.6 positions tested to 1e-9 degrees and 1e-7 pixels. | TAN, TAN-SIP, TPV, SIN, CAR, AIT, ZEA, MOL and SFL within documented domains. ICRS and Galactic rotations. Separable linear spectral axes, no observer correction. |
| [Reprojection and mosaics](../../docs/astronomy-reprojection.md) | Python reproject 0.21.0, with tolerances of 1e-10 for bilinear samples, 1e-9 for footprints and 1e-8 for area samples. Fully covered signed totals agreed to 1e-10. | Integrated flux uses spherical area intersections on undistorted TAN grids only. Weighted mosaics average surface brightness. No beam matching. |
| [Calibration, registration and stacking](../../docs/astronomy-stack.md) | CCDProc, Photutils, Astropy, NumPy and scikit-image. Two noisy fits recovered 12 common stars at about 0.029 pixel RMS. | Bias, exposure-scaled dark and normalized flat correction. Bright-star matching needs overlapping catalogs. The stack supports exact median, clipping, winsorization and compensated accumulation. |
| [Apertures, cubes and display](../../docs/astronomy.md) | [Photutils weights and error propagation](../../tests/astronomy-measurements.test.ts), spectral-cube on L1448 below, [Astropy RGB](../../tests/astronomy-display.test.ts). | Circular apertures and annuli assume constant density within pixels. Noise estimates need an explicit model. ZScale is a sampled variant. |
| [XISF](../../docs/astronomy-xisf.md) and [astronomical SER](../../docs/astronomy-ser.md) | [Four N.I.N.A. and PixInsight files](xisf.json) with Python xisf. [Two Moon recordings](ser-results.json) with NumPy ranking and 869,344 aligned output pixels. | Selected real sample types, properties and compression modes. SER uses explicit byte-order policy, sharpness ranking and global integer shifts. |
| [HEALPix and HiPS](../../docs/astronomy-healpix.md) | [astropy-healpix](healpix.ts) matched 11,059 centers and 12,000 directions. BAYESTAR map samples matched and DSS2 JPEG samples were within one code value of Pillow. | RING and NESTED, explicit and implicit maps, progressive survey viewing. No HiPS pyramid generator. |
| [ASDF](../../docs/astronomy-asdf.md) and [XRADIO](../../tests/fixtures/astro-zarr/README.md) | [Python ASDF 6.0.0](asdf-oracle.json) and a fixture created with XRADIO 1.4.0. | ASDF uses a restricted tree and sibling file references. No GWCS execution or validated Roman data model. XRADIO schema 0.0.4 covers real SKY planes in Zarr v2 with flags and selected beam metadata. |

The browser site has five [interactive workflows](../../docs-astro/src/pages/astronomy).
Hubble uses three archived filters. Stacking uses optional local FITS or XISF files
or simulated noise and shifts on a real M51 image. The cube, survey and planetary
pages fetch public data on demand. Network results depend on availability and CORS.
The [test suite](../../browser-tests) checks numerical results and downloaded files,
including rejection of substituted data. The linked guides include the input URLs,
hashes, licensing notes and download commands for optional large files. Also see the
existing [TESS dataset](TESS.md). A public download alone does not grant redistribution rights.

## Verify FITS measurements and ASDF arrays

The [physical values check](physical-values.ts) reads spectra and exports the
second plane of nine small FITS cubes. It covers Int16, Float32 and Float64 in
plain, GZIP_1 and GZIP_2 storage. Astropy reads the source and cutout independently
and verifies the output checksums. A stored row of 3 and 4 must reopen as 16 and
18 with BSCALE 2 and BZERO 10. Python ASDF also reads both raw and zlib files
and checks the type and values of ten arrays, including both 64-bit integer limits.

Run from the checkout with Node.js 24 and an active Python virtual environment.

```sh
npm run build
python3 -m pip install 'astropy==8.0.3' 'asdf==6.0.0' 'numpy==2.5.5'
node benchmark/astronomy/physical-values.ts
```

For damaged inputs, `npm run fuzz:release` exercises FITS images, tiles and tables,
compressed ASDF and XISF arrays, and SER frames. It runs without Python.

## How well does registration transfer across filters?

[Run the six fits](registration.ts) on M51 after building the package. The
[results](registration.json) use the 5σ catalogs independently detected in each
filter. Only centroid positions enter the fit. For evaluation, transform a 5 × 5
grid spanning the image through the two declared TAN headers and compare its
positions on the F555W plane with each fit computed without WCS. Values below are RMS
discrepancies in pixels against that header mapping. The WCS is a useful
independent comparison, with its own astrometric uncertainty.

| Moving band | Unchanged grid | Translation | Similarity | Affine |
| --- | ---: | ---: | ---: | ---: |
| F435W | 0.269 | 0.231 | 0.289 | 0.273 |
| F814W | 0.110 | 0.231 | 0.200 | No consensus |

Even with 24 to 56 matched detections the fitted transformation often disagrees
more with the headers than simply keeping the original coordinates. Color changes
the brightness order and apparent centers of extended features. Inspect matches
and use reliable WCS where available, as in the Hubble demo. The lower residuals
on controlled same-catalog tests do not predict this cross-filter error.

[Beroiz, Cabral and Sanchez (2020)](https://arxiv.org/abs/1909.02946) describe
triangle signatures invariant to rotation, translation and uniform scaling. The
similarity search here divides two shorter sides by the longest and sorts a
bounded set of patterns from the 16 brightest detections. A spatial hash scores
one-to-one correspondences and the best fit is refined on inliers. Four-point
area ratios extend candidate generation to affine maps. Nearly equal lengths,
faint sources and limited common structure can make matches ambiguous. The raw
runs time only registration after detection, with the first call followed by five
repetitions for successful fits. Main has no registration baseline.

## Performance and memory

![FITS storage and window costs, and measured peak process memory for mean stacking](storage.svg)

Node 24.22.3 ran on a shared Xeon Platinum 8573C. [Main](main.json) and
[branch](branch.json) used the same [script](baseline.ts) on the binned M51 display
fixture. This isolates the existing uncompressed image path. The timer starts after
imports and file I/O, includes header parsing, reads a 448 × 384 plane region and
ends after re-encoding. First calls are separate from the following 20 warm medians.
Peak RSS includes the runtime and all runs in the process.

| Revision | First call ms | Warm first block ms | Warm total ms | Peak RSS MiB |
| --- | ---: | ---: | ---: | ---: |
| Main a98a7597 | 186.04 | 16.21 | 60.05 | 81.80 |
| Astronomy branch | 354.79 | 14.16 | 68.47 | 84.18 |

Each output was identical at 348,480 bytes, with 385 logical reads totaling
346,944 bytes. The branch had a slower total in this run. CPU contention and
run-to-run variation limit timing conclusions. Repeat locally before choosing settings.

* [Tile results](tiles.json) cover cold and warm encode, selected read and full
  decode. Rice reduced the 696 × 472 image from 662,400 to 195,840 bytes. A
  48 × 48 window took four logical reads versus 49, fetched more bytes
  (15,665 versus 7,488) and took longer in memory (45.27 versus 5.33 ms).
  All modes produced identical decoded window and plane hashes.
* The [HTTP cutout](writing.json) requested 23,962 logical bytes in 84 reads.
  The range cache transferred 786,433 bytes in four requests including the probe.
  Elapsed time was 1,961 ms including network access. The 127 × 83 output
  was 28,800 bytes, from a 1,975,680-byte input.
* [Source window budgets](reproject.json) changed the number of read calls
  without changing values, footprints or masks in the two tested methods.
* [Stack tests](stack-results.json) include generated exposures up to 72 ×
  2,048² Float32. The largest mean ran in 31.31 s with zero sample error,
  4,608 reads and 157.3 MiB peak process RSS for 1,152 MiB of cumulative
  input. These numbers include generation and verification. They exclude
  storage access, decoding and retaining a full output. Exact sorted methods
  require space proportional to exposure count times tile area.
* Browser demos report buffer costs where available. There is no portable
  browser process peak measurement here. Use the [package metrics](../../README.md)
  for bundle sizes. The unpacked npm package grew from 11,168,528 to 11,525,390
  bytes. Minified FITS grew from 74,357 to 76,679 bytes. All scientific readers
  together grew from 1,337,687 to 1,349,408 bytes. The core and ordinary image
  codec bundle sizes were unchanged. Existing size ceilings still apply.

### Methods and references

The [Montage paper](https://arxiv.org/abs/1005.4454) motivates spherical
intersections. On TAN grids the implementation clips projected straight edges
using [Sutherland and Hodgman](https://doi.org/10.1145/360767.360802) and sums
triangle [solid angles](https://doi.org/10.1109/TBME.1983.325207). The
[geometry notes](../../docs/astronomy-reprojection.md) describe conditioning
and the horizon restriction. [Górski et al.](https://arxiv.org/abs/astro-ph/0409513)
provide the ring and polar-cap geometry used for HEALPix.
[Lupton et al.](https://doi.org/10.1086/382245) motivated the common asinh
intensity scale used by the figure above. These are established methods.
The audit found no prior equivalent sky mosaic, registration or stack operation
in this package, so timings for these are standalone measurements.

### Reproduce from the repository root

Use Node 24 after `npm ci`. The scripts emit JSON or verify committed inputs.
Use the optional reference environments in each guide for cross-library checks.
Keep Python environments outside the package. The old checkout below only needs
the package metadata and source tree. The working directory supplies the same input.

```sh
npm run build
node benchmark/astronomy/samples/hubble.ts --check
node benchmark/astronomy/samples/prepare.ts --check
base=$(mktemp -d)
git archive a98a75972fbe2ade7e68b5deb9add2e9bb979c20 src package.json | tar -x -C "$base"
mkdir -p "$base/benchmark/astronomy"
cp benchmark/astronomy/baseline.ts "$base/benchmark/astronomy/"
node "$base/benchmark/astronomy/baseline.ts"
node benchmark/astronomy/baseline.ts
node benchmark/astronomy/tiles.ts
node benchmark/astronomy/stack.ts
node benchmark/astronomy/registration.ts
for limit in small default
do
  node benchmark/astronomy/reproject.ts "$limit" bilinear
  node benchmark/astronomy/reproject.ts "$limit" area
done
node benchmark/astronomy/figures.ts
```

### L1448

The [Astropy data collection](https://github.com/astropy/astropy-data/tree/406636dfa28fbb3a844e9ff6440bc98692b8d6f8/l1448)
provides the L1448 ¹³CO cube. The pinned file is unmodified, 2,341,440 bytes,
SHA-256 `de4d44cd2841d34cfe98915ab322f83e302f13b9599ef8629079249e53ad6d49`.
No separate redistribution license was verified. The browser checks the digest
before opening the download. The file has 53 channels, SFL spatial axes and
optical velocity in m/s. Its intensity unit is unspecified. The moment maps
retain signed values and apply no continuum subtraction.

```sh
curl -fL https://raw.githubusercontent.com/astropy/astropy-data/406636dfa28fbb3a844e9ff6440bc98692b8d6f8/l1448/l1448_13co.fits -o /tmp/l1448_13co.fits
python3 -m pip install 'astropy==8.0.3' 'spectral-cube==0.7.0'
node benchmark/astronomy/measurements.ts /tmp/l1448_13co.fits python3
PJI_L1448=/tmp/l1448_13co.fits npx playwright test browser-tests/astronomy-workflows.pw.ts --project=chromium
```

The [Float64 comparison](measurements.json) used the same inputs on both sides.
All 53 center values and velocities agreed exactly. That spectrum required
3,092 source bytes including the header. All 11,025 samples of each of the
moment 0, moment 1 and mean maps agreed exactly. The second moment is a variance.
The largest absolute difference was 0.002152 (m/s)² and the largest error divided
by max(1, absolute reference) was 8.62e-12 or less. Near-canceling signed
intensities can produce unstable higher moments. Consult masks and coverage.
