# JPEG XL lossy transform selection

The optimized encoder cut median paired elapsed time by 13.5% on the three 768×256 photographic crops and 20.1% on the 256×256 crops. At 4.2 and 6.1 MP the measured reductions were 10.9% and 23.2%. Each of the two largest rows has just two pairs from one photo. Treat these as observations on a shared machine. The gains vary with content, warmup and runtime.

## End-to-end public encoding

The control is PureJsImage `39d866bd` on main. The seven commits since the research base `f3da6f95` did not change the JPEG XL encoder. The candidate is `988fb996`. This comparison uses the public JavaScript encoder, 8-bit sRGB, effort 7, distance 3, a raw codestream and a memory sink. The timer covers creating the sink and encoder, writing the RGB image, finishing and collecting the output. It excludes fixture preparation, module loading, comparison and hashing.

All times are milliseconds. Each cell with an arrow gives the two separate medians, control first. A saving is the median of `100 × (1 − candidate / control)` within pairs matched by image and round. Thus a saving need not equal the ratio of the two medians. CPU measures the calling thread. Throughput divides megapixels by median wall time in seconds.

| Input | Pairs | Wall | Wall saving | CPU | CPU saving | MP/s | Faster pairs |
|---|---:|---:|---:|---:|---:|---:|---:|
| 256×256 | 18 | 232 → 185 | 20.1% | 196 → 147 | 24.8% | 0.282 → 0.355 | 14 |
| 768×256 | 18 | 1,729 → 1,464 | 13.5% | 988 → 844 | 14.1% | 0.114 → 0.134 | 15 |
| 512×512 | 4 | 1,942 → 2,148 | −4.2% | 1,005 → 1,014 | 2.9% | 0.135 → 0.122 | 2 |
| 1024×1024 | 4 | 3,334 → 3,038 | 7.5% | 2,627 → 2,255 | 12.4% | 0.315 → 0.345 | 3 |
| 2048×2048 | 2 | 17,579 → 15,675 | 10.9% | 15,894 → 12,629 | 20.6% | 0.239 → 0.268 | 2 |
| 2725×2225 | 2 | 24,860 → 19,045 | 23.2% | 21,141 → 15,570 | 26.2% | 0.244 → 0.318 | 2 |

The first two rows use center crops of the three checked-in IM26 photos 1009, 1030 and 1221. The other rows use center crops and the full resolution of Flickr photo 2569067123 from Sharp's test fixtures. No resizing. Each process rotated the first encoder every round. The IM26 comparison used three warmups per photo and size. The larger-photo comparison used one warmup per size. A separate repeat used four warmups at 512×512.

The 512×512 repeat was faster in seven of ten warmed pairs. Median wall time was 2,035 → 1,878 ms (8.1% paired saving), CPU was 1,198 → 1,083 ms (11.8%) and throughput was 0.129 → 0.140 MP/s. The opposite direction of the two measurements makes the gain at this size uncertain.

For cold encoding, eight fresh Node processes ran photo 1009 at 768×256 in alternating pairs. The candidate won two of four. Median wall time was 3,782 → 3,689 ms (0.7% paired saving), and CPU was 1,524 → 1,512 ms (2.7%). Process peak RSS medians were 130.8 → 127.3 MiB. Each process included one source snapshot. The data do not establish a cold speedup.

In headless Chromium 156.0.8078.79, photo 1009 at 768×256 took 1,097 → 918 ms after three warmups. The median paired saving was 24.8% across six rounds, with five wins. Both browser builds produced identical 27,891-byte streams. The browser result is a single-image check.

The isolated warm comparison used four fresh processes per version, with three warmups, two explicit collections and three timed rounds on 1009 at 768×256. Median wall time fell from 1,931 to 1,612 ms (14.4% paired saving, eight wins in twelve pairs), and CPU from 1,028 to 859 ms (17.5%). Rounds within one process are correlated. Absolute process peak RSS, including warmup, was 171.0 → 172.9 MiB. After collection, median external memory was 14.8 → 16.0 MiB, including 1.9 → 3.0 MiB in ArrayBuffers. These readings varied across processes. The RSS figures use the process high-water mark throughout, without subtracting a warmup baseline.

## Bytes and memory

| Input | Output bytes (median) | Peak managed bytes (median) |
|---|---:|---:|
| 256×256 | 11,370 | 761,347 → 800,083 |
| 768×256 | 27,634 | 4,848,683 → 4,848,683 |
| 512×512 | 15,844 | 5,052,082 → 5,052,082 |
| 1024×1024 | 46,957 | 8,163,380 → 8,163,380 |
| 2048×2048 | 176,971 | 22,224,696 → 22,224,696 |
| 2725×2225 | 245,325 | 29,618,775 → 29,618,775 |

The ledger counts owned backing buffers. It excludes V8 heap, the caller's image and process overhead. On IM26 1009 at 768×256, geometry construction peaked at 1,271,176 → 1,309,912 bytes. The 38,736-byte increase comes from keeping the tile mask, active indices and costs live while writing. A later stage sets the overall peak on this input. Both passes share transform scratch. The scorer reuses the raw mask after blurring, and each eight-block-high band reuses the transform workspace to restore raster offsets before packing. Costs occupy 64 doubles. The old per-block loss array never affected a comparison.

Under tight budgets, a conservative bound on packed coefficients, the current group, maps and DC scratch selects the two-pass schedule before writing. The existing memory ledger still checks each working buffer. Tests at the control's exact peaks cover 256×256 and 269×137, including both settings of the inverse Gaborish filter. They require the control hashes and zero live managed bytes after finish.

## Partial tiles and encoder settings

Each fixture ran in both encoder orders. We used efforts 1, 3, 5 and 9 at distances 2, 3, 6 and 9 respectively, plus effort 7 at distances 1, 2 and 3. The 84 pairs include paths where this selector is inactive. This sweep checks bytes and accounting across settings. Each pair has a different mix of work, so use the fixed-setting photo runs to judge speed.

| Input | Median wall (ms) | Median CPU (ms) | Output range (bytes) | Maximum managed bytes |
|---|---:|---:|---:|---:|
| Flat color 1×1 | 43.4 → 51.2 | 12.4 → 16.8 | 33–194 | 414,847 → 414,847 |
| Gradient 63×65 | 46.5 → 38.1 | 17.5 → 15.0 | 259–706 | 431,350 → 431,350 |
| Noise 129×131 | 167.4 → 99.1 | 90.4 → 58.6 | 3,396–21,980 | 520,332 → 520,332 |
| Screenshot 193×117 | 145.7 → 123.2 | 87.3 → 75.5 | 1,643–7,864 | 510,107 → 510,107 |
| Flickr 259×137 | 198.6 → 159.7 | 176.4 → 129.9 | 1,523–7,166 | 2,537,002 → 2,537,002 |
| IM26 1009 511×255 | 1,284.5 → 1,292.4 | 711.9 → 639.1 | 8,346–43,563 | 13,693,086 → 13,693,086 |

## Work and arithmetic

An untimed audit of 1009 at 768×256 counted 17,088 candidates and 1,492 selected transforms for all revisions. The SHA-256 of strategies, first-block flags and quantizers was `4ffe5feb53fe4b7c8c53778adae37c218da49faf0dcfc5a574d40fd9081c32f8`. All three group offset hashes matched. The cache received 24,576 uncorrelated block requests.

| Revision | Inverse Gaborish blocks | Tile cache misses | Tile cache hits | Raw reads | Correlated reads |
|---|---:|---:|---:|---:|---:|
| main | 6,596 | 6,144 | 18,432 | 26,173 | 8,404 |
| Restore rate | 6,144 | 6,144 | 18,432 | 25,235 | 0 |
| Restore rate and fuse tiles | 3,072 | 3,072 | 21,504 | 15,428 | 0 |
| Candidate | 3,072 | 3,072 | 21,504 | 15,428 | 0 |

The map stores the decision using the original Float32 mean. The new path uses this bit to select one of the two rate weights. It preserves the original activity calculation if the optional map was refused. For a fixed rate, no read is necessary.

The DCT scorer uses the supplied eight-point factorization with its generated transpose. The 16- and 32-point axes split into mirrored sums and scaled differences using Lee's identity. The forward normalization is 1/N at DC and √2/N elsewhere. The inverse transposes the operations with the corresponding normalization. The writer retains its dot-product order. Reassociation can change a score near a tie or a quantization threshold. Basis and dense-vector tests compare every supported shape to the writer and decoder. All measured outputs matched byte for byte, including the 42 combinations of edge cases and encoder settings. No differing stream required a perceptual comparison. These samples cannot establish universal bit identity.

## Which changes to ship

The six-way run rotated the starting version on each of six timed rounds for each of the three 768×256 images after three warmups. Each comparison has 18 matched pairs against main. The tile-only and score-only controls apply those changes separately to main. The final row includes the shared 32-point writer axis and reusable quadrant scratch. The first run overlapped repository checks. The repeat ran without those checks.

| Change | First wall saving | First CPU saving | Repeat wall saving | Repeat CPU saving | Repeat wins |
|---|---:|---:|---:|---:|---:|
| Rate restoration | 2.0% | −1.4% | 3.3% | 0.9% | 12 |
| Tiling only | 3.5% | −4.8% | 1.8% | −2.2% | 11 |
| Compact scoring DCTs only | 2.8% | 3.6% | 4.7% | 4.0% | 12 |
| Rate restoration and tiling | 6.6% | 3.8% | 7.0% | 7.2% | 12 |
| All changes | 9.1% | 9.4% | 10.6% | 13.3% | 17 |

Ship rate restoration and tiling together. The separate timing estimates are weak, especially for tiling with redundant correlated reads still enabled. Together they remove 3,524 filtered block computations and 8,404 correlated reads on the audit image. In the repeat, the combination saved 8.6% CPU against rate restoration alone and 9.1% against tiling alone. The savings are paired and cannot be added.

Include the compact scoring kernels. The final build saved another 4.3% wall and 7.5% CPU against the combined tile and rate version in the repeat. Against main the median wall times were 1,038 → 932 ms and CPU times were 622 → 535 ms. The six-way run used a separate process from the two-way photo run, so JIT state and machine load differ.

An earlier feasibility comparison used temporary source snapshots with the research arithmetic. It rotated seven variants across three 768×256 crops with two warmups and four measured rounds per image. Against unchanged main, the specialized forward plus fused schedule (mode 9) saved 7.0% wall and 11.2% CPU. Adding the ordered inverse (mode 25) saved 14.4% wall and 17.5% CPU against main. The fully generated pair with tiling (mode 13) saved 18.9% wall and 23.0% CPU. The generated pair alone saved 5.2% wall and 12.9% CPU. This run used the production tile and rate code for the fused variants. The controls describe the research arithmetic and are separate from the shipping build.

For comparison with the original research baseline, a 256×256 pilot used the specialized forward control (mode 1). Across 18 paired rounds per variant, mode 9 saved 7.1% wall and 8.0% CPU, mode 25 saved 15.4% and 12.1%, and mode 13 saved 16.1% and 20.7%. The pilot used the three IM26 photos. The original research also used different images and a different Node build.

The fully unrolled implementation brought Core + JPEG XL to 702,160 minified bytes, above the existing 684,000-byte ceiling. The compact implementation and shared 32-point axis bring it to 682,843 bytes, down from 683,724. Gzip grew from 232,701 to 233,164 bytes. Ship the compact version. Keep the fully generated and ordered variants out of the runtime. The simultaneous 41-transform search and chroma energy shortcut were excluded.

## Reproduce

Measured on Linux x86-64, Intel Xeon Platinum 8573C, Node 24.22.3 and FFmpeg 7.1.5. The machine had a four-CPU quota. Some runs overlapped repository checks. Thread time and paired order reduce sensitivity to contention, but do not eliminate it. For a new measurement use an idle machine. Run from the repository root after `npm ci`. These commands use source archives in a fresh temporary directory and require the local commit history. The JPEG is downloaded separately. The runner verifies SHA-256 before reading it.

```bash
set -euo pipefail
dir=$(mktemp -d)
snapshot() {
  mkdir "$dir/$1"
  git archive "$2" src package.json | tar -x -C "$dir/$1"
}
snapshot base 39d866bd
snapshot rate 58bf22f2
snapshot tile b62eeb05
snapshot ship 988fb996
snapshot tileOnly b62eeb05
snapshot scoreOnly 39d866bd
git diff 39d866bd 58bf22f2 | (cd "$dir/tileOnly" && git apply -R --ignore-whitespace -C1)
git diff aeea9011 31399200 -- src | (cd "$dir/scoreOnly" && git apply --ignore-whitespace -C1)
export JXL_PHOTO="$dir/input.jpg"
curl -fsSL https://raw.githubusercontent.com/lovell/sharp/v0.34.3/test/fixtures/2569067123_aca715a2ee_o.jpg -o "$JXL_PHOTO"
run=benchmark/jpegxl/run-selector.ts
for suite in photos large repeat edges; do
  cpu=2
  if [[ "$suite" == photos || "$suite" == edges ]]; then cpu=3; fi
  taskset -c "$cpu" node "$run" "$suite" "$dir/base" "$dir/ship" > "$dir/$suite.jsonl"
done
taskset -c 2 node "$run" ablation "$dir"/{base,rate,tileOnly,scoreOnly,tile,ship} > "$dir/ablation.jsonl"
for version in base ship ship base base ship ship base; do
  taskset -c 2 node "$run" cold "$dir/$version" >> "$dir/cold.jsonl"
done
for version in base ship ship base base ship ship base; do
  taskset -c 2 node --expose-gc "$run" isolated "$dir/$version" >> "$dir/isolated.jsonl" 2>> "$dir/reclaimed.jsonl"
done
node benchmark/jpegxl/audit-selector.ts "$dir"/{base,rate,tile,ship}
CHROMIUM_PATH=/usr/bin/chromium node benchmark/jpegxl/browser-selector.ts "$dir/base" "$dir/ship"
node scripts/generate-jpegxl-score-dct.ts
git diff --exit-code -- src/codecs/jpegxl-score-dct8.ts
npm run check:full
```

Use an available CPU number for `taskset`. The original IM26 photo and edge runs used CPU 3. The other timed Node runs used CPU 2. JSON lines with negative `r` are warmups. Group the rest by input, size, settings and round. For each pair compare the output hash and divide the candidate time by the control time. For cold and isolated samples, pair adjacent fresh processes and compare matching round numbers. To repeat the six-way test, rerun the ablation command with a new output file on an idle machine. The RSS field is the process high-water mark in KiB. Only the single-version runs isolate this value by revision.
