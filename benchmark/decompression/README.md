# Faster TIFF and scientific image decoding

How much of a decoder speedup comes from changing the algorithm? We took a claim about LZ77 overlap, reduced it to an identity we could test on a CPU and measured that change after optimizing buffer management. The same approach separates table layout from bit reads and the Blosc transpose from its underlying decoder.

[All timings, throughput and dispersion](results.md) · [Raw measurements](data/) · [External fixture recipe](fixtures.md)

![Full in-memory TIFF times for three sets, followed by separate Blosc and LZ4 block timings](decode.png)

## What the measurements cover

We pinned two clean checkouts and loaded TypeScript directly by absolute file URL in Node. The browser checksum comparison bundles each implementation separately with esbuild targeting ES2022. All controls start with copies of the baseline modules. The [control builder](controls.ts) checks the commit IDs and clean source directories. The tests and figures were committed after the production changes.

| Version | Commit | Git tree of `src/` |
|---|---|---|
| Baseline | `a2f3d592642e2bb01845bb0f31033f8de1ecfafa` | `9659ca95c62c1a1ccb88fedb4372c3b85cd45ca9` |
| Integrated | `4d011ef8526d25b14a1c2238ba5712081d562150` | `4afedf430a940d85e7e81930bed83e6cd815db15` |

A subsequent merge from main brought in the WebP encoder update. Its baseline (`77cd6007493c3aa84942e0dfef3e14377d990bb9`, source tree `997bbd210f733c4a112d7396fee525cb75c3cfe2`) and the combined source tree (`a7f197451addfc530403598d10660ec5ba1d1909`) differ from the pinned versions only in `src/codecs/webp-lossless-encode.ts`. The [untimed import check](verify-loads.ts) compares every loaded baseline and candidate source file with its counterpart after the merge. All 37 baseline and 38 candidate files match byte for byte. The figures label the actual timing revisions.

- **Independent TIFFs** use Pillow and libtiff to write seven RGB images with both predictor settings, for 14 encodes. Four are graphics and three are 256 × 256 photo crops. The writer sets the strip geometry. The recipe checks each tag, frame magic, absence of checksums and decoded bytes. These images were validation inputs in earlier work and have now been seen. Two further graphics, `map` and `hdr-foliage-headroom-1`, were new to this comparison. Their four encodes have their own row.
- **Matched TIFFs** use a different set of seven RGB inputs, including two photos, a tissue tile, a screenshot, a plot and two graphics. The [runner](run.ts) writes 128-row strips with horizontal differencing and Node's Zstandard level 3, toggling only the content checksum. Each TIFF measurement starts with in-memory bytes and includes source and decoder creation, all strips, prediction reversal where applicable, block release and assembly into a fresh RGB buffer. The single-frame Zstd rows use the original RGB bytes without differencing.
- **Block measurements** use native LZ4 and Blosc encodes. Blosc uses bitshuffle, compression level 5, a requested block size of 65,536 bytes and one thread. The five 512 × 512 numeric arrays model a noisy camera, a float surface, a label map, sparse counts and repeated heights. These synthetic arrays exercise 2-, 4- and 8-byte samples. RGB uses one-byte samples. Random RGB, a solid fill, a seven-byte pattern and a tiny 256-byte block are separate controls.
- **Application reads** open a Zarr v2 store and read an entire single-chunk region with Blosc/LZ4, or open an XISF document and assemble a plane with LZ4. Both use the same camera and label arrays, with byte-swapped reference values for big-endian output. Zarr encoded bytes count the compressed chunk only. These exercise real readers on generated, local data. They exclude remote I/O and rendering.

The host ran Linux 6.18.64 x86-64 on a shared Intel Xeon Platinum 8573C. We pinned each runner to logical CPU 2. Node 24.22.3 used Zstandard 1.5.7. The browser was headless Chromium 156.0.8078.79 with its sandbox enabled. Both runtimes use V8. Results may vary with engine, JIT state, allocation pressure and input mix.

The [first run](data/study.json) and [fresh process repeat](data/repeat.json) each cover 95 cases. We reverse the variant order on alternate rounds, with three warmups and eight measured rounds per case. Each round averages the individually timed calls for that input. The `cycles` field records repetitions for small blocks. We stop the timer before comparing every output byte with the independent original. A mismatch aborts the run. The raw rows give encoded and decoded byte lengths, SHA-256 hashes and milliseconds per call. The table reports median absolute deviation (MAD) about the median. Each group speedup divides the sum of baseline medians by the sum of final medians on identical inputs. Throughput divides total decoded bytes by that same time. No groups are pooled.

## Separating effects

**Zstandard.** [Zavadskyi and Kovalchuk, DCC 2026](https://doi.org/10.1109/DCC66757.2026.00029) discuss layout and bit buffering for canonical Huffman decoding in the abstract. Our stream is reversed. A 16-bit slot holds a symbol and its length. The decoder can pad missing bits for a lookup but must have every bit it consumes.

| Control | Only change from baseline |
|---|---|
| `table` | Packed Huffman slots with the original reader |
| `huff` | Packed slots plus bounded Huffman refills |
| `bits` | General reverse reader, including reads that span five bytes |
| `states` | Grouped sequence suffixes and finite-state entropy transitions, using the original reader |
| `copies` | Zstd output copying, including the short literal path |

The last three controls are independent. Transition fields need at most 9 + 9 + 8 bits. Suffixes over 31 bits still take separate reads. Grouping is a local implementation decision.

**LZ4 and Zstandard.** For a match at position `p` with distance `d`, byte `p + i` repeats byte `p - d + (i % d)`. [Shavidze, August 2026, §V](https://arxiv.org/abs/2608.10188) uses this identity for GPU decoding. His [September 2026 preprint, §III.B](https://arxiv.org/abs/2609.16731) also documents earlier CPU practice. We use a typed-array fill for long distance-one matches. Otherwise each full copy doubles the available initialized span. Matches shorter than 32 bytes stay scalar.

![LZ4 times for five numeric and seven RGB inputs at each step, with an ABC repetition example](period.png)

At distance three, the initial ABC supplies three bytes. The next copy can read all six bytes of ABCABC. This illustrates the first steps of a long match. Compare `reserve` with `period` to isolate overlap handling. Both reserve whole runs and bulk-copy long literals. Only the final version also bulk-copies long non-overlapping matches.

**Blosc.** [Yang et al., HPDC 2026](https://doi.org/10.1145/3806645.3807811) investigate GPU scientific compression through global decomposition. The abstract gives context for studying data layout. The specific [bit-matrix transpose](https://github.com/kiyo-masui/bitshuffle/blob/54b949450d3c8fbac57d7968d4a4c35861cc038a/README.rst#L14-L25) comes from the bitshuffle format. We derived a 16-entry table from the existing inverse layout. Spreading each nibble across four lanes produces two 32-bit words per 8 × 8 tile. Compare `bulk` (LZ4 alone) and `shuffle` (transpose alone) with the baseline and both changes together.

![Blosc times for the baseline, LZ4 alone, inverse transpose alone and both changes](blosc.png)

**Checksums.** Profiling prompted an independent comparison of BigInt, BigInt with DataView loads, rounding and split multiplication. Every version preserves all 64 bits of each lane. For unsigned 32-bit values x, p and c, let B = 2³² and r be the exact low word of xp + c. Rounding (xp + c − r) / B recovers the high word because three binary64 rounding errors of at most 2,048 each contribute less than 0.000002 after division. The selected implementation instead splits p into 16-bit halves. Each partial product plus carry is below 2⁴⁹, so integer arithmetic is exact. The upper word also includes the low words of both cross products. Initialization, merging, tail bytes and avalanche still use BigInt.

The [kernel runner](hash.ts) slices the same RGB input at byte offset seven and checks each batch against the checksum in a native Zstd frame. It reverses order on alternating rounds, with three warmups and nine timed rounds. The table shows median microseconds and the fastest variant for each size. The checked-frame controls change only the checksum code in the baseline decoder.

![Baseline divided by split checksum time on Node and Chromium from 64 bytes through 1 MiB, with full checked TIFF totals separately](checksum.png)

## Limits and costs

- Packing the Huffman table alone cost about 2% on the seven unchecked frames in each run. Pairing it with the refill loop helped. On LZ4, adding periodic matches after reserving runs reduced time by 37% and 49% for numeric data across the two runs. RGB fell by just 3% and 2%. See [each comparator and its repeat](results.md#controls).
- Incompressible data showed no reliable benefit without a checksum. A noise TIFF took 2.132 → 2.221 ms on the first run and 2.526 → 2.576 ms on repeat. The worst single ratio in the two full runs was the unchecked noise frame on repeat, 0.101 → 0.125 ms. Its six 128 KiB blocks are all stored raw, so they skip entropy and match decoding. Two extra 48-round processes per case were mixed for TIFF and close to even for raw frames. They exercise different warmup histories. Compare variants within the same process. The extra runs do not replace any primary sample.
- [Memory samples](data/rss.jsonl) come from four fresh processes in baseline, candidate, candidate, baseline order on the first independent TIFF with prediction off. Median process peak RSS after one decode was 98.8 → 96.5 MiB. After three warmups, explicit GC and eight measured rounds the median high-water mark was 116.0 → 114.6 MiB. These include Node, modules, fixtures and output. GC cannot reset a process high-water mark. We did not attribute individual allocations or establish a memory saving. A packed Huffman table uses up to 4 KiB of elements. The spread table uses 64 bytes. Each bulk checksum uses two four-word arrays, a DataView and the four-lane array. Match expansion uses the output buffer itself.
- The figures measure elapsed decode time. The compressed bytes, on-disk format, decoder limits and public API stay the same. The small samples and shared CPU limit precision. Results do not predict whole-slide network latency or performance on other architectures.

## Reproduce

Start in the repository root on the PR commit with full history. The chart command only needs the existing development dependencies and a font such as Liberation Sans. It regenerates [the tables](results.md) and all four PNGs from the committed samples.

```sh
npm ci
node benchmark/decompression/charts.ts
```

For new measurements use Bash on Linux. Install the [fixture prerequisites](fixtures.md) and Chromium first. Select an available CPU with `taskset -cp $$`. Keep the scratch directory separate from the repository.

```bash
set -e
lab=$(mktemp -d)
dir=benchmark/decompression
cpu=2
git worktree add --detach "$lab/base" a2f3d592642e2bb01845bb0f31033f8de1ecfafa
git worktree add --detach "$lab/candidate" 4d011ef8526d25b14a1c2238ba5712081d562150
sed -n '/^```python$/,/^```$/p' "$dir/fixtures.md" | sed '1d;$d' > "$lab/fixtures.py"
(cd "$lab" && python3 fixtures.py)
node "$dir/controls.ts" "$lab"
node --import "./$dir/verify-loads.ts" "$dir/run.ts" "$lab" smoke > "$lab/smoke.json"
mkdir "$lab/raw"
for run in study repeat; do
  taskset -c "$cpu" node "$dir/run.ts" "$lab" "$run" > "$lab/raw/$run.json"
done
for v in base candidate candidate base; do
  taskset -c "$cpu" node --expose-gc "$dir/run.ts" "$lab" "$v" >> "$lab/raw/rss.jsonl"
done
for n in 1 2; do
  taskset -c "$cpu" node "$dir/run.ts" "$lab" noise > "$lab/raw/noise-$n.json"
done
taskset -c "$cpu" node "$dir/hash.ts" "$lab" > "$lab/raw/node.json"
CHROMIUM_PATH=/usr/bin/chromium taskset -c "$cpu" node "$dir/hash.ts" "$lab" browser > "$lab/raw/chromium.json"
for n in 1 2; do
  taskset -c "$cpu" node "$dir/run.ts" "$lab" noise-frame > "$lab/raw/noise-frame-$n.json"
done
node "$dir/charts.ts" "$lab/raw" "$lab/rendered"
git worktree remove "$lab/base"
git worktree remove "$lab/candidate"
```

Compare the ordered `kind`, `name`, `input` and `output` fields with the published JSON. This command fails on any difference.

```sh
node --input-type=module - "$dir/data/study.json" "$lab/raw/study.json" <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const inputs = file => JSON.parse(readFileSync(file)).rows.map(
  ({kind, name, input, output}) => [kind, name, input, output])
assert.deepEqual(inputs(process.argv[2]), inputs(process.argv[3]))
JS
```
