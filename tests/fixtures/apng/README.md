# APNG test files

The 31 PNGs come from the CC0 `apng-conformance` directory of the
codec-corpus checkout at `28205bbc5cf40364d012c462240ba28143373d67`.
The source suite generates the files from scratch.

The hashes in `tests/png-animation.test.ts` cover the concatenated,
composited RGBA frames from FFmpeg 8.0.1. The frame counts, delays and
play counts follow the fixture definitions. To reproduce a hash, run

```sh
ffmpeg -v error -f apng -i valid/offset_frames.png -fps_mode passthrough -pix_fmt rgba -f rawvideo pipe:1 | sha256sum
```

The suite stores `zero_delay_den.png` under `invalid/`. The
[PNG specification](https://www.w3.org/TR/png-3/#11fcTL) defines a
denominator of zero as 100, so the decoder must accept this file.
