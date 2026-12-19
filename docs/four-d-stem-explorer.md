# 4D-STEM explorer

## Quick Answer

The [browser explorer](https://purejsimage.com/4d-stem/) shows a scan map beside the diffraction
pattern at one scan position. Click the scan map to move the cursor. Draw a detector ROI to create a
virtual detector map. Draw a scan ROI to sum or average diffraction patterns. The work stays in a
dedicated browser worker and uses bounded source regions and output tiles.

## What the built-in example proves

The built-in file is a generated processed Merlin MIB acquisition with an HDR sidecar. It has a
7 by 5 scan grid and a 17 by 15 detector. Its uint16 counts contain a central beam, displaced disks,
two specimen regions, and an annular signal. The same generator supplies exact expectations to the
operation tests.

The MIB reader establishes the four axis roles only when the HDR sidecar has a valid frame count and
rectangular scan shape. The application does not infer 4D-STEM from array rank alone.
Automatic recognition requires two labeled spatial axes and two labeled reciprocal-space axes.
Callers can validate an explicit role override with `validateFourDStemAxisRoles()` when a reader
uses different IDs but preserves those semantics and a readable detector plane.

## Use a local MIB acquisition

1. Open the 4D-STEM explorer.
2. Choose the processed `.mib` file.
3. Choose its `.hdr` sidecar when it is available.
4. Select **Open local MIB**.

Local files stay in the tab. A processed MIB without navigation metadata remains a frame sequence,
so it cannot enter the linked scan workspace. Packed raw R64 detector words are not supported.

## Use the analysis bundle

The bundle is separate from the general built-in analysis entry. Importing it creates no global
registry or provider.

```ts
import { createTileRuntime } from "purejsimage/analysis/runtime";
import {
  createFourDStemAnalysisBundle,
  fourDStemOperationParameters,
  virtualDetectorMapOperationId,
} from "purejsimage/analysis/4d-stem";

const runtime = createTileRuntime({
  limits: {
    maxCacheBytes: 32 * 1024 * 1024,
    maxTileBytes: 4 * 1024 * 1024,
  },
});

const bundle = createFourDStemAnalysisBundle({
  runtime,
  tileWidth: 32,
  tileHeight: 32,
});

const parameters = fourDStemOperationParameters({
  roles: {
    navigationX: "scanX",
    navigationY: "scanY",
    detectorX: "kx",
    detectorY: "ky",
  },
  roi: {
    kind: "annulus",
    x: 64,
    y: 64,
    innerRadius: 12,
    outerRadius: 28,
  },
  reduction: "sum",
});

console.log(virtualDetectorMapOperationId, parameters, bundle.operations.capabilitySnapshot);
```

Pass the returned operation registry, value-type registry, and providers into the existing analysis
controller. Bind the open `ScientificDataset` as the graph input. The output is another lazy
`ScientificDataset`, so normal plane rendering and numeric-tile adapters can consume it.

## Numeric behavior

Both operations return float64 samples. Declared no-data samples do not contribute to the sum or
mean divisor. Zero counts remain valid. NaN propagates, and an ROI with no valid samples returns NaN.
Integer paths reject a worst-case sum that would exceed JavaScript's exact float64 integer range.
They never wrap silently. A 64-bit integer sum uses an exact scalar accumulator for a virtual
detector ROI and rejects unsafe output conversion.

## Real data path

The repository includes an opt-in verifier for the CC-BY-4.0 Zenodo record
`10.5281/zenodo.4307783`, **Ni-W Based Alloy 4D STEM Data**, attributed to Xiaobing Hu, Stephanie M.
Ribet, Roberto dos Reis, and Vinayak P. Dravid. Its `4D_data.dm4` file is 1,193,664,554 bytes with
the published checksum `md5:8a848d7bbe62f771f86e24e206189e97`. The verified dataset is uint8 with
a 342 by 213 scan and a 128 by 128 detector.

Run the network-dependent verifier explicitly:

```sh
npm run fixtures:digital-micrograph:remote
```

The verifier opens the public HTTP source through bounded ranges, confirms the descriptor and a
pinned raw sample window, and rejects excess fetched bytes. Normal CI does not contact Zenodo. The
live site uses the small same-origin fixture because public CORS and Range behavior can change.
The generic scientific explorer can open supported DM4 datasets. The linked 4D workspace remains
MIB-only until a DM4 descriptor proves the required navigation and detector roles.

## Reproduce the bounded I/O benchmark

Run:

```sh
npm run bench:4d-stem
```

The generated `3 × 2` navigation tile and annular detector ROI use bounded detector bounding-box
row spans for each requested scan position. The benchmark fails if that request reads the complete
MIB source or uses a complete detector-frame read.

## Experimental parallax phase preview

Open the [4D-STEM explorer](https://purejsimage.com/4d-stem/) and expand
**Experimental parallax phase preview**. Enter measured values for your scan:

- Scan step and electron wavelength in nm, and detector pixel spacing in cycles per nm.
- Signed defocus in nm (negative for under-focus) and bright-field disk center and radius
  in pixels. The center of the top-left detector pixel is (0, 0).
- An output grid at 1×, 2×, or 4× the scan sampling.

For a browser smoke test only, the built-in synthetic fixture accepts values 1, 0.002,
10, −25, (8, 7), and 1, respectively. At 2× the separate preview canvas is 14 × 10.
These numbers are illustrative; the fixture has no physical calibration or phase ground truth.

The worker reads a detector rectangle around the bright-field disk at each scan position
in a region of up to 32 × 32 positions around the cursor. It deposits disk intensities
at positions shifted by the defocus gradient, then applies the sign of the sine of the
defocus aberration in Fourier space, with DC removed. It crops the padded result back
to the selected scan region and displays signed contrast around gray. The virtual
detector map remains unchanged.

This follows the streaming parallax deposit and phase flip in Küçükoğlu et al. (2026),
[*Streaming Parallax Imaging and Direct Ptychography for Tuning Defocused, Large-Step 4D-STEM Scans*](https://arxiv.org/abs/2612.22062),
for the special case of aligned scan/detector axes, isotropic sampling, and known
defocus without astigmatism. It processes a saved scan once and keeps no frame stack.
The calculation caps the detector rectangle at 262,144 pixels, the requested scan ×
detector samples at 32 million, and the Fourier grid at 524,288 cells (8 MiB for its
two Float64 arrays). Those caps are not a measurement of total browser memory.
Real scan edges and uneven coverage can produce artifacts. This is a visual preview,
not a quantitative phase map or a guarantee of resolution. It does not fit geometry,
perform ptychography, or control a microscope.
