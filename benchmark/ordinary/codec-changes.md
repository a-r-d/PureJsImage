# Dithered PNG, Zstandard and lossless WebP

[Individual timings, hashes and byte counts](../results/public/codec-changes.json) ·
[Charts](https://purejsimage.com/performance/#codec-changes)

On December 13, 2026, we compared PureJsImage [5331995d](https://github.com/PureJsImage/PureJsImage/commit/5331995d)
and [24e715a3](https://github.com/PureJsImage/PureJsImage/commit/24e715a3) on the same Intel Core i7-10700
running Linux x64 and Node 24.16.0. Both ran JavaScript. These tests isolate operations
that the [resize comparisons](../README.md) skip.

| Operation | Inputs | Before | After |
| --- | ---: | ---: | ---: |
| Encode 256-color PNG and APNG with dithering | 7 | 2,612.0 ms | 854.1 ms |
| Decode Zstd with content checksums | 3 | 152.1 ms | 23.5 ms |
| Decode Zstd without content checksums | 3 | 64.4 ms | 20.5 ms |
| Encode lossless WebP at effort 4 | 17 | 8,733.6 ms | 6,892.4 ms |

Each time is the sum of the median warm times for the same inputs. Large images
can account for most of the difference. These totals describe this set of files.
They don't predict the speed of a whole upload or scientific viewer.

## What changed

- **Indexed PNG.** The [palette search](../png/dither.md) skips colors that
  can't be the nearest match. We ran five image crops, a 1024 × 1024 gradient
  and a four-frame APNG with 256 colors and full dithering. The gradient went
  from 1,184 to 290 ms. Crop 5052 took about 7.3 ms on both revisions.
  The driver checks for identical output files on every run. It rotates the
  order of the two revisions and an extra control that checks green first.
  We report six warm rounds for the two revisions after one warmup.
- **Zstandard.** The [decoder changes](../decompression/README.md) speed up
  decompression and checksum verification. Node compressed three RGB buffers
  at level 3, once with and once without the content checksum. The inputs were
  a Hubble galaxy, the WebCodecs JPEG and crop 1009. The timer covers decoding
  one Zstd frame. We compared every decoded byte with the source after stopping
  the timer. We alternated the order for three warmups and nine measured pairs.
- **Lossless WebP.** The [match selector](../webp/lossless.md) starts at effort 4.
  We tested eight graphics and nine more images at that setting, with one warmup
  and three measured rounds per input. The driver reverses encoder order between
  rounds, checks for deterministic files and compares decoded RGBA bytes with
  the source using Sharp and PureJsImage. Sixteen files were smaller and one had the
  same size. Total size fell 5.6%, from 6,089,944 to 5,749,442 bytes.

## Reproduce

Check out `24e715a3` for the library and fixtures. The [RGB runner](../decompression/rgb.ts)
was added with this report, so save a copy of it at the same path in that checkout.
Install the locked development dependencies, prepare the fixtures and install
`jq` for assembling the report. Run these commands from the project root.
The control edit affects only a temporary copy.

```sh
set -eu
npm ci
npm run fixtures:prepare
d=$(mktemp -d)
mkdir "$d/base"
git archive 5331995db2e72d8acbd88aca24f90932ff7918a5 src package.json | tar -xC "$d/base"
cp -r "$d/base" "$d/green"
sed -i '/    const error = 0.299/i\    if (0.587 * dg * dg >= best) continue' "$d/green/src/codecs/png-quantize.ts"
node benchmark/decompression/rgb.ts "$d/base" > "$d/zstd.jsonl"
ROUNDS=6 node benchmark/png/dither.ts "$d/base" "$d/green" 6 1009,1030,1221,5034,5052,gradient,apng > "$d/dither.jsonl"
for set in graphics holdout; do
  EFFORTS=4 ROUNDS=3 node benchmark/webp/lossless.ts "$d/base" "$set" > "$d/lossless-$set.jsonl"
done
```

Keep the raw logs in `$d`. To collect the warm measurements, run this in the
same shell. Adjust the revisions and date if you measure another checkout.

```sh
jq -n --slurpfile png "$d/dither.jsonl" --slurpfile zstd "$d/zstd.jsonl" \
  --slurpfile graphics "$d/lossless-graphics.jsonl" --slurpfile holdout "$d/lossless-holdout.jsonl" '
  {
    baseline: "5331995d", current: "24e715a3", date: (now | strftime("%Y-%m-%d")),
    png: ($png | map(select(.round >= 0)) | group_by(.name) | map({
      input: .[0].name, pixels: .[0].pixels, bytes: .[0].bytes, sha256: .[0].sha256,
      baseMs: map(select(.index == 0).ms), currentMs: map(select(.index == 2).ms)
    })),
    zstd: $zstd,
    webp: (($graphics + $holdout) | map(select(.round >= 0)) | group_by(.fixture) | map({
      input: .[0].fixture, inputHash: .[0].inputHash,
      baseBytes: map(select(.name == "base"))[0].bytes,
      currentBytes: map(select(.name == "current"))[0].bytes,
      baseMs: map(select(.name == "base").ms), currentMs: map(select(.name == "current").ms)
    }))
  }' > "$d/codec-changes.json"
```
