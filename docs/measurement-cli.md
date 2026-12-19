# PureJsImage CLI for scientific measurements

## Quick Answer

The unreleased `purejsimage` command inspects a local acquisition, plans a
measurement and saves a result you can verify in another process. Install
the tarball from this branch. The published npm package at 0.27.0 does
not include this command.

## Install from a local tarball

Use Node.js 26 and npm to build this branch in a clean checkout.
These commands use a POSIX shell. They create a new directory outside the
checkout and copy two small files into it.

```sh
npm ci
npm run build
work=$(mktemp -d)
npm pack --offline --ignore-scripts --pack-destination "$work"
cp tests/fixtures/scientific-containers/raman.wdf "$work"
cp examples/verified-measurements/raman.json "$work"
cd "$work"
```

If you already have the local tarball, put it in an empty directory with
[raman.wdf](/measurements/v1/raman.wdf) and
[raman.json](/measurements/v1/raman.json). Start here in that directory.
The branch still uses the same version number as the release. Keep the
local tarball separate from registry downloads.

```sh
printf '%s\n' '{"private":true,"type":"module"}' > package.json
npm install --offline --ignore-scripts --no-audit --no-fund ./purejsimage-0.27.0.tgz
npm exec --offline --yes=false -- purejsimage --help
```

The installed command runs on Node.js 22, 24 and 26. These examples
disable registry downloads. In the checkout you can also use
`npm run --silent measure -- --help` for the source or
`node dist/analysis/measurements/cli.js --help` after a build.

## Run the Raman example

Open the 920-byte map and read the `operations` list. Look for
`peak-ratio` with `available` set to `true`. The plan selects a 2 × 2
region and seven output planes. Keep the JSON plan unchanged.

```sh
npm exec --offline --yes=false -- purejsimage inspect --reader wdf --input raman.wdf
npm exec --offline --yes=false -- purejsimage plan --reader wdf --input raman.wdf \
  --request raman.json > job.json
npm exec --offline --yes=false -- purejsimage run --reader wdf --input raman.wdf \
  --plan job.json --output "Raman result" --embed-subset
```

Check the last product in `Raman result/summary.json`. All four ratios
are 3. At pixel (1, 0), the corrected peaks are 12 + 22 − 2 × 2 = 30
and 32 − 22 = 10. Divide 30 by 10. Try different windows in the
[Raman map](/scientific/raman/).

## Verify a result

Each command should return `verified` set to `true`. For a downloaded
ZIP, extract it first. Point `--bundle` at the directory containing
`complete.json`, without adding other files to it.

```sh
npm exec --offline --yes=false -- purejsimage verify --bundle "Raman result" --mode integrity
npm exec --offline --yes=false -- purejsimage verify --bundle "Raman result" --mode subset
npm exec --offline --yes=false -- purejsimage verify --bundle "Raman result" \
  --mode original --reader wdf --input raman.wdf
```

| Mode | What a pass checks |
| --- | --- |
| `integrity` | The saved files, hashes, project, selection, arrays, masks, summary and preview agree. It does not rerun the measurement. |
| `subset` | The embedded samples reproduce the numbers and masks. Include `--embed-subset` at run time to enable this check. |
| `original` | The input and relevant companions match the saved identities. A new run reproduces the recorded results. |

An integrity check cannot authenticate the producer. Replay requires
compatible operation semantics and the recorded provider. An unknown
schema or unavailable replay returns an error. Keep the original bundle
intact. See [Verify a measurement bundle](/scientific/reproducibility/)
for an independent calculation.

## Commands and flags

Use `purejsimage COMMAND --help` for examples. A source requires
`--reader wdf`, `--reader bcf`, `--reader envi` or `--reader sentinel2` and
`--input FILE`. The command never guesses the reader from an extension.
Quote paths with spaces. Relative paths start in the current directory.

| Command | Arguments and output |
| --- | --- |
| `inspect` | Supply the source. Check datasets, axes, units, missing companions and raw reads. Add `--verbose` for up to 64 coordinates per lookup. |
| `plan` | Supply the source and `--request FILE`. Redirect stdout to a JSON file. Check selected indices, units, `costs` and `withSubset` before running. |
| `run` | Supply the source, `--plan FILE` and `--output NEW_DIRECTORY`. Create the parent directory first. The default omits native samples. Add `--embed-subset` only if you can share those samples. |
| `verify` | Supply `--bundle DIRECTORY` and `--mode integrity`, `subset` or `original`. Only `original` takes a source. |

## Request files

Use UTF-8 JSON with `schemaVersion` set to 1. The `roi` object contains
zero-based pixel indices `x`, `y` and positive integer `width`, `height`.
Choose the dataset, axis and unit reported by `inspect`.

- [Raman](/measurements/v1/raman.json), [EDS](/measurements/v1/eds.json) and
  [ENVI](/measurements/v1/envi.json) requests use `operation` set to
  `peak-ratio`, a `datasetId`, `spectralAxis` and `unit`. Each of
  `peakA`, `backgroundA`, `peakB` and `backgroundB` has inclusive
  `from` and `to` channel centers. If calibration is missing, use raw
  channel indices through the scientific reader. A stored
  [BCF spectrum](/scientific/eds/) cannot replace a missing spatial map.
  For [ENVI](/scientific/measurements/#envi), pass the `.hdr` beside one
  matching binary. Use `raster`, `channel` and `nm` for a calibrated
  uncompressed 16-bit Standard cube.
- [NDVI request](/measurements/v1/ndvi.json) uses `operation` set to
  `ndvi`, `datasetId` set to `B04` and a boolean `maskClouds`. Open
  `MTD_MSIL2A.xml` in a Sentinel-2 Level-2A SAFE product. Keep tile
  metadata, B04 and B08 in their original relative locations. Cloud
  screening also needs the SCL band. Check `missingCompanions` and
  restore missing files before planning.

## Set a read budget

Supply `--limits FILE` with positive integers. Unspecified fields take
their defaults. Run and original verification restore the saved limits.
To change them, make a new plan. This example deliberately refuses the
Raman request with `LIMIT_EXCEEDED` and exit status 1.

```sh
printf '%s\n' '{"maxExecutionBytes":1}' > tiny.json
npm exec --offline --yes=false -- purejsimage plan --reader wdf --input raman.wdf \
  --request raman.json --limits tiny.json 2> diagnostic.json
cat diagnostic.json
```

Use `2>` for the diagnostic. Redirecting stdout with `>` would leave an
empty file when planning fails. When scripting, check the command's exit
status before reading the plan.

| Limit | Default | Maximum |
| --- | ---: | ---: |
| `maxMetadataBytes` per open | 16 MiB | 128 MiB |
| `maxMetadataReads` per open | 8,192 | 65,536 |
| `maxIdentityBytes` per complete pass | 512 MiB | 4 GiB |
| `maxExecutionBytes` for numerical reads | 128 MiB | 1 GiB |
| `maxExecutionReads` | 65,536 | 1,048,576 |
| `maxWorkingBytes` for the numeric kernel | 16 MiB | 128 MiB |

Use byte counts in JSON. The fixed limits are 262,144 pixels, 4,096
selected channels and 16 MiB of embedded samples. A null `withSubset`
means embedding exceeds a budget.

The Raman run reads 844 bytes of metadata, hashes 920 bytes, rechecks
844 bytes of metadata, reads 64 bytes for the calculation and hashes
920 bytes again. That totals 3,592 logical bytes in 38 reads. Compare
`costs.logical.total` with `costs.logical.execution` and inspect
`costs.output.bundleBytes` separately. Kernel buffers exclude reader
allocations, result files and process overhead. Physical transfer and
process memory are unknown when their fields are null.

## Errors and cancellation

Success writes one JSON document with `schemaVersion` 1 to stdout and
exits 0. An input, budget, compatibility or I/O error writes a JSON
diagnostic to stderr and exits 1. Read `error.code` and `error.message`.
A completed comparison that differs also exits 1. Its stdout contains
`verified: false` and `firstDifference`.

Ctrl+C or SIGTERM asks the command to cancel. A handled cancellation
reports `ABORTED` and exits 130. A hard stop can leave an incomplete
directory. Inspect the original files and retry in a fresh destination.
