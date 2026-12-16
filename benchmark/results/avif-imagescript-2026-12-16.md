# AVIF comparison with ImageScript 4.4.1

On this Linux x64 host, PureJsImage had lower first-decode time and lower
peak RSS on both inputs. At equal estimated file size, PureJsImage averaged
0.37 to 0.42 dB higher RGB PSNR across seven photos. ImageScript had higher
luma SSIM in all four comparisons. These metrics measure different aspects
of fidelity. The seven images were used during tuning.

[Reproduction commands and metric definitions](../README.md#compare-avif-decoding-and-lossy-encoding-with-imagescript)

## Single-threaded decoding

Node 26.15.0 ran both libraries without accelerators. Times are medians of
five fresh processes per file, engine and phase with alternating engine order.
Cold time starts at the public package imports. First decode starts after
those imports and includes any lazy loading. Each warm process measured
seven calls after four warmups and four garbage collections. All calls
returned the same RGBA8 hash for each input. Peak RSS includes startup
and any warmups.

| Image | Engine | Cold ms | First decode ms | Warm ms | Warm MP/s | Cold peak MiB | Warm peak MiB |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Fox 1204×800 | PureJsImage | 250 | 230 | 101 | 9.56 | 120 | 131 |
| Fox 1204×800 | ImageScript | 376 | 274 | 165 | 5.83 | 145 | 176 |
| Plum 2048×2048, 10-bit alpha | PureJsImage | 343 | 323 | 157 | 26.63 | 127 | 166 |
| Plum 2048×2048, 10-bit alpha | ImageScript | 467 | 373 | 301 | 13.93 | 191 | 245 |

## Lossy 8-bit 4:2:0 encoding

Sharp 0.35.5 prepared RGB inputs at up to 512 pixels wide without
enlargement. Both encoders used the same pixels and effort number. Quality
scales differ between libraries, so the ImageScript file size sets the budget.
Sharp decoded each output for measurement. Each photo gets equal weight.

| ImageScript quality | Effort | Mean RGB PSNR, PureJsImage / ImageScript | Mean luma SSIM, PureJsImage / ImageScript | Photos with higher PureJsImage RGB PSNR |
| ---: | ---: | ---: | ---: | ---: |
| 60 | 1 | 38.43 / 38.01 dB | 0.9773 / 0.9811 | 5 of 7 |
| 60 | 2 | 38.53 / 38.15 dB | 0.9777 / 0.9818 | 5 of 7 |
| 72 | 1 | 39.77 / 39.40 dB | 0.9852 / 0.9874 | 6 of 7 |
| 72 | 2 | 39.86 / 39.49 dB | 0.9856 / 0.9879 | 6 of 7 |

The table above interpolates between real encodes in log bytes. The table
below uses only measured files at or below the ImageScript quality 72 budget,
with effort 1 on both sides. Five PureJsImage files are smaller and have higher
RGB PSNR. Baby and Kodak 03 have lower RGB PSNR.

| Photo | PureJsImage quality | Bytes, PureJsImage / ImageScript | RGB PSNR, PureJsImage / ImageScript |
| --- | ---: | ---: | ---: |
| Fox | 82 | 31,350 / 32,081 | 36.88 / 36.60 dB |
| Paris | 86 | 16,237 / 16,353 | 41.34 / 39.95 dB |
| Mexico | 82 | 48,933 / 49,022 | 34.36 / 34.10 dB |
| Tomsk | 82 | 17,004 / 17,081 | 37.84 / 37.69 dB |
| Baby | 81 | 11,731 / 11,960 | 42.56 / 42.80 dB |
| MC3 | 84 | 4,486 / 4,633 | 46.01 / 45.63 dB |
| Kodak 03 | 82 | 17,060 / 17,523 | 38.93 / 39.04 dB |

## Optional Node workers

One run per setting and phase on the same four-CPU host. Warm runs followed
one warmup and two garbage collections. Each pair produced identical bytes
or decoded pixels. The default uses one job. The extra memory includes worker
runtimes, so the faster setting may be unsuitable for a small Lambda.

| Workflow | Cold ms, 1 / 4 threads | Warm ms, 1 / 4 threads | Warm peak MiB, 1 / 4 threads |
| --- | ---: | ---: | ---: |
| Encode 3072×2560 lossless RGBA with exact alpha | 3993 / 3258 | 4113 / 2962 | 222 / 236 |
| Decode a 4000×3000 photo grid to RGBA8 | 1827 / 1237 | 1956 / 1444 | 188 / 267 |
| Decode a 3072×3072 lossless RGB grid to RGBA8 | 3922 / 1962 | 3986 / 1833 | 196 / 272 |

The RGBA input tiles the 512×340 Fox pixels and copies green to alpha.
The alpha encoder uses only one worker even when four threads are available.
The photo grid used quality 72 and 512-pixel cells.

## Additional conformance inputs

The [Imazen AVIF corpus](https://github.com/imazen/codec-corpus/tree/28205bbc5cf40364d012c462240ba28143373d67/avif-conformance)
contains 106 valid inputs, 19 edge cases and 12 inputs labeled invalid. Run
`npm run corpus:imazen -- --corpus ../codec-corpus --format avif --output benchmark/.tmp/imazen-avif`
with that revision checked out in the sibling directory. The command checks
PureJsImage metadata, conversion to PNG and reopening the PNG in isolated
processes.

- PureJsImage passed all 106 valid inputs. In a separate run of
  `Image.decode(bytes, { threads: 1, applyOrientation: false })`, ImageScript
  opened 97. It rejected six Apple and two Xiph multilayer images and the
  Kimono clean aperture.
- The primary color samples for all 106 valid inputs matched dav1d and libaom.
  This development comparison covered the first image, excluding auxiliary
  planes and later animation frames. It used libavif 1.2.1 Y4M output for
  100 files, relaxed container parsing for the Kimono crop, and FFmpeg with
  elementary AV1 data for the five Plum containers.
- PureJsImage opened 15 edge cases and rejected four with structured errors.
  It rejected nine files labeled invalid. Like libavif it accepted the
  compatible-brand file, a complete lower layer in a truncated file and a
  gain map with a supported minimum reader version.
