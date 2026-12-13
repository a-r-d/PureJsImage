# Inspect and write XISF images

## Quick answer

Read an image region with `xisfReader`, load one property with
`readXisfProperty` or save native typed arrays with `encodeXisf`. The writer
makes monolithic XISF 1.0 files. After `npm run build` on this branch, this
example runs in Node.js 24 or a browser project with a bundler.

```ts
import { encodeXisf } from 'purejsimage/scientific/writers/xisf'
import { readXisfProperty } from 'purejsimage/scientific/readers/xisf'

const file = await encodeXisf({
  images: [{
    id: 'Light', width: 2, height: 2,
    values: Uint16Array.of(912, 1362, 1011, 64532),
    colorFilterArray: { width: 2, height: 2, pattern: 'RGGB' },
    fitsKeywords: [{ name: 'OBJECT', value: "'M 51'" }],
    properties: [{ id: 'Instrument:ExposureTime', type: 'Float64', value: 90 }],
    checksum: 'sha256',
  }],
})
const exposure = await readXisfProperty(file, {
  image: 0, id: 'Instrument:ExposureTime',
})
console.log(exposure.type, exposure.value) // Float64 90
```

## Read pixels and metadata

Each image has a dataset ID such as `image-0`. The dataset's
`descriptor.metadata['purejsimage:xisf']` includes literal properties, FITS
keywords, any ColorFilterArray attributes and descriptions of deferred
`blockProperties`. CFA labels describe a mosaic. No demosaicing is applied.
If you crop a mosaic, rotate the pattern to match the new origin.

Use `readXisfProperty(input, { image, id })` to read a specific property block
without loading the pixel attachment. Omit `image` to read file metadata.
The input can be a File, Blob, Uint8Array, ArrayBuffer or ImageSource. Scalar
values stay as strings to preserve their exact spelling and 64-bit precision.
UTF-8 String blocks and real numeric vectors and matrices can be inline,
embedded or attached. Arrays use native typed storage with `shape` equal
to `[length]` or `[rows, columns]` in row-major order. This includes signed and
unsigned 8 through 64 bit integers and float32 and float64 values. Complex
and 128-bit array blocks are unsupported. The default property block cap is
16 MiB, also subject to `maxDecodedBytes`. Raise `maxInputBytes` explicitly
for files larger than 128 MiB.

The reader handles planar and normal storage, both byte orders, UInt8 through
UInt64 and Float32 and Float64 images. It also accepts Byte, UShort, UInt,
Float and Double aliases. Plain attachments allow direct region access.
Compressed, inline or checksummed data can require the entire block.
The default `maxBlockBytes` is 256 MiB for each encoded or decoded block.
Supported compression includes zlib, LZ4, LZ4HC and Zstandard, including
sample-size byte shuffles. SHA-1, SHA-256 and SHA-512 verification requires
Web Crypto. External URLs, complex images and distributed XISF units are
unsupported.

## Write attachments

Pass one to 256 images. Values are packed typed arrays with unsigned integer
or floating-point samples. Set `channels` explicitly for multichannel data.
The default input layout is planar. Use `layout: 'interleaved'` for packed RGB.
Output is always little-endian and planar with 4096-byte aligned attachments.
The writer defaults to grayscale below three channels and RGB otherwise.
Choose `colorSpace` explicitly for CIELab or extra alpha channels. Floating
display bounds default to `[0, 1]`. Negative samples, values above one, NaNs
and signed zeros are stored unchanged.

Use `compression: 'zlib'` with optional `shuffle: true` for multibyte samples.
The writer uses CompressionStream and keeps compressed output only when
smaller. Compressed blocks always get SHA-256 over the stored bytes. Set
`checksum: 'sha256'` to include it on raw blocks too. A missing required
browser primitive raises an unsupported-operation error.

The writer accepts scalar String, Boolean, Int32, UInt32, Int64, UInt64,
Float32 and Float64 properties. Use bigint for 64-bit properties. It writes
ordered FITS keywords and RGB CFA patterns for single-channel data.
It does not transfer source metadata automatically or serialize arbitrary
XML, vector properties, thumbnails, ICC profiles or processing histories.
The caller owns the choice of scientific metadata for the result.

Encoding is an in-memory operation. The writer retains encoded attachments
and a final output up to `maxOutputBytes` each (128 MiB by default).
Reordering, shuffling, compression and checksumming use additional transient
buffers proportional to one image, with `maxBlockBytes` limiting each input
image to 256 MiB by default. The XML header limit is 4 MiB.

## Independent compatibility checks

The [XISF specification](https://pixinsight.com/xisf/) defines the container.
[Python xisf 1.0.1](https://github.com/sergio-dr/xisf) served as a development
oracle for both original files and emitted crops. The
[recorded run](../benchmark/astronomy/xisf.json) matched 92,160 uint16 samples
across four 160 × 96 windows. It also verified a compressed PixInsight processing
history string and a five-image file with UInt8, UInt16, UInt32, Float32 and
Float64 samples. UInt64 has a local round-trip test. The Python oracle lacks
UInt64 image support. These checks did not open output files in PixInsight.

| Original file | Producer and source | Source bytes | Logical bytes read for crop |
| --- | --- | ---: | ---: |
| nina.xisf | N.I.N.A. mono light, 2021-05-30T22:10:04.863 UTC, [xisf4j](https://github.com/bcolyn/xisf4j) | 93,560,064 | 35,359 |
| color_1024.xisf | PixInsight 1.8.8-8 planar RGB, [xisf4j](https://github.com/bcolyn/xisf4j) | 6,779,648 | 97,368 |
| test.xisf | N.I.N.A. LZ4HC shuffled RGGB light, [rustafits](https://github.com/eg013ra1n/rustafits) | 29,179,400 | 29,178,713 |
| 200x150-u16… | PixInsight 1.9.3 embedded Zstandard, [XisfSharp](https://github.com/alexhelms/XisfSharp) | 6,241 | 6,241 |

The source repositories declare Apache-2.0 for xisf4j and rustafits and MIT for
XisfSharp. No separate rights to redistribute individual exposures are assumed.
The originals stay outside this repository. The script checks SHA-256 before
parsing, selects centered crops with even origins to preserve Bayer phase and
writes them under `.tmp/xisf-crops`. It records one timing per case, with no warmup
or speedup claim. Reads are logical calls on in-memory inputs. Storage and
Python validation time are excluded.

Run these commands from the repository root with Node.js 24, curl and a
Python development environment. Downloads total about 130 MB.

```sh
python3 -m pip install xisf==1.0.1
mkdir -p .tmp/xisf-input
base=https://raw.githubusercontent.com
samples=$base/bcolyn/xisf4j/d0d7cdd9c31642b639c9a888d3f28f708738f005/src/test/resources/samples
for file in nina.xisf color_1024.xisf
do
  curl -fsSL "$samples/$file" -o ".tmp/xisf-input/$file"
done
curl -fsSL "$base/eg013ra1n/rustafits/456fa4dba95e83602ff58531ef981000a1fd9d7c/tests/test.xisf" -o .tmp/xisf-input/test.xisf
file=200x150-u16-zstd-shuffle-process-history-display-function-icc-sha1.xisf
curl -fsSL "$base/alexhelms/XisfSharp/989273c5319eadfb156366bd21b33737f0d92c4e/src/XisfSharp.Tests/test-images/$file" -o ".tmp/xisf-input/$file"
node benchmark/astronomy/xisf.ts .tmp/xisf-input
```
