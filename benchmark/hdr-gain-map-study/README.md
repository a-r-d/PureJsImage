# Does a resized JPEG still contain its HDR gain map?

If your app resizes HDR photos, check whether the output still contains a second
JPEG and whether your target reader recognizes its gain metadata. A successful
SDR preview answers neither question.

[Read the experiment](https://purejsimage.com/blog/hdr-jpeg-resize/) ·
[Download the measurements](../../docs-astro/public/research/hdr-gain-maps/results.csv) ·
[Inspect the hashes, source URLs and camera checks](../../docs-astro/public/research/hdr-gain-maps/results.json)

## Reproduce the measurements

Use Node.js 24.16.0, npm, Perl and curl on Linux. Run from the repository root.

```sh
cd benchmark/hdr-gain-map-study
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
cmp results.csv ../../docs-astro/public/research/hdr-gain-maps/results.csv
```

This folder has its own lockfile. We used the published PureJsImage 0.21.0,
Sharp 0.35.5 with libvips 8.18.7 and libultrahdr 2.0.2,
`@monogrid/gainmap-js` 3.7.5 and ExifTool 13.65. We maintain PureJsImage.
The first run downloads about 8 MB into `inputs/`. Every run checks all 11
input hashes. ExifTool can warn that a trailer is missing when a metadata
record survives without the image it describes.

The script writes `results.csv`, `results.json` and four small JPEGs in this
folder. The public JSON uses different whitespace. Two runs on Linux x64,
including a clean install, produced identical local files. The CSV SHA-256 was
`8d90289f77347aa4e847a4fdd71db8f6a2d5c05bd5f1e3a1dde53c4e4007b7c4`.
Other native builds can produce different encoded bytes.

## Read the 69 rows

[compare.mts](compare.mts) runs 40 checks on five synthetic fixtures, five on
one Apple sample and 24 on two public images with four XML variations each.
The JSON adds three Pixel camera controls. Each resize halves both dimensions,
rounding the requested width and height to the nearest integer. Both writers
use JPEG quality 80. We check output dimensions and hashes. We did not measure
visual quality, brightness on an HDR screen, speed or memory.

| CSV field | Measurement |
| --- | --- |
| `secondaryBytes` | Bytes ExifTool extracted as MPImage2. Sharp decodes the JPEG to check its dimensions and pixel hash. |
| `pureInspection` | Result of `inspectGainMapImage()`. For a valid pair the reported byte range must match MPImage2. |
| `sharpMapBytes` | Bytes exposed by Sharp's `metadata().gainMap.image`. |
| `gainmapJsBytes` | Map bytes recovered by `extractGainmapFromJPEG()` from gainmap-js. |

A zero byte count means that particular probe returned no image. Whenever
either reader returns a map, the script checks its bytes against MPImage2.
Readers can disagree about metadata even when the extracted JPEG decodes.

### Five synthetic cases

The XMP, ISO and dual inputs share identical decoded base and map pixels.
Their labels describe metadata in the secondary JPEG. Two more inputs vary
the scale and channel count. Each count below is out of five controlled
cases. The counts tell us how to reproduce a disagreement, without estimating
how often it happens in a photo library.

The `rgb-progressive` input also shows why it helps to inspect both JPEGs.
Sharp reported `isProgressive: false` on the paired file. For the isolated
base it reported `true`, and for the separate three-channel map it reported
`false`. ExifTool identified progressive DCT in the base and baseline DCT in
the map. The base pixels matched when we decoded the paired and isolated files.

| Step | Second JPEG | PureJsImage valid | Sharp detected | gainmap-js detected |
| --- | ---: | ---: | ---: | ---: |
| Original | 5 | 5 | 4 | 4 |
| Ordinary PureJsImage or Sharp resize, each | 0 | 0 | 0 | 0 |
| Sharp `keepMetadata()` | 0 | 0 | 0 | 0 |
| Sharp [`keepGainMap()`](https://sharp.pixelplumbing.com/api-output/#keepgainmap) | 4 | 4 | 4 | 4 |
| PureJsImage paired resize, XMP and ISO | 5 | 5 | 5 | 5 |
| PureJsImage paired resize, XMP only | 5 | 5 | 0 | 0 |
| XMP only with experimental prefix change | 5 | 5 | 4 | 5 |

The [ordinary thumbnail](../../docs-astro/public/research/hdr-gain-maps/base-only.jpg)
and [paired thumbnail](../../docs-astro/public/research/hdr-gain-maps/paired.jpg)
come from separate resize paths on the synthetic dual input. For the diagram,
we split the paired thumbnail at the end of its first JPEG. The resulting
`paired-base.jpg` still contains a reference to the separated `gain-map.jpg`.
Use the intact `paired.jpg` to test readers.

### Two XML controls

1. **Change the writer.** The [published writer](https://github.com/PureJsImage/PureJsImage/blob/v0.21.0/src/hdr/jpeg-output.ts#L176-L223)
   uses `h` for the Adobe gain-map namespace. [prefix.mts](prefix.mts) starts in
   a separate Node process, checks the module hash and substitutes `hdrgm` in
   both XMP packets in memory. The writer recomputes lengths and offsets.
   This experimental writer leaves the installation untouched. We checked
   that decoded pixels and the secondary gain-map fields stayed the same.
   Sharp still missed the XMP-only result from the RGB progressive input.
2. **Keep every offset fixed.** For the chart and RGBA files, we renamed
   `hdrgm` to `gmalt` in the primary packet, secondary packet or both.
   Equal-length prefixes kept the offsets fixed. The [namespace](https://www.w3.org/TR/xml-names/#ns-qualnames),
   decoded pixels and nine ExifTool fields stayed the same. Both readers
   found both originals and both primary-only changes. Neither returned a map
   after the secondary prefix changed. The PureJsImage dual outputs were
   byte-identical within each set of four.

PureJsImage rejected the Sharp paired outputs that did contain a map in the
second control. It reported an ISO channel-count mismatch. Both Sharp and
gainmap-js extracted the maps. These checks alone cannot establish which
reader should accept a file or how it would look on screen.

## Camera checks

On the [Apple sample](https://github.com/google/libultrahdr/blob/d8e97e369e8719e4cd4120cbda071503341d9c3f/tests/data/apple_gainmap_new.jpg),
Sharp exposed a 192 × 256 map. PureJsImage returned `not-present` and gainmap-js
returned no map. We skipped PureJsImage paired output for that input. The
Sharp paired output had a 96 × 128 map that all three readers recognized.

For [Mishaal Rahman's Pixel originals](https://github.com/MishaalRahmanGH/Ultra_HDR_Samples/tree/de109721ca479b2b0f31cc709e70b614531b413f/Originals)
01, 02 and 05, the declared primary image sizes fell short of the scanned JPEG
end by 307, 308 and 307 bytes. Sharp, gainmap-js and ExifTool found the same
second image bytes. PureJsImage reported `invalid`. We checked the file
lengths, offsets and directory entries, then changed just the four-byte
primary size on in-memory copies. PureJsImage reported `valid` on all three.
Those offsets apply only to the exact hashed inputs.

The study downloads these samples and the two [Awesome Gain Maps images](https://github.com/NMoroney/Awesome-Gain-Maps/tree/31792c11802cbbca05978e366838f1e2544c545e/images)
from their original hosts. The public downloads contain only measurements
and images derived from the project's synthetic fixture.
