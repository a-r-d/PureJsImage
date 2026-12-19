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
