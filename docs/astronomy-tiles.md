# Write a tiled FITS observation

## Quick answer

Choose Rice for integer detector samples or shuffled gzip for lossless floating-point data.
Each extension stores a binary table of independently compressed tiles. A reader can fetch
a cutout using only the headers, selected table rows and their payloads.

Build this branch with Node.js 24 and `npm run build`. The same imports work in a browser bundle.

```ts
import { openFits } from 'purejsimage/scientific/readers/fits'
import { encodeFitsCompressed, verifyFitsChecksums } from 'purejsimage/scientific/writers/fits'

const file = await encodeFitsCompressed({
  dimensions: [17, 9],
  values: Uint16Array.from({ length: 153 }, (_, i) => 40_000 + i),
  compression: 'RICE_1',
  tile: [8, 5],
  checksum: true,
  header: { BUNIT: 'adu', EXTNAME: 'SCI' },
})

const doc = await openFits(file)
const image = await doc.openImage(1)
for await (const block of image.readPlane({ x: 16, y: 8, width: 1, height: 1, t: 0, z: 0 })) {
  console.log(new DataView(block.data.buffer, block.data.byteOffset).getUint16(0)) // 40152
}
console.log(await verifyFitsChecksums(file)) // Two valid HDUs
```

`encodeFitsCompressed` creates an empty primary HDU followed by one compressed image.
To mix tables, images and compressed extensions, use
`encodeFits({ extensions: [await createFitsCompressedExtension(options), ...others] })`.
Import both functions from the same writer module. Set `checksum` and `maxHeaderBlocks`
on the enclosing file. Checksums cover the compressed table as stored. Validating them
reads the whole file.

## Preview a tiled image

Use the [PNG preview example](../examples/recipes/fits-preview.ts) with a
[local build](astronomy.md#use-the-astronomy-module-in-a-separate-project).
Version 0.22.0 can read individual tiles but reports `non-contiguous plane blocks`
if you render a region that spans multiple tile columns.

The renderer, range measurements, volume projections and spectral calculations
combine neighboring tiles into rows. Each input can use up to 8 MiB of scratch
space for one band of tiles. Full-width blocks need no assembly. If you reach
this limit, select a smaller region with `x`, `y`, `width` and `height`.
For individual tiles, use `readPlane` and position each block at its own
`x` and `y` as shown in the [FITS guide](https://purejsimage.com/scientific/fits/#compression).

## Choose storage

The first FITS dimension varies fastest. Supply native `values` or an asynchronous
`blocks` stream with `sampleType`, as in the ordinary FITS writer. A block contains one scalar
component in big-endian order. Preserve the source sample type when recoding a plane.
Apply fresh WCS metadata when cropping. For 8-, 16- and 32-bit integers, use
`blank` for a missing value **in stored units**. For 64-bit integers, omit
`blank` and custom scaling in both plain and tiled images.
For signed bytes and unsigned 16-, 32- or 64-bit integers, the writer selects the standard
offset. For other types, `bscale` and `bzero` describe the supplied stored samples.

| Compression | Supported writer inputs and limits |
| --- | --- |
| `RICE_1` | Signed or unsigned 8-, 16- and 32-bit integers. Blocks of 32 differences. Floating-point input requires explicit quantization. |
| `GZIP_1` | All writer sample types, including float32 and float64. Keep 64-bit integers unscaled, without BLANK. |
| `GZIP_2` | Same types as gzip. Groups bytes by significance before compression. |
| `HCOMPRESS_1` | Lossless unsmoothed 8-, 16- and 32-bit integer XY tiles. Each edge tile must also be at least 4 × 4. Maximum side is 8,192 for 16-bit and 262,144 otherwise. |
| `PLIO_1` | Nonnegative uint8, int16 and int32 masks through 16,777,215. Avoid unsigned offsets. |

Rice and gzip readers are included by default. For [HCOMPRESS and PLIO](astronomy-hcompress.md)
import `fitsTileDecoders` from `purejsimage/scientific/astronomy` and pass
`{ tileDecoders: fitsTileDecoders }` to `openFits`, `createFitsReader` or as part of the
options to `encodeFitsCutout`. The writer selects the encoder by compression name.

HCOMPRESS and PLIO each allow at most 16,777,216 pixels per tile. Neither accepts floating
data. The reader rejects compressed null-mask columns, unsupported HCOMPRESS settings and
the ambiguous PLIO unsigned 16-bit offset. CFITSIO 4.060 via fitsio 1.4.2 rejected the
64-bit integer gzip tiles in our tests. Astropy 8.0.3 read them exactly. Use an ordinary
IMAGE extension for 64-bit integer data shared with CFITSIO users.

### Optional, lossy quantization

```ts
import { encodeFitsCompressed } from 'purejsimage/scientific/writers/fits'

const file = await encodeFitsCompressed({
  dimensions: [4, 2],
  values: new Float32Array([0, 0.1, -2, 1.9, NaN, 10, 6.7, 7.1]),
  compression: 'RICE_1',
  quantization: { mode: 'SUBTRACTIVE_DITHER_2', step: 0.01, seed: 7821 },
})
```

Choose a positive `step` in stored units from the measurement error budget. The error bound
is half a step plus floating-point rounding. Multiply by the absolute BSCALE for physical
units. No noise model is inferred. Each tile uses the midpoint of its finite range for ZZERO.
NaN maps to ZBLANK. Infinity, unrepresentable integer ranges or reconstruction overflow trigger
the convention's lossless gzip fallback for that tile.

- `NO_DITHER` rounds to the nearest quantization level. Omit the seed.
- `SUBTRACTIVE_DITHER_1` uses the FITS random sequence on every pixel.
- `SUBTRACTIVE_DITHER_2` also preserves zeros using CFITSIO's reserved code −2147483646.
  The reader accepts the standard's −2147483647 as well.

Supply a seed from 1 to 10,000 for either dither mode. Use different seeds for images
that will be stacked. The random sequence advances across blank and zero pixels.

## Memory and cancellation

`tile` is [width, height], clipped to the image. The default is 256 × 256 except for
HCOMPRESS, which defaults to the whole XY plane. Each higher-axis index starts a separate
grid. Up to 99 axes are accepted. Set `maxTiles` (default 1,000,000), `maxTileBytes`
(default 8 MiB of raw samples) and `maxOutputBytes` (default 128 MiB). The tile limit
covers raw samples. Codec workspace and compressed bytes are additional. Streamed
partial-width blocks can require both an input and an output band. Each is bounded by
`maxTileBandBytes` (default 8 MiB). Pass an AbortSignal as `signal` to stop between tiles.

The table precedes the heap in FITS. The writer retains the table and compressed heap
in one growing buffer, with signed 32-bit P descriptors and a 2,147,483,647-byte cap
on the combined body. Growth temporarily holds old and new buffers. The final encoded
file requires another allocation. To avoid that final copy use `writeFits(options, sink)`.
Checksum output to a sequential sink also buffers one HDU, bounded by
`maxChecksumBufferBytes`.

For a sequential .fits.gz stream, `writeFitsGzip(options, sink)` wraps the regular FITS writer.
`maxOutputBytes` limits the underlying FITS file and `maxGzipBytes` limits the gzip member
(default 128 MiB). gzip operations use the platform's CompressionStream and
DecompressionStream. Opening a whole gzip file fetches compressed ranges up to 64 KiB
and retains the entire inflated file in 256 KiB pages under `maxDecodedBytes`. Each
compressed or inflated file must also fit below 4 GiB. Use tiled files for remote partial reads.

## Evidence

The implementation follows [FITS 4.0, sections 10.1, 10.2 and 10.4](https://fits.gsfc.nasa.gov/standard40/fits_standard40aa-le.pdf).
Rice selects the least expensive legal split for each block using the exact quotient bit
count and compares it with direct coding. The reference checks compare decoded samples,
since several compressed representations may be valid.

Run these optional development checks from the repository root. Only the first two
commands require Python and independent test oracles.

```sh
python3 -m pip install 'numpy==2.3.5' 'astropy==8.0.3' 'fitsio==1.4.2'
node benchmark/astronomy/tiles-oracle.ts
node benchmark/astronomy/tiles.ts
```

[Oracle results](../benchmark/astronomy/tiles-oracle.json) compare every sample and
Astropy's validation of both HDU checksums. For lossy inputs, `maxAbsError` compares
the reconstruction with the original. Exact agreement with the reference means all
reconstructed values matched, including NaN locations.

The Python interfaces differed in four of the six special-value cases. With BSCALE
and BZERO, `fitsio.read` returned the scaled integer BLANK sentinel. Astropy and
PureJsImage returned NaN. For quantized Rice with a gzip fallback, `fitsio.read`
returned NaN for both infinities. Astropy and PureJsImage preserved the infinities.
Use lossless GZIP_1 or GZIP_2 to exchange floating-point arrays with infinities.
All three readers preserved them in those cases.

### Cutout comparison

[Raw runs](../benchmark/astronomy/tiles.json) use the same [quantized Hubble F555W
sample](../benchmark/astronomy/samples/SOURCES.md) in each mode. Each process encoded a
696 × 472 uint16 plane, opened a 48 × 48 window inside one 128 × 128 tile, then read the
whole plane. Window and plane hashes matched. Times are medians of three warm runs after
one cold run per mode. The host was shared and busy. Use the byte counts and repeat the
timing on your own machine before choosing a mode. The source is in memory and the read
counts exclude HTTP latency.

| Mode | File bytes | Window bytes including headers | Source reads | Encode ms | Open and window ms | Full decode ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Primary IMAGE | 662,400 | 7,488 | 49 | 50.83 | 5.33 | 298.52 |
| RICE_1 | 195,840 | 15,665 | 4 | 151.27 | 45.27 | 264.04 |
| GZIP_1 | 279,360 | 20,325 | 4 | 1,645.15 | 132.54 | 1,549.99 |
| GZIP_2 | 244,800 | 18,689 | 4 | 754.34 | 63.10 | 468.35 |
| HCOMPRESS_1 | 207,360 | 16,567 | 4 | 620.31 | 22.06 | 562.61 |

The uncompressed window transferred fewer bytes and had lower local latency in this test.
The tiled layouts reduced file size and request count. Windows crossing tile boundaries
read more payloads.
