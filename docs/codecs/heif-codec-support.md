<!-- Generated from capabilities/manifest.json by npm run capabilities:generate. Do not edit directly. -->
# HEIF / HEIC experimental decode capability and support plan

PureJsImage's first-party HEIF/HEIC decoder is experimental and opt-in only.
HEIF is the ISO Base Media File Format container; HEIC commonly stores image
items encoded with HEVC/H.265. The decoder is shipped in the npm package but
is excluded from the root module, `allCodecs`, and automatic demo registration.
Applications must import it directly from
`purejsimage/codecs/experimental/heic`.

## Experimental opt-in and patent notice

HEIC files commonly contain images encoded with HEVC/H.265, which may be
subject to third-party patent rights in some jurisdictions. The PureJsImage
MIT license covers copyright in this implementation and does not grant rights
under third-party patents. Users and distributors are responsible for
determining whether their particular use requires additional licenses.
Commercial products, paid cloud conversion services, and high-volume device
distribution should receive their own licensing assessment before enabling it.

This codec must remain experimental and explicitly registered. Future changes
must not add it to the root export, `allCodecs`, the default browser demo, or
any other automatic codec set. See the [FFmpeg legal page](https://ffmpeg.org/legal.html)
and [Access Advance licensing scope](https://accessadvance.com/topic-what-do-we-license/)
for external context; these links are informational and are not legal advice.

A checked implementation item is present and tested in the repository. An
unchecked item is unsupported and must continue to produce explicit errors
rather than partial or incorrect output. HEIF and HEIC encoding are not planned.

## Open a phone photo or its embedded preview

In this checkout, register the experimental codec alongside your usual codecs.
For Node.js, save this as an ES module and run it with a HEIC file as the first
argument. The result is an upright JPEG 240 pixels wide.

```js
import { createImageLibrary } from 'purejsimage'
import { allCodecs } from 'purejsimage/codecs/all'
import { experimentalHeicCodec } from 'purejsimage/codecs/experimental/heic'

const images = createImageLibrary([...allCodecs, experimentalHeicCodec])
const input = process.argv[2]
const primary = await images.open(input)
const { resolutionLevels = 1 } = await primary.metadata()
const photo = resolutionLevels > 1 ? await images.open(input, { resolutionLevel: 1 }) : primary
await photo.autoOrient().resize({ width: 240 }).jpeg().toFile('preview.jpg')
```

In a browser, import `createImageLibrary` from `purejsimage/browser`, pass a
`File` or `Blob` and finish with `toBlob()`. Registration is local to that library.

Level 0 always selects the primary. When thumbnails are linked to it by `thmb`,
`resolutionLevels` counts the primary and those previews. Level 1 selects the
largest preview by stored pixel count. Later levels select smaller previews.
Selection uses the preview's own transforms, color profile and linked metadata.
An absent level raises `INVALID_INPUT`. A listed preview can still use unsupported
coding tools. Use the primary for full-quality conversions.

## Select a sequence frame or export an animation

Use the same registration as above with a timed HEIC file. The default image
is the cover item if present, otherwise the first visible frame. The `frame` option
selects a zero-based frame in presentation order, before playback edits.

```js
const frame = await images.open(input, { frame: 1 })
console.log((await frame.metadata()).frames)
await frame.png().toFile('second.png')

const sequence = await images.open(input, { animated: true })
await sequence.resize({ width: 320 }).png().toFile('preview.apng')
```

Use either `frame` or `animated`. With `animated: true`, select a clip with
`frameRange: { start: 1, count: 2 }` and set `delayMs` to a single delay
or one delay per selected frame. You can select a linked thumbnail track
with `resolutionLevel: 1`. The decoder reads one enabled `pict` track with
an `hvc1` sample description. `metadata().frames` counts visible frames.
Hidden reference pictures count toward decode limits. You can open a cover
photo in a multi-track file even when playback is unavailable.

The decoder accepts intra pictures and single-slice 4:2:0 P pictures with
one active short-term reference, default weights and no tiles. It uses the
preceding picture or the sync picture, including a hidden sync picture.
For a burst that starts with a P picture it can use the sole IDR cover
item when the burst group identifies that track. A predicted still may
reference one IDR item through a required `pred` link.

Playback applies signed or unsigned composition offsets, skips non-output
samples and converts delays to milliseconds. Whole-track repeats can end
on a sample boundary during the final play. Other edits, track transforms,
auxiliary tracks, fragmented movies, B pictures and multiple active
references remain unsupported.

Simple HEVC Mini files use the same color and orientation pipeline as
ordinary stills. Mini alpha, HDR metadata, ICC, EXIF and XMP chunks are
unsupported. See the [Imazen and FFmpeg checks](../../benchmark/results/heif-sequences-and-large-photos-2026-12-14.md).

## Measured compatibility snapshot (2026-08-08)

The reproducible compatibility corpus contains 25 HEIC/HEIF files. It covers
iPhone 7, 12 Pro, and 13/13 Pro camera output across iOS 11.0.3 and several iOS
16 releases; Xiaomi, Samsung, Nokia, libheif, and x265 encoders; direct and grid
primaries; Main, Main Still Picture, Main 10, and Range Extensions; both color
ranges; sRGB and Display P3; `irot`, `imir`, and `clap`; and valid SDR primaries
beside gain-map, depth, spatial, thumbnail, or alpha items.

Each PureJsImage decode runs in a fresh process with a 512 MiB RSS limit.
ImageMagick 7.1.2 with libheif 1.20.2 independently validates metadata and
displayed pixels. The 200 MP case uses libheif's thumbnailer plus a streaming
PNG downscale because ImageMagick's system pixel-cache policy cannot
materialize that 199.8 MP frame.

The August 2026 run recorded these results. It predates the alpha and preview changes.

- 18 compatible
- 6 explicitly unsupported
- 1 incorrect-pixels result
- 0 unexpected exceptions
- 0 invalid inputs, timeouts, or excessive-memory results

The compatible set includes iPhone 7/12/13 grids, Apple depth and HDR gain-map
companions beside valid SDR primaries, Xiaomi and Samsung grids, a Vision Pro
spatial primary, clean-aperture and mirrored libheif/iPhone cases, and the 200 MP
Samsung file. The 200 MP full decode peaks at 401.8 MiB RSS and matches the
independent downscaled pixels at 0.030091 normalized sRGB RMSE.

Deterministic color-matrix resolution advances all nine formerly blocked cases.
Six now match the displayed oracle within the unchanged 0.035 RMSE limit. The
libheif example reaches a later 0.035339 displayed-pixel discrepancy, and two
Nokia files reach explicit slice-segmentation failures. Inputs outside the
narrow ICC/SDR Main or Main Still Picture 4:2:0 evidence policy remain
explicitly unsupported instead of silently assuming BT.601 or BT.709.

The `hvcC` array-completeness bit is parsed correctly. The clean-aperture
libheif file now matches at 0.001507 RMSE after applying its SPS conformance
window. That run rejected the alpha fixture. The Main 10/PQ path matched
ImageMagick/libheif at
0.001007 RMSE under the documented hard-clipped 8-bit compatibility policy.

See `benchmark/results/heif-compatibility-2026-08-08.md` for the complete
per-file matrix. No new HEVC syntax was added while producing this baseline.

## Scope decisions

- [x] Prioritize decode for user-upload workflows, including photos uploaded
  from iPhones, photo libraries, and messaging services
- [x] Implement one shared internal codec for `.heif` and `.heic`; the public
  `experimentalHeicCodec` and `experimentalHeifCodec` names alias that decoder
- [x] Scope the first release to HEVC-coded still images in HEIF containers
- [x] Keep AV1-coded AVIF in the existing `avifCodec` rather than routing it
  through the HEIF public surface
- [x] Do not implement HEIF or HEIC encoding, container writing, or public
  `.heif()` / `.heic()` output APIs
- [x] Publish HEIF/HEIC only through the experimental direct import and exclude
  it from the root export, `allCodecs`, and automatic demo registration
- [x] Ship the implementation in the npm package without automatically
  registering or activating it when HEIF/HEIC input is detected
- [x] State that MIT copyright permission grants no third-party HEVC patent
  rights and that users must assess obligations for their own use
- [x] Keep all non-PureJsImage decoders and encoders as development-only fixture
  oracles; the published package must retain no runtime dependencies

## Encoding is not planned

HEIF/HEIC encoding is a non-goal, not a later phase of this plan. PureJsImage
will not expose HEIF/HEIC output, container writing, transcoding-to-HEIC, or an
HEVC encoder. Decoded HEIF/HEIC uploads can instead be written with an existing
JPEG, PNG, WebP, TIFF, or eventual AVIF encoder.

## Group 0: shared container foundation

These tasks should happen before HEVC pixel work. They prevent the HEIF and
AVIF codecs from growing separate parsers for the same hostile container.

- [x] Bounded ISO Base Media File Format box parsing exists in the AVIF codec
- [x] Existing AVIF parsing covers item information, primary-item selection,
  item locations, `idat`/`mdat` extents, properties, references, grids, alpha
  relationships, color information, and rotation
- [x] Extract bounded box traversal, brand parsing, checked offsets, and sized
  integers into an internal ISOBMFF module with format-neutral types, limits,
  and error context
- [x] Extract shared primary-item, item-info, item-location,
  property-association, and item-reference parsing while retaining typed
  codec-specific property decoders
- [x] Preserve the current AVIF behavior and fixture coverage through that
  extraction
- [x] Detect the common HEIF and HEVC brand families without trusting filename
  extensions or MIME types
- [x] Accept compatible generic HEIF/MIAF brands when the primary item and its
  required properties identify a supported HEVC still image
- [x] Reject AVIF, unsupported coded-image item types, protected items, external
  data references, and malformed brand/property combinations explicitly
- [x] Parse `hvc1` image items and their required `hvcC` decoder configuration
- [x] Inspect `grid` primary items and validate their tile references, geometry,
  and consistent HEVC decoder configurations without claiming pixel decode
- [x] Parse HEVC configuration arrays and length-prefixed VPS, SPS, PPS, and
  image-item NAL units with strict extent and count limits
- [x] Parse the hvcC array-completeness bit independently from its reserved bit
- [x] Support multiple extents without concatenating the complete compressed
  item when a bounded reader can traverse them directly
- [x] Parse and validate `imir` mirror and `clap` clean-aperture properties,
  including transform order, aperture bounds, display dimensions, and composed
  orientation metadata
- [ ] Add the remaining properties needed by the common-decode group below

## Group 1: common still-image decode — required for v1

This group defines the minimum support that can reasonably be called HEIC
upload support. It targets the primary photograph and its intended SDR display,
not every auxiliary asset stored beside it.

### Primary image and layout

- [x] Select and decode one declared primary image
- [x] Decode a directly coded `hvc1` primary item
- [x] Decode `grid` derived images and validate every tile reference, tile
  geometry, edge crop, and final canvas extent
- [x] Decode grid tiles directly into the requested crop/resize workflow rather
  than first assembling a source-sized RGBA canvas
- [x] Reconstruct independent raster-order slice segments within one coded HEVC picture
- [x] Apply `irot`, `imir`, and `clap` in the defined order
- [x] Independently validate displayed real-world `imir` and `clap` pixels
- [x] Return display dimensions after clean-aperture and orientation transforms
- [x] Define and test precedence between native HEIF transforms and EXIF
  orientation so a photo is never rotated twice

### Common HEVC profiles and samples

- [x] HEVC Main and Main Still Picture profile decode for 8-bit YUV 4:2:0
- [x] HEVC Main 10 profile reconstruction for 10-bit YUV 4:2:0
- [x] Claim displayed Main 10/PQ compatibility only for the independently
  validated 8-bit display policy documented below; HLG is not yet promoted
- [ ] VPS, SPS, PPS, NAL-unit, picture, and slice-header syntax required by
  supported still pictures
- [x] Implement bounded EBSP-to-RBSP validation and parse common SPS and PPS
  syntax through exact RBSP trailing bits, including coding-tree geometry,
  scaling lists, reference-picture sets, VUI/HRD, PCM, tile layout, deblocking,
  and slice-header control flags
- [x] Inspect IDR, non-IDR intra and supported P slice headers, resolve their PPS and SPS, bound CTB
  addresses and entry-point offsets, and validate ordering across multiple
  slices without reading the CABAC payload
- [x] CABAC context initialization, binary arithmetic decoding, bypass bins,
  and termination with strict end-of-stream checks
- [x] Coding-tree-unit and coding-unit partition reconstruction
- [x] Planar, DC, and angular intra prediction for luma and chroma
- [x] Transform-unit parsing, inverse quantization, inverse transforms, and
  residual reconstruction for supported transform sizes
- [x] Default and signaled scaling lists used by the target profiles
- [x] Deblocking and sample-adaptive offset filtering before releasing pixels
- [x] Parse `transform_skip_flag` only for 4x4 transform blocks, matching the
  default `Log2MaxTransformSkipSize` of 2
- [ ] Constrained intra prediction, PCM, and other tools that valid
  target-profile still images can signal
- [x] Entropy-coding synchronization and WPP entry-point offsets used by Apple
  Main Still Picture tiles
- [ ] Tiles within a coded picture, dependent slice segments, and their
  entry-point layouts
- [ ] Complete chroma-location, limited/full-range, and odd-dimension handling
  without off-by-one reads or color-plane shifts
- [x] Reject unsupported prediction structures and multilayer NAL units
- [x] Reject profiles outside Main, Main 10, Main Still Picture and selected
  Range Extensions combinations. Reject unsupported SPS/PPS
  multilayer, 3D, screen-content, or unspecified extensions explicitly in the
  inspection path

### Color and output

- [x] Parse `colr` properties containing `nclx`, restricted ICC (`rICC`), and
  unrestricted ICC (`prof`) data
- [x] Correctly render the compatible sRGB and Display P3 cases to the
  pipeline's declared output color space
- [x] Resolve matching explicit nclx/VUI matrices, and resolve absent or
  unspecified matrices only for the pinned SDR/ICC Main, Main Still Picture,
  or compatible Range Extensions 4:2:0/4:4:4 HEVC-family evidence policy. Reject
  conflicts and ambiguity explicitly
- [x] Convert 8-bit YUV to pipeline pixel blocks without a duplicate full-frame
  RGB or RGBA allocation
- [x] Match the Main 10/PQ displayed SDR oracle at 0.001007 normalized RMSE
  using signaled-matrix conversion, nearest 4:2:0 chroma, 8-bit rounding, and
  hard clipping while preserving PQ code values
- [x] Preserve opaque, binary-alpha, and partial-alpha values when a supported
  same-dimension auxiliary alpha item is present
- [x] Decode a valid SDR base image even when unsupported depth, matte, or gain
  map auxiliary items are also present, with invalid auxiliary payloads proving
  that `pitm` primary selection wins
- [x] Return stable metadata for width, height, bit depth, alpha, frame count,
  primary item, color description, and orientation
- [x] Expose `.heif` and `.heic` detection through the normal image pipeline only
  after the experimental codec is explicitly imported and registered

### Common metadata

- [x] Parse bounded EXIF item extents and expose the metadata fields supported
  by PureJsImage
- [x] Parse bounded XMP MIME items without making XMP parsing necessary for
  pixel decode
- [x] Ignore unknown non-essential metadata and auxiliary items safely while
  decoding a valid SDR primary
- [x] Preserve compatible EXIF and ICC metadata according to explicit caller
  options and output-codec support, with stripping as the default
- [x] Preserve XMP metadata when explicitly requested

## Group 2: common compatibility improvements — should have

These features are regularly encountered, but a correct primary SDR image can
ship before all of them are complete.

- [x] Same-dimension auxiliary alpha for a directly coded `hvc1` primary,
  including monochrome HEVC alpha items
- [x] Independent-dimension auxiliary alpha and matching grid auxiliary alpha;
  a grid alpha item on a direct primary stays unsupported
- [x] Explicit `resolutionLevel` selection for thumbnails linked to the primary by `thmb`
- [x] Identity-derived images (`iden`) without recursive-reference loops
- [x] Uncompressed `unci` stills for 8-bit and packed sub-byte RGB with
  component, pixel, mixed, row, and packed interleave
- [x] zlib and deflate generic compression for uncompressed stills, including
  tiled icef extents; brotli and compressed unit type 3 stay unsupported
- [ ] Pixel aspect ratio (`pasp`) and additional display-aperture behavior
- [x] PQ 10-bit inputs with a documented libheif-compatible 8-bit display
  policy: preserve PQ code values, apply the signaled YCbCr matrix with nearest
  4:2:0 chroma, round to 8-bit, and hard-clip to the SDR display gamut
- [ ] Independently validate HLG displayed pixels; its existing linear-light
  BT.2020-to-sRGB Reinhard path remains unit-tested but is not corpus-promoted
- [ ] Optional higher-precision output when the core pixel model supports more
  than 8 bits per channel
- [x] Full and limited range 8-bit monochrome HEVC intra stills
- [ ] Higher bit depth monochrome primary images
- [ ] Additional MIAF-conformant brands and constraints
- [ ] Multiple top-level still images with explicit index selection while
  retaining primary-image decode as the default
- [x] Metadata-only inspection without parsing or allocating HEVC coefficient
  or sample state

## Group 3: nice to have later

These improve photo-library fidelity or specialist compatibility, but are not
required for the normal upload-to-resize workflow.

- [ ] Apple HDR gain-map discovery and reconstruction
- [ ] ISO 21496 gain-map and HEIF tone-map (`tmap`) derived-image support
- [ ] Preserve a backward-compatible SDR base when gain-map reconstruction is
  unavailable
- [ ] Auxiliary depth and disparity image discovery and opt-in extraction
- [ ] Portrait-effects, semantic-segmentation, and other auxiliary matte access
- [ ] Overlay-derived images (`iovl`)
- [x] HEVC Range Extensions 8-bit 4:4:4 and 10-bit 4:2:0 intra stills
- [ ] HEVC Range Extension 4:2:2 chroma formats
- [x] Simple HEVC Mini (`mini`) stills with compact or extended dimensions
- [ ] Twelve-bit and higher-precision HEVC still images
- [ ] Lossless HEVC still-image modes
- [ ] Region-of-interest APIs for independently addressable tiles

### Timed sequences

- [x] Select visible frames and linked thumbnail tracks
- [x] Export animation with composition offsets, variable delays and simple loops
- [x] Decode single-reference P pictures with motion compensation and deblocking
- [ ] General edit lists, B pictures and multiple active references

## Group 4: explicitly skip for the initial codec

These unchecked items are deliberate non-goals for v1 and v1 compatibility
work. Their absence should be documented and detected cleanly.

- [ ] Live Photo paired video/audio assets
- [ ] General burst, stereo, multilayer and multi-view presentation semantics
- [ ] AVC-, JPEG-, VVC-, EVC-, or other non-HEVC image payloads exposed through
  `heifCodec`
- [ ] Encrypted or otherwise protected image items
- [ ] External item data references or network-backed extents
- [ ] Editing-history interpretation and vendor-private photo-library data
- [ ] A generic API that exposes every item and relationship in the container

## Decode memory and safety contract

- [ ] Treat every box, item, property, NAL unit, parameter set, slice, tile,
  entropy read, and arithmetic operation as hostile input
- [ ] Validate dimensions, chroma geometry, bit depth, CTU counts, tile and slice
  boundaries, transform sizes, coefficient counts, and decoded-byte budgets
  before allocation or indexing
- [ ] Reject recursive derived-image graphs, duplicate/conflicting required
  properties, overlapping invalid extents, and allocation-size overflow
- [ ] Bound compressed input, metadata, image count, item count, property count,
  reference count, NAL count, dimensions, pixels, and working memory separately
- [ ] Reconstruct a directly coded image in bounded CTU rows, retaining only the
  neighboring samples and filter state required by HEVC
- [ ] Retain compact coefficient or syntax state only where the bitstream
  requires it; do not make a full RGBA source bitmap the decoder boundary
- [x] Read and reconstruct only grid tiles intersecting the requested region,
  including the corresponding tiles of a matching alpha grid
- [ ] Decode grids tile-by-tile and release a tile as soon as it cannot
  contribute to the requested output
- [ ] Push crop and downscale requirements into grid selection and HEVC sample
  reconstruction wherever correctness permits
- [ ] Account for concurrent YUV planes, reference rows, filter rows, alpha,
  color conversion, resize state, output buffers, and compressed output in the
  working-memory limit
- [ ] Benchmark any temporary full-frame fallback as a separate, explicit path;
  it must not define the primary Lambda workflow

## Decode tests, fixtures, and benchmarks

- [x] Pin redistributable or reproducibly downloadable fixtures from multiple
  iPhone/iOS generations and at least two independent non-Apple encoders
- [x] Cover landscape and portrait orientation, mirrored orientation, grids,
  odd dimensions, crop apertures, sRGB, Display P3, 8-bit Main, and 10-bit Main
- [x] Cover auxiliary alpha, EXIF, XMP, ICC, thumbnails, unsupported auxiliary
  data, HDR base images, and gain maps as their groups are implemented
- [x] Record fixture provenance, encoder, brands, item graph, profile, bit depth,
  chroma format, color metadata, dimensions, and checksums in the corpus
- [x] Validate metadata against independent development-only parsers
- [x] Validate supported iPhone benchmark pixels against an independent
  HEIF/HEVC oracle with documented tolerances for color conversion, resizing,
  and lossy JPEG output
- [x] Verify every benchmark output before recording timing or memory results
- [x] Benchmark metadata, full HEIC-to-PNG decode, auto-oriented
  resize-to-JPEG, and crop-resize-to-PNG workflows in isolated processes
- [ ] Add distinct raw full-decode and full-size HEIC-to-JPEG workflows
- [x] Measure cold and warm absolute peak RSS, RSS delta, external memory, and
  ArrayBuffer memory on realistic phone-photo dimensions
- [x] Include large single-image and multi-tile inputs that expose source-sized
  intermediate allocations
- [ ] Add malformed-box, extent, item-graph, `hvcC`, parameter-set, slice,
  CABAC, coefficient, tile, and decompression-bomb regression fixtures
- [ ] Run coverage-guided fuzzing with strict time, allocation, and output limits

## Decode v1 is complete when

- [ ] Group 0 and Group 1 are implemented and covered by pinned fixtures
- [ ] Unsupported Group 2-4 inputs fail explicitly or return the correct SDR
  primary image when the unsupported item is non-essential
- [ ] The primary crop/resize workflow has bounded memory for direct and grid
  HEVC images
- [ ] Independent oracles confirm dimensions, orientation, color, alpha, and
  decoded pixels
- [x] `npm run check` and the isolated HEIC fixture/benchmark verification pass

## Standards and platform references

- [ISO/IEC 23008-12:2025 — Image File Format](https://www.iso.org/standard/89035.html)
- [ISO/IEC 23008-2:2025 — High efficiency video coding](https://www.iso.org/standard/90502.html)
- [ISO/IEC 23000-22:2025 — Multi-image application format](https://www.iso.org/standard/87576.html)
- [Apple: HEIC image properties](https://developer.apple.com/documentation/imageio/heic-image-properties)
- [Apple: Applying Apple HDR effect to your photos](https://developer.apple.com/documentation/appkit/applying-apple-hdr-effect-to-your-photos)
- [Apple WWDC24: Use HDR for dynamic image experiences in your app](https://developer.apple.com/videos/play/wwdc2024/10177/)
