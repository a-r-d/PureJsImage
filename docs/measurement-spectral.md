# Measure spectral windows in JavaScript

## Quick Answer

Use `prepareSpectralWindows(dataset, request)` to calculate several products
from the same calibrated spectra. In the example, four channel centers give
two corrected peaks of 30 and 10 counts. Their ratio is **3**.

## Check one pixel

With Node.js 26, [install the unreleased local tarball](/cli/#install-from-a-local-tarball).
The published 0.27.0 package lacks this API. Save
[spectral-windows.ts](/measurements/v1/spectral-windows.ts) and the
[920-byte Raman map](/measurements/v1/raman.wdf) in the install directory.

```sh
node spectral-windows.ts raman.wdf
```

The script checks every result and prints the centers and products. To
compare the same numbers in the browser, choose the small example in the
[Raman workbench](/scientific/raman/) and select pixel (1, 0).
Coordinates start at zero. The four intensities are **2, 12, 22, 32**
counts at 500, 525, 575 and 610 cm⁻¹ respectively.

Use each center in the closed interval from `from` to `to`, including both
ends. No interpolation occurs at the bounds. Overlapping windows can share
a sample. Here 575 cm⁻¹ contributes to peak A, background B and the integral.

| Output | Calculation | Result |
| --- | --- | ---: |
| `sumA` | Sum from 525 to 575 | 34 counts |
| `baseA` | Mean at 500 | 2 counts |
| `sumB` | Sum at 610 | 32 counts |
| `baseB` | Mean at 575 | 22 counts |
| `area` | Integral from 500 to 575 | 1,025 counts·cm⁻¹ |
| `netA` | 34 − 2 × 2 | 30 counts |
| `netB` | 32 − 1 × 22 | 10 counts |
| `ratio` | 30 ÷ 10 | 3 |

A sum gives every channel equal weight. A mean divides that sum by the
channel count. Subtract one background mean per peak channel. A negative
corrected value can be valid.

An integral uses trapezoids between adjacent centers in increasing
physical order, even when the file stores them in reverse. The first
interval contributes (2 + 12) ÷ 2 × 25 = 175. The second contributes
(12 + 22) ÷ 2 × 50 = 850. An integral over one center returns its sample
in the original unit. Ratios require compatible units.

## Prepare a plan and read its tiles

Import [`prepareSpectralWindows`](/api/#entry-measurements) from `purejsimage/scientific`.
The [complete example](/measurements/v1/spectral-windows.ts) opens
the `image` dataset with `wdfReader`. This shorter request calculates
only peak A and its background correction on that dataset.

```ts
const job = prepareSpectralWindows(dataset, {
  spectralAxis: 'shift',
  unit: 'cm⁻¹',
  selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 1, y: 0, width: 1, height: 1 },
  windows: [
    { name: 'peak', from: 525, to: 575, reduction: 'sum' },
    { name: 'base', from: 500, to: 500, reduction: 'mean' },
  ],
  corrections: [{ name: 'net', peak: 'peak', background: 'base' }],
})

for await (const tile of job.read()) {
  try {
    const i = 2 * tile.planeStrideElements
    console.log(tile.valid[i] ? tile.data[i] : null) // 30
  } finally {
    tile.release()
  }
}
```

Planning reads the descriptor without requesting any pixels. Inspect
`job.plan.centers` and `selectedIndices` in source order. Each window in
`job.plan.outputs` records its own indices. A correction names a sum
and a mean. A ratio names its numerator and denominator.

`job.read({ signal })` accepts an `AbortSignal`. Each tile stores one
float64 plane per output, then exposes a byte mask with the same indexing.
For a larger tile add `row * tile.width + column` to the plane offset.
Mask 1 means valid. A missing or nonfinite sample, overflow or division by
zero gives NaN and mask 0 for affected products. Keep other masks intact.
Release the tile before reading another. Close the document when finished.

## Calibration and scan order

Use a single-component dataset with region reads and a calibrated
spectral axis with linear or lookup coordinates. The planner also
accepts a photon delay axis named `delay` in `ns`. Match the unit
exactly. Keep `from <= to` even when centers descend.
If the interval contains no center, widen it or check
the units. Without calibration or units, use `dataset.readPlane()`
with a fixed channel index. Do not guess a physical coordinate.

| Layout | How the reader reaches a rectangle |
| --- | --- |
| WDF X-fast or Y-fast | Neighboring spectra run along rows or columns respectively. Both return the requested X/Y coordinates. |
| ENVI BIP | Each pixel stores its bands together. A span covering nearby spectra can also read unused bands. |
| ENVI BIL | A row contains one line per band. The reader can group adjacent selected lines. |
| ENVI BSQ | Each band occupies a plane. Read just the selected bands and rows. |
| Generic fallback | If a reader lacks a suitable direct path, the planner reads the selected scalar planes. Compressed storage can require whole chunks. |

For [ENVI](/scientific/envi/), supply the header and matching data file.
Use `spectralAxis: 'channel'` and the wavelength unit from its descriptor.
Gzip input requires bounded decompression before selection. A smaller
rectangle may reduce the work after decompression.
To save and replay a ratio on an uncompressed 16-bit Standard cube
with wavelengths in nm, [try the paired example](/scientific/measurements/#envi).

## Read and memory limits

Check `plan.access`, `maximumReadBytes` and `maximumWorkingBytes`.
The one-pixel example selects four distinct channels and reports
`interleaved-spectra`. The eight output values and their masks take
8 × (8 + 1) = 72 bytes per pixel. Repeated use of a center leaves the
union of selected channels unchanged.

| Request field under `limits` | Default | Maximum |
| --- | ---: | ---: |
| `maxOutputs` including intermediate products | 16 | 32 |
| `maxSelectedChannels` across all windows | 4,096 | 65,536 |
| `maxReadBytes` per native span or decoded plane request | 1 MiB | 1 MiB |
| `maxWorkingBytes` for execution buffers | 16 MiB | 128 MiB |

A tile must fit one pixel and its products. Reduce the number of outputs
or selected channels if it cannot fit. The planner accepts up to one
million axis centers and 131,072 contributions across overlapping windows.
Budget separately for metadata, reader internals, source storage and
copies. Logical read sizes can differ from network transfers.

For repeated compressed reads, try the [HDF5 cache example](/scientific/hdf5/).
For a saved calculation with source identity and replay, check the
[supported measurement jobs](/scientific/measurements/). The
[scientific benchmarks](/scientific/benchmarks/) compare read costs.
