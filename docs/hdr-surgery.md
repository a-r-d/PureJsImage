# Gain-map HDR images

## Quick answer

Import `openGainMapImage()` from `purejsimage/hdr` when you need to inspect, render, transform, or
write an Ultra HDR or ISO 21496-1 gain-map image. The regular JPEG API still decodes the SDR primary
image. The regular AVIF API keeps its established display policy.

```ts
import { openGainMapImage } from 'purejsimage/hdr'

const image = await openGainMapImage(input)
try {
  console.log(image.inspection().metadata)

  for await (const block of image.render({ displayBoost: 4 })) {
    // block.pixelFormat is rgbf32, or rgbaf32 when the base has alpha.
    consumeLinearHdrBlock(block)
  }

  const output = await image
    .crop({ x: 100, y: 50, width: 1200, height: 800 })
    .resize({ width: 600, height: 400, kernel: 'lanczos3' })
    .jpeg({ metadataMode: 'dual', baseQuality: 90, gainMapQuality: 92 })
} finally {
  image.close()
}
```

`render()` returns linear light values. Values above `1` are preserved. An 8-bit tone-mapped canvas
is an SDR preview and is not an HDR pixel result.

## Minimal Node.js and browser examples

Node.js can read and write files at the application boundary while the HDR API receives portable
bytes:

```ts
import { readFile, writeFile } from 'node:fs/promises'
import { openGainMapImage } from 'purejsimage/hdr'

const image = await openGainMapImage(new Uint8Array(await readFile('input.jpg')))
try {
  await writeFile('output.jpg', await image.resize({ width: 1200, height: 800 }).jpeg())
} finally {
  image.close()
}
```

A browser can open a `File` and offer the result as a `Blob` download:

```ts
import { openGainMapImage } from 'purejsimage/hdr'

async function downloadEditedHdr(file: File): Promise<void> {
  const image = await openGainMapImage(file)
  try {
    const bytes = await image.jpeg({ metadataMode: 'dual' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }))
    link.download = 'edited-ultra-hdr.jpg'
    link.click()
    URL.revokeObjectURL(link.href)
  } finally {
    image.close()
  }
}
```

Cheap JPEG inspection does not entropy-decode either child:

```ts
import { inspectGainMapImage } from 'purejsimage/hdr'

const probe = await inspectGainMapImage(bytes)
if (probe.status === 'valid') console.log(probe.baseDimensions, probe.gainMapDimensions)
```

Selected-boost rendering yields caller-releasable Float32 row blocks:

```ts
for await (const block of image.render({ displayBoost: 8 })) {
  try {
    consumeLinearHdrBlock(block)
  } finally {
    block.release?.()
  }
}
```

Source-child extraction stays separate from transformed output and supports a bit-preserving repack:

```ts
import { assembleGainMapJpeg } from 'purejsimage/hdr'

const repacked = await assembleGainMapJpeg({
  baseJpeg: await image.extractOriginalBase(),
  gainMapJpeg: await image.extractOriginalGainMap(),
  metadata: image.inspection().metadata,
})
```

Use `avif()` to keep an adjustable gain map. It preserves one or three gain channels and
accepts an 8-bit SDR or HDR base with optional straight alpha. Both renditions must use
the same sRGB or Display P3 primaries.

```ts
const avif = await image.autoOrient().resize({ width: 640, height: 360 }).avif()
```

Every opened image and its derived fluent objects share one lifecycle. Call `close()` in `finally`.

## Supported input

The explicit HDR entry supports these relationships:

| Container | Metadata | Base direction | Gain channels |
| --- | --- | --- | --- |
| JPEG | Ultra HDR XMP | SDR | 1 or 3 |
| JPEG | ISO 21496-1 | SDR | 1 or 3 |
| JPEG | Matching ISO and Ultra HDR metadata | SDR | 1 or 3 |
| AVIF | ISO 21496-1 `tmap` relationship | SDR or HDR | 1 or 3 |

Valid ISO metadata takes precedence when both JPEG representations are present. PureJsImage also
checks the lower-priority Ultra HDR metadata. A conflicting relationship fails the explicit HDR
open operation. The regular JPEG decoder can still return the primary SDR image.

`inspectGainMapImage()` is the cheap JPEG probe. It reports `valid`, `not-present`, `unsupported`,
or `invalid` without decoding entropy-coded pixels. On a valid MPF file with adjacent images, it
uses the declared ranges and reads only headers and boundary bytes. A malformed legacy range may
require a bounded JPEG boundary scan. The only size-mismatch compatibility case is a primary
over-declaration of at most 65,535 bytes whose independently scanned EOI lands exactly on the first
secondary offset. Under-declarations and other contradictions fail.

JPEG input and output require an SDR base rendition. The probe reports a structurally valid HDR-base
JPEG as unsupported. Opening, assembly, streaming writes, transformed encoding, and conversion from
an HDR-base AVIF to JPEG reject before JPEG encoding or output writes begin.

## Rendering

Pass the linear display boost to `render()`:

```ts
for await (const block of image.render({ displayBoost: 8 })) {
  console.log(block.y, block.height, block.pixelFormat, block.colorSemantics)
}
```

The renderer decodes the base transfer function before applying gain. It supports sRGB, linear,
PQ, and HLG signals where the container supplies supported color semantics. The base and alternate
must use the same declared sRGB or Display P3 primaries. Relationships that need a gamut conversion
fail explicitly. Output blocks describe linear RGB pixels with an identity matrix and full range.
One-channel maps apply the same gain to red, green, and blue. Three-channel maps apply independent
values. A base alpha channel is copied unchanged and is never multiplied by the gain map.

Untransformed output is emitted in bounded row blocks and does not retain decoded full-frame base
and map images. Use `gainMapLinearF32ToRgba16()` when an integer HDR boundary needs explicit scaling
and clamping.

## Paired transforms

The fluent object applies each geometry operation to the base and the encoded gain map:

- `autoOrient()`
- `crop({ x, y, width, height })`
- `flipHorizontal()` and `flipVertical()`
- `rotate(90 | 180 | 270)`
- `resize({ width, height, kernel })`

Base and map pixel edges share normalized coordinates. A crop can therefore map to fractional gain
coordinates. PureJsImage resamples that exact region instead of rounding two unrelated integer
crops. Scalar gain maps stay scalar.

Default output map dimensions preserve the source map density. The planner tests the floor, round,
and ceiling values around each ideal dimension, filters them through the one-map-pixel aspect rule,
and uses the smallest normalized density error with deterministic ties. Explicit dimensions use the
same compatibility rule. For example, a 1,200 by 675 resize of a 320 by 180 base with an 80 by 45 map
produces a 300 by 169 map.

Call `autoOrient()` before transformed JPEG or AVIF output when the source has a pending EXIF
orientation. Crop, flip, rotate, and resize retain that pending orientation so a later
`autoOrient()` still applies it exactly once. Transformed encoding fails instead of silently
dropping an unapplied orientation.

The current paired-transform and re-encode path retains one 8-bit base raster and one smaller encoded
gain raster. Adapted Float32 output is emitted in independent 32-row blocks and never exists as a
complete Float32 image. `maxMaterializedBytes`, which defaults to 256 MiB, is one aggregate ledger for
library-owned decoded and transformed rasters, an aligned map when needed, retained encoded artifacts,
and live Float32 blocks. Each allocation is reserved before it is created. Its reservation is released
when a raster is replaced, an encoded staging buffer is copied or handed to the caller, or a rendered
block is released. The limit does not describe process RSS. The benchmark records RSS, external
memory, and ArrayBuffer memory separately.

## JPEG output

`jpeg()` re-encodes transformed base and map pixels and writes a backward-compatible compound JPEG.
The default `metadataMode` is `dual`. Use `iso` or `ultra-hdr` only when the receiving system needs
one representation.

```ts
const jpeg = await image.jpeg({
  metadataMode: 'dual',
  baseQuality: 90,
  gainMapQuality: 92,
  baseChromaSubsampling: '420',
  maxOutputBytes: 64 * 1024 * 1024,
})
```

The primary child is a complete ordinary JPEG. A reader that stops at its EOI marker sees the SDR
image. MPF offsets, GContainer length, XMP, ISO metadata, and both child ranges are recalculated and
validated before bytes are returned.

Use `extractOriginalBase()` and `extractOriginalGainMap()` with `assembleGainMapJpeg()` for a
bit-preserving metadata repack. Those names always mean the byte-exact source children. Use
`previewTransformedComponents()` for current transformed base and map samples.

Re-encoded primary pixels use sRGB and carry a deterministic first-party ICC v4.3 matrix-shaper
display profile. It uses the ICC sRGB D50 colorants, Bradford chromatic adaptation, and IEC
61966-2-1 transfer curve. The required tags are `desc`, `cprt`, `wtpt`, `chad`, `rXYZ`, `gXYZ`,
`bXYZ`, `rTRC`, `gTRC`, and `bTRC`. Its profile ID is
`3b1a5e27decd22cd7e4cf5e72976be35` and its SHA-256 is
`3101ea6d31a871d6611a7fd840aee348c654d46705603d1f2b78aa6f56d2d881`. Pinned iccDEV 2.3.2.3
and Little CMS 2.16 validate the standalone profile and the profile extracted from an assembled JPEG.
Gain-map ICC and EXIF orientation metadata do not alter encoded map samples.

## AVIF output

### Write a PQ or HLG still

Use `hdrAvif()` to render the gain map for one display boost and encode the result
as a Rec. 2020 AVIF still. This bakes the boost into the pixels. The output has
no separate gain map. To keep an adjustable gain map, use `avif()` below.

```ts
const bytes = await image.hdrAvif({
  displayBoost: 4,
  transfer: 'pq',
  bitDepth: 10,
  quality: 90,
})
```

If you already have linear RGB pixels, pass a packed `Float32Array`. Use
`rgbaf32` for straight alpha in the range 0 to 1. The supported input
primaries are `srgb`, `display-p3` and `rec2020`. A value of 1 represents
203 cd/m² by default. Keep values above 1 to preserve highlights.

```ts
import { encodeHdrAvif } from 'purejsimage/hdr'

const bytes = await encodeHdrAvif(
  { width, height, data, pixelFormat: 'rgbf32', primaries: 'display-p3' },
  { transfer: 'hlg', bitDepth: 12, referenceWhiteNits: 203 },
)
```

PQ uses the ST 2084 curve up to 10,000 cd/m². HLG assumes a 1,000 cd/m²
reference display with system gamma 1.2. The encoder converts the primaries
to Rec. 2020 and clips values outside the transfer range. It writes full-range
YUV with 4:4:4 chroma by default. Choose `chromaSubsampling: '420'` for
smaller files. The defaults are PQ, 10 bits and quality 72. The encoder
preserves alpha at the chosen bit depth. If you have measured light levels,
pass `contentLightLevel` with integer `maxCLL` and `maxFALL` in cd/m².
These values appear in the AV1 metadata and the container.

For streaming input, pass `{ width, height, blocks }`. Blocks follow the
`render()` contract. Supply full-width rows in order with a stride in float
samples. The writer converts up to 16 rows at a time and releases each
block after use. Use `writeHdrAvif(sink, input, options)` to avoid collecting
the output bytes. The encoder still holds the compressed picture to write
the container. The output limit defaults to 128 MiB. Use `maxOutputBytes`
to change it. The 4,096-pixel single-tile width limit applies.

### Keep an ISO gain map

`avif()` writes the base and gain map as separate AV1 images. The base is 8-bit RGB
with an optional straight alpha image. A one-channel map uses neutral YUV chroma.
A three-channel map stores RGB gain values at full resolution. The writer keeps
the ISO tone-map metadata, including the direction and exact rational values.

The base and alternate renditions must use the same sRGB or Display P3 primaries.
Supported transfer functions include sRGB, linear, PQ and HLG. A gain map carries
numeric adjustments, so its AV1 sequence and NCLX leave the primaries and transfer
unspecified. Call `autoOrient()` before encoding if the input has a pending orientation.

Paired transforms materialize the base and gain map within `maxMaterializedBytes`.
The default is 256 MiB. The writer checks `maxOutputBytes` separately. Mixed
primaries, premultiplied input rasters, grids and animation are outside this writer.

## Limits and lifecycle

JPEG marker, APP segment, XMP, XML, RDF, MPF, embedded-image, dimension, pixel, source, output, and
materialized-byte limits are checked before large allocations. XML DTD and entity declarations are
rejected. Source offsets and output lengths use safe-integer checks.

Call `close()` when all work derived from an opened image is finished. Closing one derived fluent
object closes the shared owner, so sibling objects must no longer be used. `close()` is idempotent.
Pass an `AbortSignal` to open, extraction, rendering, and output options when work must be
cancellable.

## Current boundaries

PureJsImage does not generate gain maps from unrelated SDR and HDR images. Drawing, compositing,
arbitrary-angle rotation, JPEG XL output, HEIF output, C2PA authoring, and AVIF animation are outside
this feature.

The experimental HEIF decoder does not currently prove and decode the required Apple gain-map item
relationship from a redistributable fixture. A HEIF bridge is therefore deferred. The existing
experimental import and its HEVC patent notice are unchanged.

The API is provisional until an authorized release. No version or compatibility promise is implied
by the feature branch.
