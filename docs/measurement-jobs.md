# Run and verify a measurement job

Use `purejsimage/analysis/measurements` to select a calibrated region, save
the job as JSON and run it again on another machine. A separate Node adapter
opens files and saves results. Both entry points are provisional. Nothing is
registered by the root package.

For repeated selections, [preview the region and count the reads](measurement-costs.md).
Previews have no source identity. Use a full run to save a result.

For calibrated multichannel image stacks, see
[Write a calibrated OME-Zarr stack](ome-zarr-stack.md).

## Try the offline Raman example

From this checkout, install the repository dependencies and run
`npm run build`. The example uses the included 920-byte WDF. No instrument
download or global command is required. These commands use a new output
directory on every run.

```sh
demo=$(mktemp -d)
input=tests/fixtures/scientific-containers/raman.wdf
cli=dist/analysis/measurements/cli.js
node "$cli" inspect --reader wdf --input "$input"
node "$cli" plan --reader wdf --input "$input" \
  --request examples/verified-measurements/raman.json > "$demo/job.json"
node "$cli" run --reader wdf --input "$input" --plan "$demo/job.json" \
  --output "$demo/result" --embed-subset
node "$cli" verify --bundle "$demo/result" --mode integrity
node "$cli" verify --bundle "$demo/result" --mode subset
node "$cli" verify --bundle "$demo/result" --mode original --reader wdf --input "$input"
```

All four ratios are 3. At pixel (1, 0), the four counts are 2, 12, 22 and 32.
Peak A sums the middle two channels. Subtract two copies of the background
count 2 to get 30. Peak B uses 32 minus 22 to get 10. Divide 30 by 10.
The [request](../examples/verified-measurements/raman.json) selects inclusive
channel centers in inverse centimeters. Its rectangle starts at zero-based
pixel (1, 0) and covers two columns and two rows. A nonfinite input invalidates
each product that uses it. A zero denominator invalidates the ratio.

Omit `--embed-subset` for the default reference-only result. Use
`npm run --silent measure -- --help` for the local source command. Each
successful command writes one JSON document on stdout. Input and I/O errors
produce versioned diagnostics on stderr and a nonzero exit code. A numerical
difference returns a JSON comparison with `verified: false` and exit code 1.
The first difference includes the product or channel, source pixel and both
values or mask entries.

An unknown property names the enclosing field in the diagnostic. For example,
`Unknown property in peakA` means that only `from` and `to` belong there.
A wrong unit reports the calibrated unit to use. These errors omit the
supplied property name and unit because either can contain private text.

## Measure wavelengths from a paired ENVI cube

The [ENVI walkthrough](measurement-workflow.md#envi) uses a 7 × 5
image with 11 bands. Run this example from the checkout after building.

```sh
demo=$(mktemp -d)
cli=dist/analysis/measurements/cli.js
cube=tests/fixtures/measurement-envi/signal.hdr
node "$cli" plan --reader envi --input "$cube" --request examples/verified-measurements/envi.json > "$demo/plan.json"
node "$cli" run --reader envi --input "$cube" --plan "$demo/plan.json" --output "$demo/envi" --embed-subset
node "$cli" verify --bundle "$demo/envi" --mode original --reader envi --input "$cube"
```

Expect 33 valid ratios, two invalid ratios and a successful comparison.
To repeat the calculation independently, set `corpus` to the checkout of
[PureJsImage-corpus](https://github.com/PureJsImage/PureJsImage-corpus)
with its Python oracle environment installed.

```sh
corpus=../PureJsImage-corpus
"$corpus/.cache/oracles/bin/python" -B "$corpus/oracles/verify_measurement.py" "$demo/envi" --source "$cube"
```

This checks 280 native samples, 245 values and their masks. The Python
original check accepts a header up to 1 MiB and a binary up to 128 MiB.
The JavaScript reader allows a 4 MiB header. Job read budgets apply to
the pair. In a browser, use `createScientificFileContext(header,
{ companions: [binary] })` from `purejsimage/scientific/browser`. Pass
the context's `primary.source`, `primary.name` and `companions` as
`source`, `primaryName` and `companions` with `kind: 'envi'`.
The resolver selects one binary. Replay binds its bytes and the header
separately and keeps both filenames out of the result.

## Measure a Bruker BCF map

The [small EDS request](../examples/verified-measurements/eds.json) uses
four channels of the included 3 × 2 fixture. The input stores events,
count runs and a count of 70,000. The result keeps unsigned 32-bit samples
and computes in float64.

```sh
demo=$(mktemp -d)
cli=dist/analysis/measurements/cli.js
input=tests/fixtures/scientific-containers/bcf-map.bcf
node "$cli" inspect --reader bcf --input "$input"
node "$cli" plan --reader bcf --input "$input" \
  --request examples/verified-measurements/eds.json > "$demo/job.json" 2> "$demo/diagnostic.json"
node "$cli" run --reader bcf --input "$input" --plan "$demo/job.json" \
  --output "$demo/result" --embed-subset
node "$cli" verify --bundle "$demo/result" --mode subset
node "$cli" verify --bundle "$demo/result" --mode original --reader bcf --input "$input"
```

At (0, 0) the corrected counts are 7 − 1 and 10 − 0. Their ratio is 0.6.
At (2, 1) they are 3 − 6 and 60 − 70,000. Negative differences remain
valid. These windows demonstrate arithmetic without identifying elements.

The command above separates the plan on stdout from a possible diagnostic
on stderr. If the map lacks rows or an energy calibration, planning exits
with status 1. Read `diagnostic.json` for the reason. The shell still
creates `job.json`, but that file is empty. Stop before running the job.

The reader loads complete SFS members and indexes the packed records during
opening. It checks the map dimensions and event counts before accepting a
spatial operation. The per-member limit is 16 MiB both before and after
decompression. The source budget applies to the bytes requested from the
file. During planning the session retains the descriptor and drops its
reference to the packed map. The run scans the member again. All pixel
records are then in memory. This accounts for the zero additional source
reads during calculation.

The `packed-spectra` strategy unpacks the events at each requested pixel
once. A single uint32 buffer covers the interval between the first and
last selected channels. The [real example](../examples/verified-measurements/bruker.json)
uses 158 bins, or 632 bytes, for 82 selected channels. Only the selected
counts enter the sums or embedded subset. At most 4,096 bins fit this
reader profile. The plan includes the buffer in `maxKernelBytes`.

Widely separated channels or a small memory budget can favor
`selected-planes`. Each selected plane traverses those pixels again
and expands only one channel per pixel. Check both `access` and
`withSubset` when retaining samples. When replaying a job saved with
`selected-planes`, the runner uses that traversal and checks the
entire plan, including its memory bounds. To try the current reader
choice, plan again from the saved request. Editing the strategy field
alone fails revalidation. See [the three map comparisons](verified-scientific-measurements.md#packed-spectra-on-bruker-maps).

Use the sibling corpus to repeat the [independent comparison](verified-scientific-measurements.md#bruker-count-comparisons).
Follow its setup and licensing instructions before fetching any external
input. The example assumes the sibling is called `PureJsImage-corpus`.

```sh
corpus=../PureJsImage-corpus
(cd "$corpus" && npm run corpus -- sync --collection verified-measurements)
bcf="$corpus/.cache/materialized/scientific/bcf"
input="$bcf/bruker-30x30-instructively-packed-16bit-compressed-bcf/30x30_instructively_packed_16bit_compressed.bcf"
cli=dist/analysis/measurements/cli.js
demo=$(mktemp -d)
node "$cli" inspect --reader bcf --input "$input"
node "$cli" plan --reader bcf --input "$input" \
  --request examples/verified-measurements/bruker.json > "$demo/job.json"
node "$cli" run --reader bcf --input "$input" --plan "$demo/job.json" \
  --output "$demo/result" --embed-subset
"$corpus/.cache/oracles/bin/python" -B "$corpus/oracles/verify_measurement.py" \
  "$demo/result" --source "$input"
node "$cli" inspect --reader bcf --input "$bcf/bruker-test-tem-bcf/test_TEM.bcf"
```

The compressed input has 18,621,362 events across its pixels. Its stored
spectrum has 18,621,587 counts. Inspect `bcfCounts` and `warnings` before
using the numbers. Spatial jobs use `map/0` and never replace its counts
with the stored total. The last command inspects a different acquisition.
It lists `image/3` and `SpectrumData0` and reports why `map/0` was skipped.
Running the spatial plan command on this file returns
`UNSUPPORTED_OPERATION`. Some map rows omit pixels.

If both energy coefficients are absent, the spectral axis has index
coordinates and no unit. Use the scientific reader's `readPlane` or
`readSeries` with zero-based channel indices. A keV interval is unavailable.
To reproduce that case offline, run
`npm test -- tests/scientific-bcf-map.test.ts tests/measurement-cli.test.ts`.
The tests remove both coefficients in memory without changing the fixture.

## Measure a Sentinel-2 NDVI region

Use a single Level-2A SAFE product. Keep the relative paths from
`MTD_MSIL2A.xml` to the granule metadata and JP2 files. The small
[offline selection](../examples/verified-measurements/ndvi.json) crosses
a tile seam and starts on odd X and Y coordinates.

```sh
npm run build
cli=dist/analysis/measurements/cli.js
input=tests/fixtures/optical/MTD_MSIL2A.xml
request=examples/verified-measurements/ndvi.json
demo=$(mktemp -d)
node "$cli" inspect --reader sentinel2 --input "$input" --verbose
node "$cli" plan --reader sentinel2 --input "$input" --request "$request" > "$demo/job.json"
node "$cli" run --reader sentinel2 --input "$input" --plan "$demo/job.json" \
  --embed-subset --output "$demo/result"
node "$cli" verify --bundle "$demo/result" --mode subset
node "$cli" verify --bundle "$demo/result" --mode original --reader sentinel2 --input "$input"
```

The result has four valid pixels out of 15. Coordinates are indices on
the 10 m B04 grid. The transform describes pixel corners and the axes
give pixel centers in metres. The 5 × 3 region uses six distinct scene
classification cells. `maskClouds` must be explicit. When true it
excludes SCL codes 0, 1, 3, 8, 9 and 10. When false, the job needs only
the two XML files, red B04 and near-infrared B08. A missing classification
file still allows unscreened NDVI. A missing reflectance band prevents
NDVI even if the remaining band can supply raw values.

Each zero DN means no data. Apply scale and offset once per band and
compute (NIR − red) / (NIR + red) in float64. A denominator within
four JavaScript machine epsilons of zero yields NaN. Store the result in
float32, as in [satellite analysis](geo-optical.md). The CLI reads SAFE
metadata. The [offline STAC test](verified-scientific-measurements.md#sentinel-2-offsets-and-masks)
checks the separate convention for assets that already include the offset.

To repeat the [real acquisition](../examples/verified-measurements/t10seg.json),
sync the sibling corpus as above. Set the input and request below and
repeat the plan, run and verify commands in a fresh directory. Then
check the original resources and the exported data in Python.

```sh
corpus=../PureJsImage-corpus
input="$corpus/.cache/materialized/geo/sentinel2/t10seg-20240625/MTD_MSIL2A.xml"
request=examples/verified-measurements/t10seg.json
demo=$(mktemp -d)
node "$cli" plan --reader sentinel2 --input "$input" --request "$request" > "$demo/job.json"
node "$cli" run --reader sentinel2 --input "$input" --plan "$demo/job.json" \
  --embed-subset --output "$demo/result"
"$corpus/.cache/oracles/bin/python" -B "$corpus/oracles/verify_measurement.py" \
  "$demo/result" --source "$input"
```

Expect nine valid NDVI values and 36 excluded pixels. The plan reports
the number of tiles to index and to decode. The first read scans tile-part
headers in every contributing JP2 file. Execution enforces read and byte
budgets as it learns the lengths. The reported minimum assumes one part
per tile. The exact read count, compressed size and decoder memory are
unknown at planning time. Two complete SHA-256 passes over the selected
resources can dominate the cost even for a tiny region.

## Select in a browser and replay in Node

The [portable example](../examples/verified-measurements/index.ts) takes the
reader name (`wdf` or `bcf`), a local File, an untrusted JSON selection and
an optional AbortSignal. For a SAFE directory, call
`measureSentinelScene(files, selection, signal)` with the files from
one directory picker. Preserve their relative paths for resolution.
The example validates the request, opens an explicit reader, plans the job and runs it.
It returns the JSON job and a map of files suitable for saving. The example
opts into embedding to demonstrate subset verification. To share only the
selection, save `jobJson` as UTF-8 and pass that file to `run --plan`.
The example uses `canonicalJson` from `purejsimage/analysis/project`
and appends one newline. For the same input, request and limits, the
file matches the output of `plan` byte for byte. The recipient supplies
the source. The job contains no local locator.

In TypeScript, use `openMeasurement` with an explicit ImageSource, or
`openMeasurementFile` from `purejsimage/analysis/measurements/node`.
Use `session.inspection` for available operations and reasons for a refusal.
Call `session.plan(request)` after inspection. Call `session.run(job)` for
numbers or pass `{ embedSubset: true }` as the second argument to keep samples.
Use `createMeasurementBundle(result)` and save its files with
`writeMeasurementDirectory`. Reopen with `readMeasurementDirectory` and call
`verifyMeasurement` with an explicit mode. Close the session in a finally
block. The caller owns the source.

To reopen a planned job in TypeScript, pass `{ limits: job.limits }` to
`openMeasurement` or `openMeasurementFile`. This preserves the original
budgets, including a tighter byte or read limit. The complete record
must contain the three fixed limits for pixels, selected channels and
embedded samples. You cannot change them. Check a received job against
your own budgets before opening its source. If you need different limits,
plan the request again.

Rebinding rechecks the input grid, calibration, resolved windows, shape and
access plan. If they change, inspect the new input and plan the request
again. A matching plan can run on different sample values. Their content
hash changes the invocation. To require the old bytes, use original
verification.

## Inspect the cost before running

WDF opening checks every stage coordinate. The default inspection reports
axis length, units, calibration evidence and coordinate range. Add
`--verbose` for up to 64 coordinates per lookup. Planning uses the acquired
descriptors without more source reads or graph execution. It reports the
selected sample bytes, estimated reads and bytes, output dimensions and
storage, tile limits and unresolved costs. A contiguous read often includes
channels between peaks. The selected bytes alone understate that cost.

| Limit in v1 | Default scope |
| --- | --- |
| `maxMetadataBytes`, `maxMetadataReads` | 16 MiB and 8,192 reads per open |
| `maxIdentityBytes` | 512 MiB per complete SHA-256 pass across all inputs |
| `maxExecutionBytes`, `maxExecutionReads` | 128 MiB and 65,536 reads during the numeric operation |
| `maxWorkingBytes` | 16 MiB of numeric kernel buffers |
| Output | 262,144 pixels, up to 7 float64 spectral products or one float32 NDVI plane, plus masks |
| Embedded subset | Up to 4,096 selected channels and 16 MiB of samples |

Pass a JSON object of positive integers to `--limits FILE` when opening or
planning. A saved job carries the chosen limits. The CLI restores them for
run and original verification. The library still enforces fixed ceilings.
Check `withSubset` before requesting samples. If it is null, embedding would
exceed a limit. A plan can allow embedding while the execution byte estimate
is unknown. Time and reader memory remain unknown.

For WDF the planner first groups neighboring spectra. If that would exceed
`maxExecutionBytes`, it tries smaller groups along the scan line. If the
span from first to last selected channel at every point still costs too
much, it reads only contiguous runs of selected channels. Every plan must
also fit the working memory and read count limits. The planner uses a
uniform group size within a tile, with a shorter final read when needed.
It can refuse a budget that would require a custom mix of group sizes.

Execution checks the full source before and after computation. It reopens
the metadata between the hashes to avoid running on stale reader state.
The observed counts separate both metadata passes, both identity passes and
numeric reads. Counts describe the ImageSource boundary. Network traffic,
OS caches, reader allocations and total process memory can differ. Result
arrays, serialized files, readback and verification copies are additional
to the kernel budget. The kernel peak includes scratch space for sample
alignment. A borrowed source view counts toward the planned maximum but
does not allocate a new kernel buffer. Each identity pass reads at most
1 MiB at a time and starts a fresh chunk at each resource boundary.

Keep the source stable. Temporary changes reversed
between hash passes can escape detection.

To measure a session, use one Node process per sample. Substitute the
compressed file above and `bruker.json` for a real scan.

```sh
node --expose-gc benchmark/scientific/run-measurement-session.ts bcf \
  tests/fixtures/scientific-containers/bcf-map.bcf examples/verified-measurements/eds.json cold
node --expose-gc benchmark/scientific/run-measurement-session.ts wdf \
  tests/fixtures/scientific-containers/raman.wdf examples/verified-measurements/raman.json warm
node --expose-gc benchmark/scientific/run-measurement-session.ts sentinel2 \
  tests/fixtures/optical/MTD_MSIL2A.xml examples/verified-measurements/ndvi.json cold
```

The script measures opening, planning and a run with the subset enabled.
To test a budget, pass the limits JSON file after `cold` or `warm`.
It waits for stable ArrayBuffer bytes after collection. The warm mode
executes once before measuring and checks that the second invocation
and numeric digest match. Peak RSS includes startup and warmup. Bundle
creation and subset verification follow the timed run. Compare
`numericSha256` with the SHA-256 of `values.npy` followed by `mask.npy`
from the independently verified result.

## Understand a result directory

| File | Meaning |
| --- | --- |
| `project.json` | [Analysis Project v1](contracts/analysis-project-v1.md), rectangle, graph, strong source references, pinned provider and invocation hashes |
| `measurement.json` | Companion v1 with the job, selected channels, calibration, units, tolerances, observed reads, implementation versions and payload lengths and SHA-256 digests |
| `summary.json` | Valid and invalid counts and finite range of each product |
| `values.npy`, `mask.npy` | Row-major NumPy v1 arrays in product, Y, X order. Big-endian float64 for spectra or float32 for NDVI, with a uint8 mask. A mask of 0 accompanies NaN and 1 accompanies a finite value |
| `samples.npy` | Optional native samples in Y, X, selected-channel order. A shared channel appears once. Sentinel-2 stores uint16 red and NIR pairs |
| `classes.npy` | Only with a screened NDVI subset. Native uint8 SCL cells on their 20 m grid, in Y, X order |
| `preview.bmp` | A linear grayscale preview of the last product. Invalid pixels are magenta. A constant valid plane is gray |
| `complete.json` | Length and SHA-256 of the manifest, saved last |

The Node writer creates a new directory exclusively. It reads back the
files before writing the completion marker. Cancellation removes the files
owned by this write. A crash can leave an incomplete directory, which the
verifier rejects. Choose a fresh destination. The output can contain
sensitive measurement data even though names, URLs and unrelated metadata
are omitted.

| Verification mode | What a pass establishes |
| --- | --- |
| `integrity` | Files, lengths, digests, project bindings, selection, array layout, masks, summary and preview agree within this bundle |
| `subset` | The recorded sample subset reproduces every product and validity flag with zero tolerance |
| `original` | The supplied input matches the saved content identities and live execution reproduces the numbers, masks, project and any embedded samples |

A local digest does not authenticate the producer. Subset replay cannot
establish whether channels were omitted from the acquisition. Use the
original or an external trusted record to check that. A changed SCL code
can give the same exclusion decision. Original verification compares those
cells too and reports the first difference in 20 m coordinates.

Original verification checks the bytes supplied by the bound
`ImageSource`. A range client can satisfy both passes from cached pages
without contacting the server. To check a URL again, open a fresh
`HttpRangeSource` from `purejsimage/sources/http-range` and bind a new
measurement session. Reopen the companion sources too. Keep the remote
objects stable throughout the run.

## Repeat on StreamLine with an independent reader

Use the matching [corpus checkout](https://github.com/PureJsImage/PureJsImage-corpus)
and its [pinned oracle environment](https://github.com/PureJsImage/PureJsImage-corpus/blob/main/docs/ORACLES.md).
The WDF stays external. Sync it once according to the case rights. The
remaining commands use local files.

```sh
corpus=../PureJsImage-corpus
case_id=scientific/wdf/renishaw-renishaw-test-streamline-wdf
(cd "$corpus" && npm run corpus -- sync --case "$case_id")
input="$corpus/.cache/materialized/$case_id/renishaw_test_streamline.wdf"
demo=$(mktemp -d)
cli=dist/analysis/measurements/cli.js
node "$cli" plan --reader wdf --input "$input" \
  --request examples/verified-measurements/streamline.json > "$demo/job.json"
node "$cli" run --reader wdf --input "$input" --plan "$demo/job.json" \
  --output "$demo/result" --embed-subset
"$corpus/.cache/oracles/bin/python" -B "$corpus/oracles/verify_measurement.py" "$demo/result"
"$corpus/.cache/oracles/bin/python" -B "$corpus/oracles/verify_measurement.py" "$demo/result" --source "$input"
```

The independent script reads 114 samples and compares all 42 values and
42 flags. With the source it also checks the SHA-256, reconstructs storage
order from stage positions, checks the map grid and selects channels from the
full signal axis. The first ratio is 1.2346272274741779. The
[verification record](verified-scientific-measurements.md#wdf-execution)
includes observed costs and the companion revision.

To cap execution at the exact 456 bytes of float32 samples, allow 24
reads for this crop. The default groups the same work into three reads
and transfers 7,728 logical bytes. The two passes to identify the original
file cost another 3,689,873 bytes each at either setting.

```sh
printf '%s\n' '{"maxExecutionBytes":456,"maxExecutionReads":24}' > "$demo/limits.json"
node "$cli" plan --reader wdf --input "$input" --limits "$demo/limits.json" \
  --request examples/verified-measurements/streamline.json > "$demo/tight.json"
node "$cli" run --reader wdf --input "$input" --plan "$demo/tight.json" \
  --output "$demo/tight" --embed-subset
for name in samples.npy values.npy mask.npy preview.bmp
do
  cmp "$demo/result/$name" "$demo/tight/$name"
done
```

Fewer bytes can mean slower execution. The
[full-map comparison](verified-scientific-measurements.md#fitting-wdf-reads-to-a-byte-limit)
shows how time and memory varied across five limits.
