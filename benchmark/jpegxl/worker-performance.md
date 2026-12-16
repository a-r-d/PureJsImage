# JPEG XL lossless encoding and parallel workers

These are local measurements on Linux with Node.js 26.15.0 and a four-CPU quota on an AMD EPYC 9V74.
The baseline is `6d99ddc8`. Serial uses the new default path. The threaded runs request four total threads,
including the caller. The decoder uses at most two extra workers. The encoder can use up to three.
Each operation includes worker startup, transfer and shutdown. Times vary with available CPU and
engine warmup. They do not predict browser or Lambda performance.

## Measurements

Each row uses a separate process. Cold is its first codec operation on the prepared input.
Warm is the median of three further operations, with two explicit garbage collections before each
sample. Throughput uses the warm median. RSS shows the process high-water mark after the first
sample and after all four samples. This includes input preparation and correctness checks.
Buffers and external memory are the last main-thread readings from `process.memoryUsage()`.
External memory includes ArrayBuffers. These readings do not measure total allocation traffic.
The last column gives the input file size for decode and output file size for encode.

| Input | Build | Cold ms | Warm ms | Warm MP/s | Peak RSS MiB, cold / full run | Buffers / external MiB | JXL bytes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| decode | baseline | 3452 | 3198 | 3.75 | 264 / 334 | 92 / 97 | 1911970 |
| decode | serial | 1565 | 1631 | 7.36 | 219 / 251 | 109 / 114 | 1911970 |
| decode | threads | 1312 | 1244 | 9.64 | 295 / 396 | 92 / 97 | 1911970 |
| screen | baseline | 4195 | 3515 | 0.35 | 195 / 263 | 47 / 52 | 479312 |
| screen | serial | 444 | 378 | 3.25 | 169 / 174 | 41 / 46 | 377427 |
| screen | threads | 401 | 501 | 2.45 | 190 / 231 | 37 / 43 | 377427 |
| tiled | baseline | 6007 | 5986 | 0.35 | 218 / 332 | 70 / 76 | 792185 |
| tiled | serial | 703 | 660 | 3.18 | 207 / 235 | 59 / 64 | 624004 |
| tiled | threads | 460 | 323 | 6.50 | 230 / 278 | 53 / 58 | 624004 |
| photo | baseline | 226 | 108 | 1.82 | 124 / 127 | 21 / 26 | 289737 |
| photo | serial | 208 | 126 | 1.57 | 117 / 126 | 15 / 20 | 252906 |

The serial decoder nearly halved the warm time and reduced peak RSS by 83 MiB.
Workers saved another 387 ms while adding 145 MiB to the serial peak. Leave them off
when memory is tight.

The tiled input has two equal 1024 × 1024 tiles. Its warm time fell from 660 to 323 ms
with a worker. The smaller screenshot splits into unequal widths of 1024 and 256.
An earlier trial measured 520 ms serial and 423 ms with a worker on that screenshot.
The final run favored serial. Prefer the default at this size. Both new screen files
were about 21% smaller than the baseline.

The photo crop shrank 12.7% but took 18 ms longer at the warm median. Longer runs on
the crop varied substantially. The size reduction was repeatable.

## Inputs and correctness

- `decode` opens the pinned 4000 × 3000 effort-1 VarDCT photo with 192 groups and writes RGBA8.
  Each run checks 512 native reference samples within the fixture tolerance of two levels.
  All builds produced the same SHA-256 for the full RGBA buffer,
  `a1ec4736e4663fe647922e840325f1810af6b29451d62dec3c8c09aa5e17955b`.
- `screen` uses the 1280 × 960 workbench screenshot. `tiled` repeats its pixels to fill 2048 × 1024.
  `photo` is a 768 × 256 crop of im26-1030, too small for workers.
- Encodes start from prepared RGBA8 and use lossless effort 1. The timer stops before decoding
  the result and checking every pixel by SHA-256. The new serial and threaded encoders produced
  byte-identical files for each eligible input. The harness requires a worker reply on every
  threaded run and checks that successive runs give the same output.

## Reproduce

Run from the repository root with the pinned fixtures present. To compare against the baseline,
copy `measure-workers.ts` to the same relative path in that checkout and run the serial loop there.
The harness reports individual samples as JSON. Keep other CPU-intensive jobs idle.

```sh
npm run build
for fixture in decode screen tiled photo; do
  node --expose-gc benchmark/jpegxl/measure-workers.ts "$fixture" purejsimage
done
for fixture in decode screen tiled; do
  node --expose-gc benchmark/jpegxl/measure-workers.ts "$fixture" purejsimage-threads
done
```

## Browser spot check

A separate manual check ran the public API with one thread and then with three requested
threads in fresh WebKit and Chromium pages. A single decode of the same 12 MP file took
4,065 and 4,059 ms in WebKit, and 1,906 and 2,194 ms in Chromium. Both pages started workers
and returned the same RGBA bytes as their serial runs. This includes startup and uses a
fixed order. These individual checks establish compatibility and give no evidence of a
consistent browser speedup.
