# Measurement bundle v1 compatibility

These six complete directories came from the compiled CLI at
[`7568de05`](https://github.com/PureJsImage/PureJsImage/commit/7568de0516a6aea3c62fe2a7ca95f5566934bad6)
on Node 26.15.0. This was an unreleased checkout. The old files record
`0.27.0` and `purejsimage-measurements-v1`, which alone cannot identify the
commit. All inputs are [synthetic instrument maps](../scientific-containers/README.md)
or [synthetic optical grids](../../../docs/geo-optical.md). The project
[MIT license](../../../LICENSE) covers these test files.

Keep the original bytes, including the JSON whitespace, unchanged.
[The regression test](../../measurement-golden.test.ts) pins each completion
receipt and checks every file through the public API. Integrity and original
verification pass on all six directories. Subset replay requires the embedded
variant.

| Name | Native selection | Expected output |
| --- | --- | --- |
| raman | 2 × 2 × 4 float32 counts | Four ratios of 3 |
| eds | 2 × 3 × 4 uint32 counts | Six valid ratios between −0.075 and 0.6 |
| ndvi | 3 × 5 red and near-infrared pixels, six classification cells | Four valid values and eleven masked cells |

## Which checks are possible?

The verifier reports the saved `producer` and the installed `verifier`
separately. Read `checks` for the checks that ran. A `null` comparison
means it did not run. The `replay` fields describe what this verifier can
run and give a reason when numerical replay is incompatible.

| Saved data | Integrity | Subset | Original |
| --- | --- | --- | --- |
| Understood v1 job, same numerical contract, different package or source build | Check | Recompute | Recompute from matching input |
| No embedded samples | Check | Unavailable | Recompute from matching input |
| Unavailable provider, version, required build or numerical implementation | Check | Unavailable | Unavailable |
| Unknown schema, reader or operation version | Reject | Reject | Reject |
| Missing or conflicting provider pin, inconsistent producer, changed digest or invalid contents | Reject | Reject | Reject |
| Different original input, intact bundle | Check | Recompute if embedded | Reject |

Integrity checks the receipt, file list, lengths and digests. It also
reconstructs the project, recipe, calibration, selection, budgets, array
shapes and types, mask, summary and preview. This cannot prove who produced
the files or establish the identity of an input you did not supply.

Replay recognizes the v1 `peak-ratio` and `ndvi` operations, reader version
`1.0.0`, the pinned `purejsimage.measurements.reference` provider at
version `1` and numerical implementation `1.0.0`. An explicit provider build
pin must also match this verifier. The independent NumPy checker in
`PureJsImage-corpus/oracles/verify_measurement.py` requires embedded samples
and declines build-specific JavaScript pins. Neither check rewrites a file.
There is no automatic migration.

## How this development build identifies itself

The package version comes from `package.json`. The development fingerprint
starts with `purejsimage-measurements-dev-sha256-` and identifies the portable
measurement sources. It excludes its generated module and the Node CLI.
It is independent of checkout location and line endings. The source, compiled
modules and packaged browser and Node entries share the generated values.

After a change to the portable measurement code or package version, run
`npm run measurement:build-id` and commit the updated module.
`npm run measurement:build-id:check` detects stale metadata without updating it.
Run `npm test -- tests/measurement-golden.test.ts tests/measurement-bundle.test.ts`
to exercise the compatibility matrix.

## Reproduce the original files

To reproduce the bytes, use a separate checkout of the commit above with
`npm ci` and `npm run build`. Run from its root, with a new destination.

```sh
set -eu
cli=dist/analysis/measurements/cli.js
out=$(mktemp -d)
save_case() {
  name="$1"
  reader="$2"
  input="tests/fixtures/$3"
  node "$cli" plan --reader "$reader" --input "$input" \
    --request "examples/verified-measurements/$name.json" > "$out/$name-plan.json"
  node "$cli" run --reader "$reader" --input "$input" \
    --plan "$out/$name-plan.json" --output "$out/$name-reference"
  node "$cli" run --reader "$reader" --input "$input" \
    --plan "$out/$name-plan.json" --output "$out/$name-embedded" --embed-subset
}
save_case raman wdf scientific-containers/raman.wdf
save_case eds bcf scientific-containers/bcf-map.bcf
save_case ndvi sentinel2 optical/MTD_MSIL2A.xml
sha256sum "$out"/*/complete.json
```
