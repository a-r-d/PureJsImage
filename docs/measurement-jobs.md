# Run and verify a measurement job

Use `purejsimage/analysis/measurements` to select a calibrated region, save
the job as JSON and run it again on another machine. A separate Node adapter
opens files and saves results. Both entry points are provisional. Nothing is
registered by the root package.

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
  --request examples/verified-measurements/eds.json > "$demo/job.json"
node "$cli" run --reader bcf --input "$input" --plan "$demo/job.json" \
  --output "$demo/result" --embed-subset
node "$cli" verify --bundle "$demo/result" --mode subset
node "$cli" verify --bundle "$demo/result" --mode original --reader bcf --input "$input"
```

At (0, 0) the corrected counts are 7 − 1 and 10 − 0. Their ratio is 0.6.
At (2, 1) they are 3 − 6 and 60 − 70,000. Negative differences remain
valid. These windows demonstrate arithmetic without identifying elements.

The reader loads complete SFS members and indexes the packed records during
opening. It checks the map dimensions and event counts before accepting a
spatial operation. The per-member limit is 16 MiB both before and after
decompression. The source budget applies to the bytes requested from the
file. During planning the session retains the descriptor and drops its
reference to the packed map. The run scans the member again and decodes
the events for each selected channel from memory. This accounts for the
zero additional source reads during calculation.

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

## Select in a browser and replay in Node

The [portable example](../examples/verified-measurements/index.ts) takes the
reader name (`wdf` or `bcf`), a local File, an untrusted JSON selection and
an optional AbortSignal. It
validates the request, opens an explicit reader, plans the job and runs it.
It returns the JSON job and a map of files suitable for saving. The example
opts into embedding to demonstrate subset verification. To share only the
selection, save `jobJson` and pass that file to `run --plan`. The recipient
supplies the source. The job contains no local locator.

In TypeScript, use `openMeasurement` with an explicit ImageSource, or
`openMeasurementFile` from `purejsimage/analysis/measurements/node`.
Use `session.inspection` for available operations and reasons for a refusal.
Call `session.plan(request)` after inspection. Call `session.run(job)` for
numbers or pass `{ embedSubset: true }` as the second argument to keep samples.
Use `createMeasurementBundle(result)` and save its files with
`writeMeasurementDirectory`. Reopen with `readMeasurementDirectory` and call
`verifyMeasurement` with an explicit mode. Close the session in a finally
block. The caller owns the source.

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
| `maxWorkingBytes` | 16 MiB of spectral kernel buffers |
| Output | 262,144 pixels, up to 7 float64 products and masks |
| Embedded subset | Up to 4,096 selected channels and 16 MiB of samples |

Pass a JSON object of positive integers to `--limits FILE` when opening or
planning. A saved job carries the chosen limits. The CLI restores them for
run and original verification. The library still enforces fixed ceilings.
Check `withSubset` before requesting samples. A null estimate for this option
means the extra storage cannot fit. Time and reader memory remain unknown.

Execution checks the full source before and after computation. It reopens
the metadata between the hashes to avoid running on stale reader state.
The observed counts separate both metadata passes, both identity passes and
numeric reads. Counts describe the ImageSource boundary. Network traffic,
OS caches, reader allocations and total process memory can differ. Result
arrays, serialized files, readback and verification copies are additional
to the kernel budget. Keep the source stable. Temporary changes reversed
between hash passes can escape detection.

To measure a session, use one Node process per sample. Substitute the
compressed file above and `bruker.json` for a real scan.

```sh
node --expose-gc benchmark/scientific/run-measurement-session.ts bcf \
  tests/fixtures/scientific-containers/bcf-map.bcf examples/verified-measurements/eds.json cold
node --expose-gc benchmark/scientific/run-measurement-session.ts wdf \
  tests/fixtures/scientific-containers/raman.wdf examples/verified-measurements/raman.json warm
```

The script measures opening, planning and a run with the subset enabled.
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
| `values.npy`, `mask.npy` | Row-major NumPy v1 arrays in product, Y, X order. Big-endian float64 and uint8. A mask of 0 accompanies NaN and 1 accompanies a finite value |
| `samples.npy` | Optional native samples in Y, X, selected-channel order. A shared channel appears once |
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
| `subset` | The recorded sample subset reproduces all seven products and validity flags with zero tolerance |
| `original` | The supplied input matches the saved content identities and live execution reproduces the numbers, masks, project and any embedded samples |

A local digest does not authenticate the producer. Subset replay cannot
establish whether channels were omitted from the acquisition. Use the
original or an external trusted record to check that.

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
