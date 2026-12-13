# Calibrate and stack astronomical exposures

## Quick Answer

[Stack seven TESS exposures in your browser](https://purejsimage.com/astronomy/stack/#tess) or
open your own calibrated FITS or XISF images. The first exposure sets the grid. Check
how many stars agree, then save the combined measurements and three sample-count maps.

## Stack seven TESS exposures

These are seven different observations of the same stars. The telescope tracked the
field closely. To make the offsets easy to see, we started the first crop at
pixel (920, 880), then added 3 to x and subtracted 2 from y for each new crop.
Both coordinates start at zero.

1. Open **Real TESS exposures** in the [stacker](https://purejsimage.com/astronomy/stack/#tess).
   Leave **Auto** and the 2.3σ clipped mean selected. The seven cutouts total 1.94 MB.
2. Select frame 2. Of the 116 detected sources projected into the reference image,
   114 should have a match within one pixel. The root mean square (RMS) separation
   of those matches is about 0.06 pixel. A small RMS with very few matches is weak evidence.
3. Turn on **Rejected pixels**. The clipped mean drops 55 samples. A rejected sample
   might be a defect or a real change in brightness. Switch to **Mean** to see what
   clipping removes. Return to the clipped mean before saving.
4. Choose **Save stack as FITS**. The primary image contains floating-point rates
   in electrons/s. The three extensions count accepted, rejected and invalid
   samples at each pixel. They should add up to seven everywhere. All seven
   exposures contributed at 88.5% of pixels. Check coverage near the edges.

### Reproduce the result with Node.js 24

Use a source checkout. npm 0.22.0 lacks the astronomy processing module.
Run these commands from the repository root, choosing a new output directory.

```sh
npm ci
npm run build
node examples/recipes/tess-stack.ts tess-run
```

The [script](../examples/recipes/tess-stack.ts) requests parts of the calibrated
[NASA TESS images](https://registry.opendata.aws/mast-tess/) over HTTP. It read
25,690,119 bytes in our run. It checks each crop against a pinned hash and writes
the seven inputs and `tess-run/stack.fits`. It then reopens the stack and verifies
the samples, checksums and reference position. To use the same crops without
contacting the archive, run `node examples/recipes/tess-stack.ts local-run --offline`.

[Observation IDs, coordinates and validation](../benchmark/astronomy/TESS.md#seven-exposures-of-the-same-field)

### Decide whether to accept the alignment

Pass `autoAlignExposure(moving, reference)` a source, a catalog of stars ordered by
brightness and, when available, a celestial WCS for each exposure. Use the returned
`source` with `stackFrames` or `stackTiles`. The returned `method`, `checked`,
`matches` and `rms` explain the choice.

- With two sky grids, the function projects up to 128 moving stars onto the first
  image and checks those inside the field. If too few agree it stops. Check
  the sky field, filter and headers before trying a manual fit.
- Without a pair of sky grids it holds out the faintest third of the moving
  catalog. It compares the unchanged grid, translation and rotation with scale.
  Each check star needs a distinct target within one pixel. All three choices
  exclude targets already matched to the brighter stars.
- A check needs at least three matches and at least 20% of the tested stars.
  Each unmatched star contributes one squared pixel to the comparison. A more
  complex fit must improve mean squared error by more than 0.01 squared pixel.
  RMS reports only the matched stars. Inspect the matches in crowded fields.

The stacker uses bilinear interpolation for surface brightness. It assumes the
same bandpass and comparable calibration. For integrated flux, see
[area reprojection](astronomy-reprojection.md). To save the reference grid in
code, pass `celestialFitsHeader(referenceHdu)` to each output image on that grid.
For a simple crop, pass its zero-based origin as the second argument. This
helper excludes detector calibration, unrelated axes and alternate solutions.
If you rescale or rotate the output grid, supply its actual coordinates instead.

## Calibrate your own frames

Try the [stacking demo](https://purejsimage.com/astronomy/stack/) in the site build. For a small numerical check, build the package with `npm run build`, then save this as a .ts file and run it with Node.js 24 in the checkout or in a browser bundler pointed at this build.

```ts
import {
  calibratedSource, masterBias, masterDark, masterFlat, stackFrames,
} from 'purejsimage/scientific/astronomy'

const row = (...values: number[]) => ({ width: 2, height: 1, data: Float64Array.from(values) })
const bias = await masterBias([row(9, 9), row(10, 10), row(11, 11)])
const darkRate = await masterDark([
  { frame: row(14, 16), exposure: 2 },
  { frame: row(20, 25), exposure: 5 },
], { bias })
const flat = await masterFlat([
  { frame: row(24, 46), exposure: 2 },
  { frame: row(70, 175), exposure: 5 },
], { bias, darkRate })

const inputs = [row(60, 130), row(61, 127), row(59, 133)].map(frame =>
  calibratedSource(frame, {
    bias, dark: darkRate, darkExposure: 1, flat, exposure: 10, normalizeExposure: true,
  }),
)
const result = await stackFrames(inputs, { method: 'median' })
console.log([...result.data], [...result.coverage]) // [6, 6] [3, 3]
```

### Inputs and masks

Each `AstroFrame` holds one packed, row-major numeric array. The zero-based position (0, 0) is the first pixel center. `AstroSource.read({ x, y, width, height }, signal)` reads one rectangle. Use `astroPlane` with a scientific dataset or an opened FITS image slice. Keep lazy documents open until the last read. Use the same filter, units, orientation and physical pixel grid for calibration frames and science images. Align the outputs before combining.

A nonzero `mask` byte means valid. Masks and non-finite samples are honored. All calculations use JavaScript numbers with Float64 outputs. Take exact int64 or uint64 samples through the separate numeric tile API. No stretch, clamping of negative counts or RGBA conversion occurs during processing.

### Detector corrections

- `masterBias` combines raw bias exposures. `masterDark` subtracts the supplied bias and combines each dark divided by its positive exposure. Supply already bias-subtracted darks if omitting the bias.
- `masterFlat` subtracts the optional bias and dark rate times the exposure. It divides each flat by its arithmetic mean over positive valid samples, combines, then normalizes again. This needs two reads of every input, plus a pass over the result. A flat with no usable illumination fails. The master functions default to an exact median. The alternatives are mean, sigma clipping and winsorization.
- `calibrateFrame` computes `(raw - bias - dark × exposure / darkExposure) / flat`. Time scaling assumes stable, linear dark current. Use the same time unit throughout. Supply a bias-free dark. Supply both times when scaling, or omit both for an equal-duration dark. Use `darkExposure: 1` for the rate returned by `masterDark`. Set `normalizeExposure` to divide the final result by exposure. `calibratedSource` performs the same operation per requested region.
- Nonpositive flats, masked inputs, non-finite results and raw values at or above `saturation` produce a zero mask and NaN. A separate `badPixels` byte map flags hot and cold defects with **nonzero** bytes. To interpolate before calibration, call `correctBadPixels(frame, badPixels)`. It uses the median of up to eight original usable, unflagged neighbors. Invalid samples and isolated defects remain invalid. The `repaired` map identifies estimates. Mask defects instead when measuring flux.
- Account for sensor gain, temperature, overscan, nonlinearity, optical changes and uncertainty propagation separately. These operations assume comparable exposures and do not calibrate a specific camera.

### Align without a WCS

For two calibrated sources, use a shared rectangle containing enough isolated stars. A crop starting away from the origin needs its centroid coordinates shifted back to the full image before registration.

```ts
import { type AstroSource, alignedSource, detectStars, registerStars, stackFrames }
  from 'purejsimage/scientific/astronomy'

export async function combinePair(reference: AstroSource, moving: AstroSource) {
  const region = {
    x: 0, y: 0,
    width: Math.min(1024, reference.width, moving.width),
    height: Math.min(1024, reference.height, moving.height),
  }
  const first = detectStars(await reference.read(region))
  const second = detectStars(await moving.read(region))
  const { transform, matches, rms } = registerStars(second.stars, first.stars, {
    model: 'similarity', tolerance: 1.5,
  })
  const aligned = alignedSource(moving, transform, reference)
  return { matches, rms, stack: await stackFrames([reference, aligned]) }
}
```

`estimateSkyBackground` computes the exact global median and 1.482602218505602 times the median absolute deviation. `detectStars` measures 8-connected groups strictly above the background plus `thresholdSigma` times the noise. Defaults are 5 sigma and at least 5 pixels. Override background or noise when the field has a gradient or zero MAD. Crowding, nebulosity, clipped peaks and extended sources can bias the result. There is no deblending or classification.

Centers and shape use background-subtracted intensity weights. The RMS axes come from the weighted covariance eigenvalues. FWHM equals twice the square root of ln(2) times the covariance trace, the circular Gaussian moment convention in [Photutils SourceCatalog](https://photutils.readthedocs.io/en/stable/api/photutils.segmentation.SourceCatalog.html). This estimate truncates the wings at the detection threshold. Use aperture photometry for total flux. Detection keeps up to `maxStars` brightest groups, default 1,000, and uses 8 scratch bytes per pixel of the selected frame, capped at 256 MiB by default.

`registerStars` fits moving coordinates to reference coordinates. Supply catalogs in decreasing brightness order. It uses up to 32 stars per catalog to try translations. For similarity it compares triangle side ratios, inspired by [Beroiz, Cabral and Sanchez 2020](https://doi.org/10.1016/j.ascom.2020.100384). The affine search uses groups of four stars and ratios of the four opposite triangle areas, which share a common determinant factor. Both pattern searches use the first 16 stars and try the nearest normalized pattern within 0.025. The candidate with the most distinct matches wins, breaking ties by squared error. A spatial hash finds matches within the tolerance, greedily in catalog order. Centered least squares refines the fit up to five times.

The first 128 entries per catalog determine the score. The default inlier requirement is 20% of the shorter scored list, rounded up, with a floor of 3 for translation, 4 for similarity or 5 for affine. Inspect the matched indices and RMS error in pixels. Repeated patterns can give ambiguous fits. Limited overlap, large centroid errors, nearly collinear configurations and few common bright sources can cause failure. This is relative registration with no plate solving.

`alignedSource` uses inverse mapping and nearest or bilinear sampling. It reads just the bounding rectangle needed for each output tile. Centers outside the half-pixel image boundary are invalid. Samples inside the last half pixel use the edge value. Missing interpolation support above 1e-12 makes the result invalid. Values represent surface brightness. Interpolation correlates noise. Use celestial area reprojection for integrated flux where applicable.

For [real M51 filters](../benchmark/astronomy/README.md#how-well-does-registration-transfer-across-filters),
the default affine search found no consensus between F814W and F555W. Changes in
bandpass and crowding can make corresponding sources hard to identify. Prefer
reliable WCS for these observations and check the registration on independent sources.

### Combine many exposures

`stackFrames` returns a full result. For a large output, consume `for await (const tile of stackTiles(inputs, options))` and write each tile before advancing. Both accept arrays of frames or lazy sources. A scalar weight belongs to an entire exposure.

| Method | Calculation on valid samples |
| --- | --- |
| `sum` or `mean` | Compensated sum or sum divided by coverage |
| `weighted-mean` | Weighted sum divided by the total surviving weight. Supply one finite positive entry per frame in `weights`. |
| `median` | Exact sort and midpoint of the central pair for even counts |
| `sigma-clipped` | Discard values more than `sigma` population standard deviations from the median and repeat. Average survivors. Defaults are 3 sigma and 5 passes. Short stacks can retain outliers. |
| `winsorized` | Clamp each tail to the nearest remaining value, then average. Tail length is floor(`fraction` × valid count), default fraction 0.1. |

`coverage` counts accepted values, including winsorized values. `rejected` counts sigma removals and `invalid` counts masked or non-finite samples. No survivors means mask zero and NaN. Floating-point overflow fails explicitly during stacking. Pass `signal` to cancel between source reads. The implementation reads one input tile at a time.

A result uses 21 bytes per pixel including the count maps. `stackFrames` defaults to a 1 GiB output limit. `stackTiles` shrinks the default 256-pixel tile side as needed. With N exposures, the three sorted methods budget (30 + 8N) bytes per tile pixel plus 8N bytes for a reusable sort buffer. Sum and mean budget 38 bytes per pixel, weighted mean 46. These figures include one incoming Float64 tile and mask. The default `maxWorkingBytes` is 32 MiB, capped at 1 GiB. Caller-retained arrays, O(N) source descriptors and reader buffers are separate. Calibration and alignment can hold additional source regions. Detection and master creation require a materialized result. For compressed inputs, verify the reader's memory class before opening many documents.

### Checks and measurements

Run `npx vitest run tests/astronomy-stack.test.ts` for the [independent comparisons](../tests/astronomy-stack.test.ts). They include CCDProc 2.5.1 dark scaling, Astropy 8.0.3 clipping, NumPy least squares, scikit-image 0.26.0 and Photutils 3.1.1. On the [Hubble M51 F555W sample](../benchmark/astronomy/samples/SOURCES.md), both implementations found 58 groups. The brightest group's centroid and FWHM agree within 1e-9 pixels. The two noisy registration cases have about 0.029 pixel RMS on 12 common sources after excluding unrelated detections.

Run `node benchmark/astronomy/stack.ts` with Node.js 24 to reproduce the [stack measurements](../benchmark/astronomy/stack-results.json). Each case starts a fresh process. The timer covers synthetic Float32 generation, stacking and verification after imports. No storage or network I/O is measured. The peak RSS includes process startup. Shared machine load affects timings. This is a new workflow with no earlier equivalent stack implementation to compare.
