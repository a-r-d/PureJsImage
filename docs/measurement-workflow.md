# Scientific measurements and Sentinel-2 NDVI

## Quick Answer

Open the [Raman map](/scientific/raman/) and choose **Four-channel control**. You should see a ratio of **3**. Select **Run and verify** and then **Open in verifier** to repeat the calculation. The source stays in your browser.

## Choose an example

| Task | What to check |
| --- | --- |
| [Map a Raman spectrum](/scientific/raman/) | Two corrected peaks at (1, 0) in the control give 30 / 10 = 3. |
| [Measure EDS counts](/scientific/eds/) | The complete BCF gives 0.6 at (0, 0). The partial file has no spatial measurement. |
| [Mask an NDVI region](#ndvi) | Four of 15 pixels survive the quality and data masks. |
| [Convert Leica LIF to OME-Zarr](/scientific/ome-zarr-writing/) | Reopen six chunks and check all 36 samples. Conversion has a separate writer and receipt. |
| [Verify a saved measurement](/scientific/reproducibility/) | Detect a changed native sample even when the file hashes agree. |

## Inspect, plan and run

These examples use the unreleased branch. [Install a local tarball](/cli/#install-from-a-local-tarball) before running the examples. The published 0.27.0 package lacks the measurement entry points.

Download [index.ts](/measurements/v1/index.ts), [check.ts](/measurements/v1/check.ts), [raman.wdf](/measurements/v1/raman.wdf), [bcf-map.bcf](/measurements/v1/bcf-map.bcf), [sentinel.zip](/measurements/v1/sentinel.zip) and the [Raman](/measurements/v1/raman.json), [EDS](/measurements/v1/eds.json) and [NDVI](/measurements/v1/ndvi.json) requests. Put all eight files in the same directory as your local installation. Use Node.js 26.

```sh
unzip -q sentinel.zip -d optical
node check.ts raman.wdf bcf-map.bcf optical
```

The three summaries report four valid Raman ratios, six valid EDS ratios and four valid NDVI pixels. The script checks the saved subset for each job. It reads small fixtures into memory. For larger inputs, keep browser files as `File` objects and use the Node adapter for paths.

The [portable example](/measurements/v1/index.ts) follows these steps with `purejsimage/analysis/measurements`.

1. Call `openMeasurement(input, options)`. Check `session.inspection.operations`, axes, units, warnings and missing companions. For a WDF in a browser, use `{ kind: 'wdf', source: new BlobSource(file) }` with `BlobSource` from `purejsimage/browser`. For local paths, import `openMeasurementFile` from `purejsimage/analysis/measurements/node` in Node.js.
2. Use `parseMeasurementRequest(value)` to validate JSON. Run `await session.plan(request)` and review the selection, costs and limits. The saved plan has no private path. It describes a calculation and can run against a different compatible source. Supply the original for an identity check.
3. Call `await session.run(plan)`. It checks full input content before and after the numerical work. To include native samples, explicitly pass `{ embedSubset: true }`.
4. Use `await createMeasurementBundle(result)` to get the files. Keep the full directory including the completion receipt. Save through the [CLI](/cli/) or the Node adapter. Close the session in a `finally` block.
5. Call `await verifyMeasurement(files, { mode: 'subset' })` for an embedded result. Check `verified` and `firstDifference`. Compare with an acquisition in a separate session using `{ mode: 'original', source: session }`. Integrity alone only checks the saved artifact.

## NDVI

Keep the [synthetic Level-2A product](/measurements/v1/sentinel.zip) together. Extract it as above and use [ndvi.json](/measurements/v1/ndvi.json). The 5 × 3 window starts at (63, 63) on the B04 grid. It crosses a tile seam and overlaps six distinct scene classification cells.

```sh
npm exec --offline --yes=false -- purejsimage inspect --reader sentinel2 --input optical/MTD_MSIL2A.xml
npm exec --offline --yes=false -- purejsimage plan --reader sentinel2 --input optical/MTD_MSIL2A.xml --request ndvi.json > ndvi-plan.json
npm exec --offline --yes=false -- purejsimage run --reader sentinel2 --input optical/MTD_MSIL2A.xml --plan ndvi-plan.json --output ndvi-result --embed-subset
npm exec --offline --yes=false -- purejsimage verify --bundle ndvi-result --mode original --reader sentinel2 --input optical/MTD_MSIL2A.xml
```

Expect four valid values between 0.134892 and 0.136194, eleven masked pixels and a successful original check. The 16 numerical source reads total 5,821 bytes. Each full identity pass reads another 13,624 bytes across five resources.

B04 supplies red and B08 supplies near-infrared. The reader applies each band's recorded offset and scale once. NDVI is (near-infrared − red) / (near-infrared + red). A zero digital number marks missing data. Denominators within four float64 epsilons of zero are invalid. With `maskClouds: true`, reject SCL classes 0, 1, 3, 8, 9 and 10. Keep the 20 m SCL image and tile XML in their original relative locations. A missing SCL allows only an explicitly unscreened request. Missing red or near-infrared data prevents both.

## Reader and operation support

| Input | Supported operation |
| --- | --- |
| Renishaw WDF | A calibrated XY map uses `peak-ratio` on `image`. A trace or unitless grid supports raw reads only. |
| Bruker BCF | A complete spatial EDS map with keV calibration uses `peak-ratio` on `map/0`. Aggregate spectra alone cannot supply pixel values. |
| Sentinel-2 SAFE | A supported Level-2A product uses `ndvi` on the 10 m B04 grid with B08 and optional screening. |
| Calibrated ENVI | Use the lower-level [spectral windows](/scientific/spectral-windows/) on a compatible cube. Keep the header and samples together. |
| Other scientific readers | Inspect each [reader profile](/scientific-formats/) before requesting planes, series or regions. A reader alone does not define a saved job. |

## Budgets and privacy

Use `openMeasurementPreview(input)` on a stable file when exploring. It keeps the reader open across selections. Its results are marked **unverified** and cannot become saved evidence. Replace a file or any companion by closing the preview and opening a fresh one.

Full runs report separate logical reads for open, identity, revalidation, execution and final identity. Use `measurementCosts(result, files)` for totals. For a screened 45-pixel Sentinel-2 selection the numerical reads were 2,096,388 bytes. The two identity passes together read 102,140,428 bytes. These figures describe requests to the source. The transport and process may have different costs. See [measurement benchmarks](/scientific/benchmarks/#measurement-costs).

The default identity limit is 512 MiB per pass. You can raise it explicitly up to 4 GiB with [CLI limits](/cli/#set-a-read-budget). Cropping reduces the numerical work but leaves the full-file identity cost unchanged. Leave native samples out when you cannot share them. Review metadata, including units, coordinates and source digests, before distributing a result.

Use the [versioned sample manifest](/measurements/v1/manifest.json) for byte counts, origins, licenses and SHA-256 digests. See [tested acquisitions and limitations](/scientific/corpus/) for coverage beyond these examples.
