# Reproduce the decode measurements

Use the repository root and Node 24.22.3 on Linux. The timings use the TypeScript sources, the default Node zlib adapter, and explicit PNG and JPEG registration. There are no accelerators. [run.ts](run.ts) requires clean Git checkouts and checks the SHA-256 of each encoded input against [inputs.csv](data/inputs.csv). A mismatch stops the run.

## Charts, cameras, web screenshots, icons and color stress cases

This subset runs without the research archive. Install the repository development dependencies first. The camera files come from the project's [corpus](../corpus). They are the original Canon EOS-1D, Panasonic DMC-ZS5 and Canon EOS Rebel T7 JPEGs. The commands below fetch three [Playwright screenshots](https://github.com/microsoft/playwright/tree/dcbcc870499b8c4f05da35d9a52cc9c930cc5b7a/docs/src/images) and eight 72 px [Twemoji icons](https://github.com/twitter/twemoji/tree/v14.0.2/assets/72x72) by Twitter and contributors. Neither collection was in the lab. The images stay outside Git. [extra.ts](extra.ts) uses Sharp 0.35.5 to create the synthetic dark, tiny and Display P3 inputs in each format.

```bash
d=benchmark/jpeg-png-decode
tmp=$(mktemp -d)
inputs=$tmp/inputs
git clone -q -n . "$tmp/base"
git clone -q -n . "$tmp/final"
git -C "$tmp/base" checkout --detach 718e5b98d37abd3050246a9d3c5333a2a22bf05d
git -C "$tmp/final" checkout --detach c14ef7ad9038e0343495ab663ee0533839999d3c
npm run fixtures:prepare -- portrait-2400x3000 tundra-4000x3000 old-faithful-6000x4000
node "$d/extra.ts" "$inputs"
screens=https://raw.githubusercontent.com/microsoft/playwright/dcbcc870499b8c4f05da35d9a52cc9c930cc5b7a/docs/src/images
icons=https://raw.githubusercontent.com/twitter/twemoji/v14.0.2/assets/72x72
for name in release-notes-1.59-dashboard speedboard timeline; do
  curl -fsS "$screens/$name.png" -o "$inputs/$name.png"
done
for name in 1f680 1f986 1f30d 1f4f8 1f642 1f4ca 1f9ea 1f4bb; do
  curl -fsS "$icons/$name.png" -o "$inputs/$name.png"
done
awk -F, '$1=="png-icons" || $1=="png-web" {print $3 "  " $2}' "$d/data/inputs.csv" | (cd "$inputs" && sha256sum -c -)
cp benchmark/decompression/{blosc,checksum,decode,period}.png "$inputs/"
for order in forward reverse; do
  taskset -c 0 node "$d/run.ts" "$inputs" png-chart,png-web,png-icons,jpg-camera,jpg-tiny,png-tiny,jpg-dark,png-dark,jpg-p3,png-p3 "$order" "$tmp/base" "$tmp/final" > "$tmp/subset-$order.csv"
done
```

Use CPUs available to your process. This subset has a different warmup history from the mixed run. The four charts alone use the `png-chart` selector.

## All 138 files

The other 114 files use the external `jpeg-png-lab.zip` fixture recipes. In a fresh extraction of that archive, run the following with Python 3.12, Pillow 13.0.0 (LittleCMS 2.19), scikit-learn 1.8.0 and NumPy. Keep the archive and its scripts outside this checkout. The generator only needs the pinned repository and the two photographs from scikit-learn.

```bash
git clone https://github.com/PureJsImage/PureJsImage.git repo
git -C repo checkout --detach 6422ac416754c2409afefce3df446355af675556
python3 corpus.py
python3 expand.py
```

The pinned lab commit and `718e5b98` have the same `src` tree. The lab files include six development sources (workbench, artwork, viewer, China, flower, galaxy), nine held-out sources (tissue, logo, HDR, Zarr, STEM, slide, explorer, nebula and plot) and three 256 px top-left crops of the IM26 center images. The derivatives reuse these pictures.

- Baseline transcodes of PNGs use RGB, quality 88 and 4:2:0. The three crops use quality 92. Existing JPEG files retain their original bytes. The progressive and 4:4:4 derivatives use quality 86 and 95 respectively.
- The eight-image layout series reuses workbench, viewer, China, flower, HDR, Zarr, slide and nebula. Pillow produces grayscale, alpha from luminance, 256 indexed colors and a `tRNS` ramp. A separate eight-image series uses 64 colors with 8-bit indices and a shortened PLTE.
- The two tagged development photographs retain their profiles. The other original tagged files are `whole-slide-viewer-showcase.jpg` and `paired-base.jpg`. The added-profile series reuses the ten RGB sources, alternating an sRGB profile from `china.jpg` and a generated LittleCMS profile with creation time fixed to 2026-12-13 00:00:00. The lab inserts APP2 or iCCP into clean inputs.

Back in the project, set `lab` to that extraction directory. Use the same `tmp`, `inputs` and `d` as above. Each command starts a fresh process. `verify.ts` compares the actual matrix implementations on the two profiles and checks encoded PNGs. Level 5 avoids the short-write batching at level 6. For level 6 it also checks the complete concatenated IDAT payload and all other chunks.

```bash
cp "$lab"/inputs/*.{jpg,png,icc} "$inputs/"
node "$d/verify.ts" "$inputs" "$tmp/base" "$tmp/final"
for order in forward reverse; do
  taskset -c 0 node "$d/run.ts" "$inputs" all "$order" "$tmp/base" "$tmp/final" > "$tmp/mixed-$order.csv"
  taskset -c 2 node "$d/run.ts" "$inputs" png-rgba,png-icons,png-alpha,png-web,jpg-444,jpg-tiny,png-tiny,jpg-p3,png-p3,jpg-dark,png-dark "$order" "$tmp/base" "$tmp/final" > "$tmp/repeat-$order.csv"
  for group in png-chart png-rgb jpg-hold; do
    taskset -c 2 node "$d/run.ts" "$inputs" "$group" "$order" "$tmp/base" "$tmp/final" > "$tmp/$group-$order.csv"
  done
done
for i in 1 2 3 4 5; do
  revisions='base final'
  if [ $((i % 2)) = 0 ]; then revisions='final base'; fi
  for file in decode.png logo.png logo-lino.jpg; do
    for rev in $revisions; do
      taskset -c 2 node --expose-gc "$d/run.ts" "$inputs" "$file" cold "$tmp/$rev"
    done
  done
done | awk 'NR==1 || !/^group,/' > "$tmp/cold.csv"
```

## Controls

The palette-only revision is `df1ae204126dafa70ef8ebe7aa63a602acd65e99`. Make three clean, detached copies in `$tmp/single`, `$tmp/bytes` and `$tmp/words`. Change only [png-decode.ts lines 429–448](https://github.com/PureJsImage/PureJsImage/blob/df1ae204126dafa70ef8ebe7aa63a602acd65e99/src/codecs/png-decode.ts#L429-L448).

- Delete lines 429–448 for `single`. This leaves the checked scalar loop with one 16-bit and one 8-bit store per RGB pixel.
- For `bytes` replace lines 444–446 with twelve `dest.setUint8` calls. For each word `a` through `d` write its low byte, the word shifted right by 8, then by 16, at consecutive offsets 0 through 11. Keep the four lookups and validation unchanged.
- Leave `words` unchanged. Commit the edits only in the two temporary checkouts. The local control IDs in the CSV identify these experiments. They are not project branches.

```bash
for order in forward reverse; do
  taskset -c 2 node "$d/run.ts" "$inputs" png-chart,png-indexed,png-short "$order" \
    "$tmp/base" "$tmp/single" "$tmp/bytes" "$tmp/words" > "$tmp/packing-$order.csv"
done
node "$d/figures.ts"
```

The last command regenerates the SVGs and prints group times and throughput from the **checked-in** CSVs. The reruns above keep new results in `$tmp`. Substitute local revision IDs in `figures.ts` if plotting new controls.

[components.csv](data/components.csv) contains separate, lower-level experiments against `6422ac41`. From the external lab run `python3 setup.py` once to apply each control to a fresh source copy. For `integer` use the fixed variant with the original `while (x < endX)` loop restored. For `peel` replace only that loop in the original with the fixed variant's edge and pair loops. These runs assemble the decoder's released blocks into one output and check its SHA-256 after timing. They use the same input hashes as the public measurements.

```bash
KIND=jpg GROUP='hold|progressive|444' WARM=3 ROUNDS=8 taskset -c 2 node bench.mjs repo integer peel fixed
KIND=png GROUP='hold|alpha|gray' WARM=3 ROUNDS=6 taskset -c 2 node bench.mjs repo copy rows
```
