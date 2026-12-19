# Raman ratio maps from WDF files

## Quick Answer

Move across the [wood sample](#sample-credit) to inspect a spectrum. Drag the four labels to measure different bands. The initial ratio at pixel (16, 21) is **1.371996**. Local WDF files stay in this tab.

## Check a single pixel

The [wood map](/measurements/v1/wood.wdf) opens on corrected peak A. At (16, 21), the position is (9.6, 12.6) µm relative to the first binned point. The [preset request](/measurements/v1/wood.json) selects the following centers. Both endpoints count.

| Interval (cm⁻¹) | Channels | Result in counts |
| --- | ---: | ---: |
| Peak A, 1084 to 1102 | 4 | Sum 326.362152 |
| Background A, 988 to 1016 | 6 | Mean 30.784623 |
| Peak B, 1368 to 1387 | 4 | Sum 246.818798 |
| Background B, 1470 to 1499 | 6 | Mean 24.674054 |

Each corrected peak subtracts one background mean for every **peak** channel. With full precision, A is 203.223660 and B is 148.122583, rounded here to six decimals. Select **Ratio A / B** to see their quotient. Neither the map colors nor these example windows identify a compound. Inspect the spectrum and choose bounds for your own analysis.

Click to pin a point. **Compare** keeps that spectrum while you move to another location. Drag across the map to select a rectangle. The **Region** fields use zero-based X and Y and a width and height in pixels. Use the arrow keys on the map or window labels to make small changes. The background edges are dashed. The chart runs from low shift to high shift, even when the file stores descending, unevenly spaced centers.

## Try a four-channel control

Choose **Four-channel control** or download [raman.wdf](/measurements/v1/raman.wdf) and [raman.json](/measurements/v1/raman.json). The [CLI walkthrough](/cli/#run-the-raman-example) runs the same measurement. The first selected pixel (1, 0) contains 2, 12, 22 and 32 counts at 500, 525, 575 and 610 cm⁻¹. Check **Channel values**.

- A includes 525 and 575. Subtract the background at 500 twice to get 12 + 22 − 2 × 2 = 30.
- B includes 610. Subtract the background at 575 once to get 32 − 22 = 10.
- The ratio is 3 at all four pixels. The 575 channel contributes to two windows.

## Save a measurement

**Run and verify** reopens the file and checks its entire content before and after execution. The worker checks the saved files and, if selected, repeats the calculation on embedded samples. **Open in verifier** lets you run [each check separately](/scientific/reproducibility/), including comparison with the original.

Download the plan and use the command beside it with the [development CLI](/cli/). For a local input, put a copy named `input.wdf` beside `job.json`. Keep the file unchanged. The ZIP includes NumPy arrays in product, Y, X order. A zero in the matching mask means invalid, even if a value looks plausible. A PNG keeps only the rendering.

## Supported inputs and limits

The [WDF reader](/scientific-formats/#purejsimage-wdf) needs a complete, rectangular Raman map for these spatial jobs. Both X-fast and Y-fast storage work. The stored stage origins must agree with the grid. A trace alone has no spatial map. A unitless axis offers raw channel indices only. A missing label never implies cm⁻¹.

`openMeasurementPreview({ kind: 'wdf', source })` keeps one stable source open. Its point spectra and `preview(request)` results lack a content check. Reopen after replacing a file. For saved evidence use [openMeasurement and its plan](/scientific/measurements/). An empty interval is refused. A nonfinite input invalidates affected products. A zero denominator makes the ratio invalid. Magenta marks invalid pixels.

Limit a region to 262,144 pixels (4,096 per side for display) and the union to 4,096 channels. For a larger selection, measure smaller rectangles. The browser allows 16 MiB of embedded samples, 128 MiB of logical numerical reads and 512 MiB per full identity pass. The reader checks stage coordinates at open, so an unusually large grid may exceed the metadata budget before cropping. [CLI limits](/cli/) and [spectral windows](/scientific/spectral-windows/) explain other options.

## Sample credit

Md. Tipu Sultan, Mikko Juhani Valkonen, Muhammad Awais, Paula Nousiainen, Kristiina Lillqvist, Shennan Wang and Lauri Rautkari published [Acetylation of Never-Dried Wood via Diffusion-Driven Solvent Exchange](https://doi.org/10.5281/zenodo.20675391) on Zenodo in 2026 under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

The example adapts `Delignified_SE-acetylated_map.wdf`. It crops zero-based rows 19 through 130 and all 150 columns. Each float32 value averages 2 × 2 positions and three adjacent channels, starting at channel 521. Each new center uses the middle channel's shift. The 75 × 56 grid starts at (0, 0), with a 0.6 µm step. It omits the original instrument metadata. Use the full acquisition for research.

Rebuild with `node scripts/wood-raman-sample.ts /path/to/Delignified_SE-acetylated_map.wdf` in a development checkout. The [file manifest](/measurements/v1/manifest.json) lists byte lengths, hashes and licenses.
