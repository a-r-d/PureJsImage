<!-- Generated from capabilities/manifest.json by npm run capabilities:generate. Do not edit directly. -->
# AVIF codec support

This document is the capability contract for PureJsImage's first-party AVIF
codec. A checked item is implemented in the current code. An unchecked item is
planned and must not be presented as supported until its output is independently
validated. The correctness section records the current fixture and benchmark
coverage.

## Scope decisions

- [x] Implement AVIF and AV1 in this repository without a production codec
  dependency, native library, or WebAssembly module
- [x] Keep independent AVIF implementations as development-only research,
  fixture, and benchmark oracles
- [x] Make metadata inspection available without decoding AV1 pixels
- [x] Prioritize static still-image decode before animation
- [x] Prioritize opaque 8-bit Main Profile YUV 4:2:0 photographs before
  high-bit-depth, alpha, and uncommon chroma layouts
- [x] Return explicit unsupported errors for features outside the implemented
  pixel path rather than fabricating a normal-looking image
- [x] Treat bounded-memory AVIF-to-resize and AVIF-to-AVIF workflows as the
  long-term AWS Lambda architecture target
- [x] Implement the initial constrained AVIF encoder
- [x] Publish AVIF read support as `Yes` for common still-image workflows while
  keeping uncommon AV1 syntax and general motion compensation out of scope

## Decode

### Detection and ISOBMFF container

- [x] Content detection through an `ftyp` box declaring `avif` or `avis`
- [x] Explicit `avifCodec` registration and automatic detection through the
  configured library instance
- [x] 32-bit box sizes, extended 64-bit sizes, and boxes extending to the end
  of their parent
- [x] `uuid` box header sizing
- [x] Validated parent bounds, safe-integer offsets, box counts, and metadata
  payload limits
- [x] Required `ftyp` and `meta` discovery
- [x] Primary-item selection through `pitm`
- [x] Item information through version 2 and 3 `infe` entries in `iinf`
- [x] Item properties and associations through `ipco` and `ipma`
- [x] Item references through version 0 and 1 `iref`
- [x] Item locations through version 0-2 `iloc`
- [x] File-relative `mdat` item extents
- [x] `idat`-relative item extents
- [x] Multiple extents per coded item
- [x] Bounded extraction with overlap, truncation, overflow, and extent-source
  validation
- [ ] Incremental AV1 item reads without concatenating multi-extent payloads
- [ ] Multiple `meta` boxes or fragmented media representations
- [ ] External data references

### Metadata and item relationships

- [x] Primary `av01` image items
- [x] Grid item dimensions, rows, columns, and `dimg` tile relationships during
  metadata and bitstream inspection
- [x] Alpha auxiliary-item discovery through `auxl` and the standard alpha
  `auxC` identifiers
- [x] Spatial extents through `ispe`
- [x] Standard and extended `pixi` channel-depth parsing
- [x] AV1 configuration through `av1C`
- [x] NCLX color primaries, transfer characteristics, matrix coefficients, and
  full-range signaling
- [x] ICC-profile presence through `prof` and `rICC`
- [x] Rotation through `irot` and conversion to pipeline orientation metadata
- [x] Width, height, alpha presence, bit depth, chroma subsampling, AV1 profile,
  color-space description, frame count, and orientation reporting
- [x] Cross-check `pixi` bit depth against `av1C`
- [x] Cross-check `av1C` profile, bit depth, chroma, level, and tier against the
  authoritative AV1 sequence header during bitstream inspection
- [x] Pixel decoding and composition of compatible opaque grid items
- [x] Pixel decoding and composition of compatible alpha auxiliary items
- [x] Validated integer-dimension clean-aperture cropping through `clap` with
  exact integer or half-integer sample origins; other fractions remain unsupported
- [x] Mirroring through `imir`, ordered `clap`/`irot`/`imir` validation, and
  composition into pipeline orientation metadata
- [ ] Pixel-aspect-ratio and other transformative item properties
- [x] ISO 21496-1 gain-map metadata, `dimg` relationships, and preferred
  alternative selection through `altr` entity groups
- [x] Explicit `purejsimage/hdr` exact-rational inspection, item extraction,
  SDR-base and HDR-base caller-selected linear gain-map rendering for matching declared
  sRGB or Display P3 primaries, paired transforms, and explicit cross-primary rejection
- [ ] Depth maps, thumbnails, overlays, derived images other than grids and
  compatible gain maps, and other auxiliary-image semantics
- [x] EXIF item discovery and opt-in preservation through `keepExif()`
- [x] For still images without `irot` or `imir`, `autoOrient()` uses EXIF
  orientation 1–8 from the primary image. Native transforms take priority.
- [x] Still images with neither a native transform nor EXIF orientation can
  use `tiff:Orientation` from one uncompressed `application/rdf+xml` XMP
  item up to 64 KiB linked to the primary image by `cdsc`.
- [x] Read a single uncompressed `application/rdf+xml` item linked to the primary
  still with `readXmp()` from `purejsimage/photo-metadata` (UTF-8, up to 65,504 bytes)
- [ ] Compressed, multiple or animated XMP packets
- [x] Compatible RGB matrix/TRC ICC profile parsing, color-managed conversion,
  and opt-in preservation through `keepIcc()`
- [x] Metadata stripping by default and explicit EXIF and ICC preservation controls
  when re-encoding

### AV1 low-overhead bitstream inspection

- [x] Low-overhead OBU headers with explicit LEB128 payload sizes
- [x] Temporal and spatial OBU extension identifiers
- [x] Sequence-header discovery and uniqueness validation
- [x] Reduced still-picture sequence headers
- [x] AV1 profile, level, tier, bit depth, monochrome, chroma subsampling,
  color configuration, operating points, and coded dimensions
- [x] Sequence feature flags needed by the still decoder, including 64/128
  superblocks, filter-intra, intra-edge filtering, CDEF, restoration, and
  super-resolution signaling
- [x] Preservation of bounded OBU payload ranges for later frame parsing
- [x] Compatible non-reduced sequence headers with one operating point,
  `still_picture=0`, and one shown key frame at maximum or explicitly overridden dimensions
- [x] Decoder-model timing, fixed and variable picture intervals, buffer removal
  times and frame IDs on independently decodable shown key frames
- [x] Select an operating point with `a1op` for independent spatial layers with
  separate buffer removal times
- [x] Decode dimension overrides on supported dependent spatial layers
- [ ] General temporal scalability
- [ ] Annex B AV1 byte streams
- [ ] Unrestricted inter-frame and general video decoding
### Implemented restricted still-image path

- [x] One complete AV1 frame OBU or one frame-header OBU followed by complete
  contiguous tile-group OBUs per coded image item
- [x] Reduced still-picture headers and compatible non-reduced shown key frames
- [x] AV1 Main, High, and Professional Profiles with 8-bit monochrome, YUV
  4:2:0, YUV 4:2:2, and YUV 4:4:4 output
- [x] Coded-lossless 10-bit and 12-bit YUV 4:2:0 and YUV 4:4:4 output with
  native high-depth planes and explicit conversion to RGBA
- [x] Lossless and lossy quantization paths used by the permanent fixtures
- [x] 64x64 and 128x128 superblocks
- [x] Complete compatible lossy 8-bit and coded-lossless high-bit-depth
  multi-tile frames in one frame OBU, plus compatible 8-bit frames split
  across complete contiguous tile-group OBUs
- [x] Range-coded symbol decoding with adaptive CDF updates and final-state
  validation
- [x] Skip signaling, keyframe intra modes, angle deltas, transform selection,
  and coefficient contexts
- [x] Coefficient all-zero contexts use full coded block dimensions across
  bounded reconstruction chunks, and palette-mode signaling retains its
  above-size context across 64-pixel row boundaries
- [x] `NONE`, `SPLIT`, horizontal, vertical, horizontal-4, vertical-4, and
  tip-split intra partition traversal
- [x] Exact structural top-right and bottom-left edge availability across the
  partition tree and at superblock/frame boundaries
- [x] DC, vertical, horizontal, all directional, smooth, Paeth, and
  filter-intra prediction modes used by common photographic input
- [x] Chroma-from-luma prediction
- [x] Intra-edge filtering and edge upsampling
- [x] Square and rectangular transform traversal through 64x64
- [x] DCT, ADST, flipped-ADST, and identity inverse-transform combinations
  needed by the permanent common-photo corpus
- [x] Lossless 4x4 Walsh-Hadamard inverse transforms
- [x] Nonzero coefficient reconstruction in quantizer contexts 0, 1, 2, and 3
- [x] 8-bit, 10-bit, and 12-bit dequantization and inverse transforms using the
  normative depth-specific AV1 lookup tables
- [x] Quantization-matrix reconstruction for every supported two-dimensional
  transform size, including flat level 15 matrices
- [x] Matrix lookup in the inverse-transform kernels' coefficient-axis order,
  including AV1's adjusted 32x32 matrix dimensions for 64-point transforms
- [x] Block delta-Q reconstruction in the supported one-tile intra-only path
- [x] Odd-dimension edge clipping without decoding transforms outside the coded
  frame
- [x] Monochrome replication, direct YUV 4:4:4 sampling, horizontal YUV 4:2:2
  interpolation, bilinear YUV 4:2:0 sampling, and container-signaled NCLX
  conversion to RGBA, including the full-range identity color transform
- [x] Decode full-range 8-bit 4:4:4 SDR YCgCo (matrix 8). Other YCgCo
  color layouts return `UNSUPPORTED_OPERATION`.
- [x] Linear and extended-sRGB plus linear BT.2020 NCLX conversion to sRGB,
  and compatible RGB matrix/TRC ICC conversion to sRGB
- [x] Compatible same-size, single-channel ISO gain-map composition in linear
  light for HDR base images with an SDR alternate
- [x] Straight and premultiplied alpha auxiliary composition using full-range
  8-bit monochrome alpha, including normalization to straight RGBA output
- [x] Opaque image grids with consistent independently coded tile dimensions
  and cropped right or bottom edge tiles
- [x] Public crop, resize, AVIF-to-PNG, AVIF-to-JPEG, AVIF-to-WebP, and
  AVIF-to-other-implemented-codec pipelines after frame reconstruction
- [x] Multiple independently decoded AV1 tiles
- [ ] Tile-list OBUs or partial, overlapping, reordered, or missing tile groups
- [x] Alpha-bearing image grids
- [x] Skipped intra block copy with adaptive integer motion-vector coding
- [x] Residual intra-block-copy transform partitions, transform types,
  coefficients, inverse transforms, and reconstruction used by the pinned
  monochrome fixture
- [x] Full-block transform-size contexts, nearest reference-motion candidate
  stacks, and subsampled bilinear chroma prediction used by four pinned
  Microsoft still-picture intra-block-copy frames
- [x] Decode transform-depth symbols for skipped intra blocks when transform-size
  selection is enabled
- [ ] Other intra-block-copy and screen-content tools outside pinned syntax
- [x] Clear palette contexts after intra-block-copy blocks and honor block
  delta-Q state in the restricted one-tile path
- [x] Spatial segment-ID decoding for frame-independent intra-only maps using
  the adaptive AV1 segment CDF and neighboring segment predictor
- [x] Segment-specific alternate quantizers, reduced transform-set CDFs, and
  luma/chroma loop-filter adjustments
- [x] Reject pre-skip reference-frame, skip, and global-motion segment features
  plus mixed lossless/lossy segment combinations before reconstruction
- [ ] Temporal segmentation updates, delta loop filters, and segmentation plus
  block delta-Q combinations outside the pinned intra-only subset
- [ ] Every legal transform-size, transform-type, coefficient-context, and
  quantizer-context combination
- [x] Normative eight-tap horizontal super-resolution for filter-free one-tile
  8-bit frames
- [x] Film grain synthesis

### In-loop filtering and restoration

- [x] Parse loop-filter header syntax sufficiently to remain synchronized
- [x] Parse CDEF header syntax and per-unit CDEF indexes
- [x] Parse restoration types and restoration-unit sizes
- [x] Consume none, Wiener, self-guided, and switchable restoration-unit syntax
- [x] Maintain Wiener and self-guided reference parameters while reading units
- [x] Apply the AV1 deblocking loop filter for the supported intra-only frame
  state, including luma/chroma strengths, transform edges, wide/narrow filters,
  odd dimensions, and frame boundaries
- [x] Apply CDEF to luma and chroma planes with directional strength adjustment
  and frame-edge sample availability
- [x] Apply Wiener loop restoration with stripe-aware deblocked/CDEF source
  selection
- [x] Apply self-guided loop restoration with stripe-aware source selection
- [x] Apply filters in deblock, CDEF, then loop-restoration order when
  super-resolution is not signaled
- [x] Apply super-resolution between CDEF and loop restoration for filtered
  frames
- [x] Match dav1d and libaom post-filter YUV pixels exactly for deterministic
  disabled, deblock, luma/chroma CDEF, Wiener, self-guided, odd-dimension,
  frame-edge, multiple-restoration-unit, and filtered super-resolution
  fixtures; the numeric tolerance is zero
- [x] Apply deblocking, CDEF, and restoration once across a complete lossy
  multi-tile frame and match agreeing dav1d and libaom native YUV byte for byte

The two full-size Kodak and Fox photographic fixtures receive the complete
post-filter pipeline and match agreeing dav1d and libaom native YUV byte for
byte. The full-size tolerance remains zero.

### Additional still-image compatibility

- [x] 8-bit monochrome
- [x] Coded-lossless and filter-free lossy 10-bit and 12-bit YUV 4:2:0
- [x] 8-bit YUV 4:2:2
- [x] Filter-free lossy 10-bit and 12-bit YUV 4:2:2
- [x] 8-bit YUV 4:4:4
- [x] Coded-lossless and filter-free lossy 10-bit and 12-bit YUV 4:4:4
  identity-color decode, including compatible coded-lossless multi-tile frames
- [x] Lossy 10-bit YUV 4:4:4 decode with filter-free output and compatible
  deblocking, CDEF, and Wiener restoration
- [x] Filtered lossy 10-bit YUV 4:2:0 and 4:2:2 with compatible deblocking,
  CDEF, and Wiener restoration, plus self-guided-restored lossy 10-bit YUV 4:2:0
  and YUV 4:4:4
- [x] Filtered lossy 12-bit YUV 4:2:0 with compatible deblocking, CDEF, and
  Wiener or self-guided restoration
- [x] Filtered lossy 12-bit YUV 4:2:2 and YUV 4:4:4 with compatible deblocking
  and CDEF
- [x] Filtered lossy 12-bit YUV 4:2:2 with deblocking plus mixed self-guided
  luma and Wiener chroma restoration, and YUV 4:4:4 with deblocking plus
  self-guided luma restoration
- [x] Filtered lossy 12-bit 642x386 YUV 4:2:2 with all-plane Wiener or
  self-guided restoration and YUV 4:4:4 with mixed self-guided, Wiener, and
  switchable plane restoration
- [x] Apply deblocking, CDEF, and restoration in normative order across
  multiple 256-sample restoration units and partial right/bottom frame edges
- [ ] Other high-depth post-filter combinations outside the pinned YUV 4:2:0
  and 642x386 YUV 4:2:2/4:4:4 restoration matrix
- [x] Full-range high-bit-depth reconstruction without premature truncation
  before conversion to 8-bit display output or 16-bit SDR samples
- [x] Compatible full-range 8-bit monochrome alpha auxiliaries
- [x] Premultiplied-alpha signaling and normalization to straight RGBA
- [x] Multi-item opaque grids with cropped right and bottom edge composition
- [x] Compatible non-reduced shown key frames, including selected key-frame
  dimension overrides below the sequence maximum
- [x] One still frame stored as a frame-header OBU followed by multiple complete
  contiguous tile-group OBUs
- [x] Explicit lsel spatial-layer selection from a1lx-indexed multi-frame items
  when the selected output is an independently decodable shown key frame, including
  a lower-resolution base layer with a frame-dimension override
- [x] Decode dependent still layers in increasing spatial order up to the
  selected output. When no layer is selected, decode the highest shown layer.
  Each dependent layer must have one tile. Equal-size and scaled references
  can also occur in color and alpha grid cells. Scaled single-reference motion
  supports sub-8x8 blocks and overlapped motion.
- [ ] Scaled compound prediction, dependent gain-map cells and output of
  all intermediate layers in one request
- [x] Convert compatible PQ and HLG NCLX signaling directly to tone-mapped SDR
  RGBA unless a compatible SDR gain-map alternate is selected
- [x] Rec.2020/PQ NCLX matrix 10 constant-luminance conversion
- [ ] Broader ICC-managed conversion

### Animation

- [x] Detect the `avis` sequence brand and avoid reporting a false one-frame
  metadata count or silently decoding its primary still item
- [x] Parse AVIF tracks and sample tables with bounded counts, exact cross-timescale
  timing alignment, sample extents, sync-sample indices, and color/alpha relationships
- [x] Use `frame` to select a key frame or a supported dependent frame.
  Out-of-range selections fail. Unsupported prediction returns `UNSUPPORTED_OPERATION`.
- [x] Accept only single full-duration identity edit lists and explicitly reject
  trimmed animation edits and track-level clean apertures
- [x] Use `animated: true` to iterate color and alpha frames and transcode to
  AVIF, APNG, GIF or WebP. Use `frameRange` to select a contiguous range and
  `delayMs` to override delays. Each track starts at its own preceding sync point.
- [x] Decode single-tile inter frames with intra blocks and supported
  single-reference or compound prediction. Unscaled single-reference
  blocks can be as small as 4x4.
  Supported modes include new, nearest and near vectors, integer and
  fractional translation, switchable interpolation, local warp, overlapped
  motion compensation and deblocking.
- [x] Decode up to eight hidden reference pictures per sample on each
  track before a displayed frame. Count each hidden color or alpha picture
  toward `maxAnimationPixels`. Keep up to eight reference slots per track.
- [x] Check frame IDs and reference order hints on supported hidden, repeated
  and dependent pictures. Reject stale references.
- [x] Decode new or referenced film-grain parameters on inter frames.
- [ ] Sequence changes between sync samples and super-resolution on inter frames
- [x] Match pinned dav1d and libaom motion samples, including direct seeks.
  Check encoded frame pixels, durations and repetition in Chromium WebCodecs.
- [x] Display a previously decoded showable frame with `show_existing_frame`
- [x] Honor track-level `prem` references to the aligned alpha track
- [x] Preserve sample durations and whole play counts, including indefinite
  repetition, subject to the destination format's timing precision
- [x] Use `animated: true` with `avif()` to encode AVIF. `loop` sets the total
  play count from 0 (forever) to 65535. Omit it to use the source play count.
  Zero delays become 1 ms. Other delays must fit a 32-bit media timescale
  and duration. The writer uses 32-bit sample offsets.
- [x] Decode compound motion and skip blocks, including average and distance
  weighting, difference masks and wedge masks.
- [x] Decode inter-intra predictions using DC, vertical, horizontal or smooth
  modes, including wedge masks on eligible blocks from 8x8 through 32x32.
- [ ] Nonidentity global motion, multi-tile inter frames, partial repeats
  and canvas composition

## Encode

### Initial constrained encoder target

- [x] Public `image.avif()` and `image.encode('avif')` APIs
- [x] AVIF `ftyp`, `meta`, item properties, item locations, and `mdat` writer
- [x] One color `av01` primary item, with an optional alpha auxiliary
- [x] Reduced still-picture AV1 sequence and one shown key frame
- [x] 8-bit Main Profile YUV 4:2:0
- [x] Gray, RGB, and RGBA pipeline input. Nonopaque RGBA preserves alpha by default.
  An explicit solid background flattens RGBA to opaque color.
- [x] Convert 8-bit RGB and RGBA to lossy 8-bit 4:2:0 with the BT.601
  matrix, sRGB transfer and BT.709 primaries. Use the BT.709 matrix for
  ordinary 4:4:4 and high-depth SDR YUV output.
- [x] Quality from 1 to 100 controls luma and chroma quantization
- [x] Use reversible 4x4 transforms in both lossless modes
- [x] In RGB lossless mode, compare DC, vertical and horizontal predictions
  using the current entropy costs. Predict red and blue detail from green
  when chroma-from-luma prediction reduces the cost.
- [x] For a single tile, reject widths above 4,096 pixels, heights above
  65,536 pixels and padded areas above 4,096 by 2,304 pixels
- [x] Deterministic valid output accepted by independent AVIF decoders
- [x] Write ISO gain maps with one or three channels on an 8-bit SDR or HDR
  base. Preserve straight alpha and exact ISO rationals. The base and alternate
  rendition must use matching sRGB or Display P3 primaries. See
  [AVIF gain-map output](../hdr-surgery.md#avif-output).
- [x] Output-size, PSNR, SSIM, SSIMULACRA2 and Butteraugli comparisons against Sharp and jSquash
- [ ] Further perceptual-quality benchmarks against rav1e and
  SVT-AV1

### Encoder compatibility improvements

- [x] Lossless monochrome alpha auxiliary with an `auxl` reference and alpha URN
- [x] Independent lossy alpha quality from 1 to 100 with bounded 64-row encoding
- [x] Lossless AV1 coding of the converted 4:2:0 planes with `lossless: true`
- [x] Use `avif({ lossless: 'rgb' })` for exact 8-bit RGB and alpha, including
  colors under transparent pixels. This mode stores full-range 4:4:4 with
  the identity matrix. Omit background, quality, effort and alpha options.
- [x] Use `avif({ chromaSubsampling: '444' })` for full-resolution lossy
  YUV 4:4:4. Lossy color defaults to `'420'`. Grayscale stays monochrome.
- [ ] YUV 4:2:2 output
- [x] Use `image.avif({ bitDepth: 12, lossless: 'rgb' })` for 12-bit RGB and alpha.
  Use `bitDepth: 10` for 10-bit output. Both depths also accept `lossless: true`
  for exact coding of the converted YUV 4:2:0 planes. Subsampling can change RGB.
  Gray, RGB and RGBA samples scale from their full 8-bit or 16-bit range.
  In these high-depth lossless modes, omit quality, effort and alpha.
- [x] Use `image.avif({ bitDepth: 10, quality: 85 })` for lossy 10-bit output.
  Choose 12 for 12-bit output. The default is 8. At all three depths, the
  encoder supports monochrome, 4:2:0 and 4:4:4, both effort levels and
  separate lossy alpha quality. By default, alpha is exact at the chosen depth.
  Animated output scales the 8-bit playback samples to that depth.
- [x] Use `encodeHdrAvif()` or `writeHdrAvif()` from `purejsimage/hdr` to write
  a 10-bit or 12-bit Rec. 2020 still with PQ or HLG. Pass packed linear float
  pixels or full-width blocks in sRGB, Display P3 or Rec. 2020. Straight alpha
  keeps its precision at the chosen depth. Optional `contentLightLevel` writes
  MaxCLL and MaxFALL in the AV1 stream and the container.
- [x] Use `image.hdrAvif({ displayBoost: 4 })` on an open gain map to encode its
  rendered light directly. See [HDR output](../hdr-surgery.md#avif-output).
- [ ] HDR animation and general ICC-based HDR encoding
- [x] Rate-distortion selection of 4x4 to 32x32 square partitions and transforms
- [x] DC, directional, smooth, Paeth and chroma-from-luma predictors
- [x] DCT, ADST and sparse luma identity transforms with quantization matrices
- [x] Two to eight luma or chroma palette colors on screened graphics blocks
- [x] Per-superblock delta-Q from local activity on photographic content
- [x] Deblocking and CDEF strength selection from bounded reconstruction samples
- [ ] Loop restoration search
- [x] Use `avif({ tileSize: 512 })` to encode a still as a grid. Choose a
  multiple of 64 from 64 to 2048. The encoder repeats edge pixels in partial
  cells and writes a matching alpha grid for RGBA without a background.
  Grid dimensions are limited to 256 rows and 256 columns, with 16-bit item
  IDs and 32-bit offsets. A 4:2:0 grid requires even width and height. Odd
  color grids default to 4:4:4 and reject explicit 4:2:0 or `lossless: true`.
- [x] Pass `threads: 4` when opening a large image in Node to encode up to four
  grid cells concurrently. Use a grid of at least 8 million pixels, at least two
  columns and a tile size of 256 or more. The default, smaller images, browsers,
  insufficient staging space and unavailable workers use sequential encoding.
  Some readers limit the number of items. Alpha adds a second grid. For example,
  Sharp accepted a 2049x3905 RGBA image with 512-pixel tiles and rejected its
  290-item version with 256-pixel tiles under the default libheif limit.
- [x] With `threads` above 1, Node can decode an ordinary AVIF grid with at
  least two columns and an output region of at least 8 million pixels. Up to
  four jobs share the work. PNG and AVIF destinations reserve the jobs for
  encoding. Gain maps and tone mapping use sequential decode.
- [x] Node can encode exact alpha alongside color for RGBA stills of at least
  2 million pixels. It starts one worker on the first nonopaque sample.
  Smaller images, explicit alpha quality and solid backgrounds skip this path.
- [ ] Multiple AV1 tiles in one encoded image item
- [x] EXIF item and compatible RGB ICC profile writing when explicitly preserved
- [x] Request `xmp: true` from `avifCodec.preservedMetadata()` and pass the
  returned `metadata.xmp` to the codec encoder to copy one uncompressed XMP
  packet up to 16 MiB. Ordinary pipeline output strips XMP.
- [x] Use `image.keepXmp().avif()` or `image.keepXmp().jpegxl()` to copy a
  nonempty, NUL-free UTF-8 XMP packet from a still AVIF, JPEG XL or explicitly
  enabled HEIF image. This copies the packet unchanged, including private data.
  The limit is 16 MiB. Orientation changes with a packet are unsupported.
- [x] Keep XMP across a batch of AVIF resize variants.
- [ ] In-place XMP editing
- [x] Encode a sequence of independent key frames from an animated pipeline.
  Keep the first sample as the still preview and align the alpha track with color.
- [x] Set `keyFrameInterval` to 2 through 65535 to reuse the preceding frame.
  The default of 1 writes independent key frames. Color and alpha share sync
  points. Both lossless modes skip unchanged blocks and code exact residuals.
- [x] For lossy inter frames, search up to eight pixels along each axis in
  8x8 blocks within a 64-row band. Use two-pixel steps for 4:2:0 and one
  pixel for 4:4:4 and grayscale. Inter prediction uses reconstructed samples.
  Frames in this mode skip post-filters. Alpha stays exact unless you set
  `alpha` to a separate quality.
- [ ] Animated grids

## Memory and execution contract

- [x] Metadata inspection reads bounded box payloads without decoding image
  pixels
- [x] Item extraction validates compressed byte ranges before allocation
- [x] Emit ordered blocks of up to 32 rows. Default output uses `rgba8`.
  Use `Image.open(input, { colorOutput: 'preserve' })` for full-range `rgba16`
  samples from 10-bit or 12-bit SDR stills and grids. Playback, gain maps and
  HDR tone mapping keep their 8-bit display output.
- [x] Configurable input-size, dimension, pixel-count, frame-count, and decoded
  byte limits are applied before public pixel decode
- [x] Retain full native planes when row decoding cannot handle a filter
  combination, including film grain, filtered super-resolution, intra block
  copy and motion prediction. A rotated alpha plane can also require full storage.
- [x] RGBA conversion emits requested regions in ordered 32-row blocks without
  retaining a source-sized RGBA bitmap
- [x] Check dimensions and byte ranges for every cell in an ordinary still grid.
  Read the cells intersecting a crop, including paired alpha. Interpolate
  4:2:0 and 4:2:2 chroma across cell boundaries. At a seam, read adjacent
  color cells as needed. Clamp at the visible grid edge before padding.
  Keep at most two 32-row strips in addition to the active cell row.
  Use full bitstream inspection to check unused AV1
  payloads. Gain maps and the grid accelerator still read all coded items.
- [x] Loop restoration writes through three delayed 4-row luma bands rather
  than allocating another padded full-frame YUV output
- [x] CDEF reads the deblocked planes directly and delays one 8-row luma
  output band to keep neighboring input samples available
- [x] Compatible opaque filter-free single-item frames reconstruct through
  reusable two-superblock YUV, prediction, palette, and coefficient-context
  rings, copying finalized bands before their storage is reused
- [x] Compatible filter-free single-tile super-resolution reuses bounded
  upscaled luma and chroma band buffers and retains the source chroma halo
  across reconstruction-ring reuse
- [x] Compatible aligned filter-free alpha auxiliaries reconstruct through a
  synchronized second row ring before per-block alpha composition
- [x] Compatible gain-map composition synchronizes bounded base and gain-map
  row decoders without retaining a source-sized RGBA frame
- [x] Every decoder path rejects coded payload plus conservatively estimated
  live working state above the 64 MiB codec limit
- [x] AVIF track sample counts are rejected against maxFrames before allocating
  duration, offset, size, description-index, or sync-sample arrays
- [x] Bound prediction and coefficient contexts to two superblock rows and
  keep palette entries only at adjacent edges. Eligible filtered 8-bit, 10-bit
  and 12-bit stills use rolling windows across tile columns, including aligned
  alpha. Images must be taller than two superblocks. Use the windows if they
  save at least 1 MiB or bring the estimate within the codec limit.
- [x] Count grid reconstruction scratch once for the active cell. Keep native
  planes and compressed payloads for the selected cells in the active row.
- [x] Write encoded animation samples in order. With inter prediction, keep one
  padded native reference picture per track. Retain sample tables for the container.
- [x] Encode one cell row at a time. Sequential encoding uses one encoder per
  column. Parallel encoding stages one row and one input copy per extra worker.
  These input buffers must fit both 32 MiB and the remaining `maxDecodedBytes`.
  Each worker also needs its own JS runtime, encoder state and compressed output.
- [x] For ordinary grid reads, limit concurrent decoder scratch and compressed
  tile copies to the smaller of 64 MiB and `maxDecodedBytes`. Keep the active
  tile strip and any requested output separately. A worker can fail over to
  sequential decoding from the original input.
- [x] Stage at most 16 MiB of exact alpha samples in shared memory for one
  worker. Require five times the padded alpha size to fit `maxDecodedBytes`.
  Keep these samples until the worker succeeds so failed jobs can replay.
- [x] Add grain to a display copy of a predicted animation frame. Keep
  reference planes free of grain even when a frame is displayed twice.
- [x] Convert linear HDR pixels in groups of up to 16 rows. A transformed gain map
  still uses the renderer's separate materialization limit.
- [x] Reuse released RGBA output bands without modifying unreleased blocks
- [x] Limit references to eight slots per track. Count shared native planes
  and entropy tables once. Check the working limit before each reconstruction.
- [x] Constrained encode checks dimensions, pixel count, estimated padded YUV
  working state, AV1 single-tile width, and padded superblock area before allocation
- [x] With `lossless: 'rgb'`, color and optional alpha each use a 64-row band
  plus four preceding rows. With `lossless: true`, the encoder keeps at most
  72 luma rows and 36 rows per chroma plane. Lossy color uses a 64-row band.
  Sequential encoding uses at most 68 padded rows for exact alpha. Lossy alpha
  uses a 64-row band plus a boundary row and block scratch. All modes check
  padded dimensions and retain compressed payloads for container writing.
- [x] Measure the checksum-pinned 3840x2160 8x2-tile deblock-plus-CDEF fixture
  in three isolated cold processes: median absolute peak RSS 165,031,936 bytes,
  RSS growth 61,734,912 bytes, external growth 33,290,386 bytes, and
  ArrayBuffer growth 32,738,320 bytes
- [ ] Extend bounded row reconstruction to every legal filter and frame type
- [x] Avoid retaining a full source-resolution RGBA bitmap
- [x] Feed compatible full-aperture 2x, 4x, and 8x resize directly from
  bounded box-filtered YUV rows before RGBA conversion
- [ ] Avoid RGB entirely for compatible AVIF-to-resize-to-AVIF workflows
- [ ] Release coefficient, prediction, filter, and restoration state as soon as
  its output halo is complete
- [x] Apply a codec-specific working-memory limit covering compressed item
  bytes, tile state, coefficient contexts, YUV planes, filter halos, and
  RGBA conversion state
- [x] Benchmark isolated cold-process peak RSS across 512x384, 1024x768, and
  2048x1536 source dimensions with full-size and 4x downscaled output
- [x] Benchmark a 2048x1536 filter-free denominator-12 super-resolution
  decode: bounded bands cut median absolute maximum RSS by 15.2%, peak RSS
  growth by 54.4%, external growth by 49.6%, and ArrayBuffer growth by 50.5%
- [ ] Demonstrate the project's 80% memory-reduction target against equivalent
  Jimp-compatible workflows where a comparison is possible

## Correctness and safety contract

- [x] Reject malformed box sizes, nesting, extents, references, item IDs,
  property associations, dimensions, and metadata contradictions explicitly
- [x] Reject malformed OBU sizes, duplicate sequence headers, truncated frame
  headers, tile overruns, invalid arithmetic symbols, impossible partitions,
  coefficient scans, and transform bounds explicitly
- [x] Inspect all 55 checksum-pinned permanent corpus AVIF files and their coded
  items across `mdat`, `idat`, multiple extents, tracks, grids, alpha, gain maps,
  mirroring, clean apertures, 8/10/12-bit, 4:0:0/4:2:0/4:2:2/4:4:4, progressive
  storage, SDR/HDR signaling, layered frame units, reduced and full still-picture
  headers, and non-still sequence headers
- [x] Pass metadata expectations for all 55 permanent corpus AVIF files
- [x] Decode exact independent reference pixels for the embedded 2x2 lossless
  fixture and the 4x4 lossy fixture
- [x] Decode and pin RGBA regression hashes for Kodak 768x512 color; Fox
  1204x800 YUV 4:2:0, monochrome, YUV 4:2:2, and YUV 4:4:4 photographs;
  deterministic straight and premultiplied alpha fixtures; and a 1024x770
  cropped-edge image grid
- [x] Decode and auto-orient both `imir` axes exactly; compose the pinned integer-`clap`,
  `irot`, `imir`, 2x2 color-grid, and alpha-grid fixture exactly against its
  deterministic source pixels
- [x] Pin separate Sharp and Chromium behavior for combined grid-item transforms
- [x] Benchmark both full-size photographs through the public AVIF-to-PNG
  workflow
- [x] Report the current broad decode corpus as 8 compatible, 17 explicitly
  unsupported, zero invalid, and zero unexpected
- [x] Match Sharp/libaom, FFmpeg/dav1d, and FFmpeg/libaom luma exactly and
  exceed 60 dB displayed-RGB PSNR against Chromium for the checksum-pinned
  8-bit monochrome Fox fixture
- [x] Match FFmpeg/dav1d and FFmpeg/libaom YUV 4:4:4 planes exactly and
  exceed 50 dB displayed-RGB PSNR against Sharp/libaom and Chromium for the
  checksum-pinned 8-bit YUV 4:4:4 Fox fixture
- [x] Match FFmpeg/dav1d and FFmpeg/libaom YUV 4:2:2 planes exactly and
  exceed 50 dB displayed-RGB PSNR against Sharp/libaom for the checksum-pinned
  8-bit YUV 4:2:2 Fox fixture
- [x] Exercise YUV 4:2:2 decode in Chromium through the portable TypeScript
  codec and pin its RGBA output; Chromium's native AVIF decoder rejects this
  Professional Profile source and is not used as its browser oracle
- [x] Reconstruct the deterministic coded-lossless 10-bit 2x2 AV1 tile
  fixture exactly against its source and agreeing dav1d/libaom native YUV
- [x] Match agreeing dav1d and libaom native YUV byte for byte for a pinned
  lossy 10-bit YUV 4:4:4 frame with deblocking, CDEF, and Wiener restoration
  active on all three planes
- [x] Match agreeing dav1d and libaom native YUV byte for byte for pinned
  filter-free lossy 10-bit and 12-bit YUV 4:2:0, 4:2:2, and 4:4:4 frames
- [x] Match agreeing libaom and dav1d native YUV byte for byte for nine pinned
  filtered lossy high-depth frames: 10-bit YUV 4:2:0 with deblocking, CDEF, and
  Wiener; 10-bit YUV 4:2:2 with CDEF and Wiener; 10-bit YUV 4:2:0 with
  self-guided restoration; 10-bit YUV 4:4:4 with self-guided restoration;
  12-bit YUV 4:2:0 with deblocking, CDEF, and Wiener or self-guided restoration;
  and 12-bit YUV 4:2:0, 4:2:2, and 4:4:4 with deblocking and CDEF
- [x] Exercise all nine pinned filtered high-depth fixtures through the portable
  codec entry in Chromium and pin independent portable and native Chromium RGBA
  hashes and maximum RGB differences
- [x] Compare all three resolutions of Chromium's progressive tiger image with
  libaom and dav1d. Verify the selected middle and final layers through the public API.
- [x] Match compound skip, wedge, distance and motion fixtures against both decoders.
- [x] Predict chroma from full luma transforms at the right and bottom edges.
  Check clipped blocks against dav1d and libaom at all three bit depths.
  Require scalar and SIMD kernels to finish the eligible 8-bit tile.
- [x] Test inter-intra blending, motion search, grain on displayed frames and
  random access. Check RGB gain and straight alpha with Sharp and libavif.
- [x] Run the optional Imazen AVIF corpus with `npm run corpus:imazen --`
  `--corpus ../codec-corpus --format avif --output benchmark/.tmp/imazen-avif`.
  Check metadata, PNG output and reopening in isolated processes.
- [x] Compare both efforts with ImageScript on seven 4:2:0 photos. After
  `npm run build`, run `node benchmark/avif/compare-imagescript.ts encode 72`
  for size and quality or replace `encode 72` with `decode 3` for cold and
  warm timings, peak RSS and exact pixel checks.
  Compare seeks with sequential playback. Check changed and repeated animation
  frames against independent encoding and verify both color and alpha tracks.
- [x] Compare Rec. 2020 PQ and HLG native planes with libaom and dav1d. Verify
  light levels, reference white, alpha and padded block boundaries.
- [x] Check chroma interpolation across grid seams and at cropped outer edges
  against jSquash. Verify that threaded grids reproduce the sequential bytes.
- [x] Select an independently decodable shown-key spatial layer from a pinned
  three-frame a1lx/lsel item and match agreeing dav1d/libaom native YUV exactly
- [x] Match agreeing FFmpeg/dav1d and FFmpeg/libaom native YUV byte for byte
  for three checksum-pinned filter-free denominator-12 YUV 4:2:0 and 4:4:4
  super-resolution fixtures, including a multi-band 4:2:0 chroma boundary
- [x] Match agreeing FFmpeg/dav1d and FFmpeg/libaom native YUV byte for byte
  for a checksum-pinned lossy 8-bit YUV 4:2:0 2x2 tile frame exercising
  deblocking, CDEF, and restoration
- [x] Exercise lossy multi-tile AVIF decode through the portable TypeScript
  codec in Chromium and pin its RGBA output
- [x] Match agreeing FFmpeg/dav1d and FFmpeg/libaom native YUV byte for byte
  for a checksum-pinned 3840x2160 YUV 4:2:0 8x2 tile frame with deblocking
  and CDEF, and exercise its ordered 32-row RGBA output in Node.js and Chromium
- [x] Match a checksum-pinned non-reduced 8-bit YUV 4:2:0 frame split across
  four tile-group OBUs byte for byte against agreeing dav1d and libaom native
  YUV, and exercise its pinned RGBA output in Chromium
- [x] Match a checksum-pinned `still_picture=0` static AVIF's 1920x1080
  native YUV byte for byte against agreeing dav1d and libaom output, and pin
  its portable RGBA output in Chromium
- [x] Match three checksum-pinned FFmpeg/libaom and Sharp/libaom common-photo
  AVIF fixtures byte for byte against agreeing dav1d and libaom native YUV,
  and pin their portable RGBA outputs in Chromium
- [x] Exercise single-band and multi-band filter-free AV1 super-resolution
  through the portable TypeScript codec in Chromium and pin their RGBA output
- [x] Match agreeing FFmpeg/dav1d and FFmpeg/libaom native YUV byte for byte
  for a checksum-pinned CDEF-plus-Wiener denominator-12 YUV 4:2:0
  super-resolution fixture with a non-block-aligned coded width
- [x] Exercise filtered AV1 super-resolution through the portable TypeScript
  codec in Chromium and pin its RGBA output
- [x] Match agreeing dav1d and libaom native YUV byte for byte for a
  checksum-pinned AV1 film-grain test vector and hold displayed RGBA to
  maximum channel error 2 against both native decoders
- [x] Exercise AV1 film-grain synthesis through the portable TypeScript
  codec in Chromium and pin its RGBA output
- [x] Match Sharp/libavif RGBA exactly for checksum-pinned straight and
  premultiplied alpha fixtures after normalizing premultiplied color to the
  library's straight-RGBA pixel contract
- [x] Exceed 54 dB RGBA PSNR against Sharp/libavif for the checksum-pinned
  cropped-edge 1x5 image grid
- [x] Exercise straight alpha, premultiplied alpha, and image-grid composition
  through the portable TypeScript codec in Chromium and pin each PNG output
- [x] Match compatible RGB matrix/TRC ICC output exactly against Sharp/libvips
  for two checksum-pinned fixtures
- [x] Preserve checksum-pinned EXIF and compatible RGB ICC bytes through AVIF
  re-encoding in Node.js and Chromium while stripping both by default
- [x] Hold linear BT.2020 conversion to maximum channel error 13 and mean error
  at most 0.5 against an FFmpeg/zimg staged-sRGB oracle
- [x] Hold four checksum-pinned single-image, grid, and resampled ISO
  gain-map outputs to mean channel error at most 1.35 and RGB PSNR at
  least 39 dB against libavif 1.3.0, and reject a non-preferred tmap
- [x] Exercise Rec.2020, RGB ICC, and single-image, grid, and resampled
  gain-map SDR output through the portable TypeScript codec in Chromium
  and pin each RGBA output
- [x] Keep `@stacksjs/ts-avif` development-only; the published package is not a
  production dependency
- [x] Add exact post-filter comparisons against both dav1d and libaom for five
  checksum-pinned deterministic fixtures
- [x] Decode five checksum-pinned default Sharp 0.35.3/libaom q30 through q90
  quantization-matrix fixtures after exact dav1d/libaom oracle agreement
- [x] Match all five native quantization-matrix YUV fixtures exactly against
  dav1d and libaom, with displayed RGB PSNR above 39 dB against Sharp/libaom
- [x] Match Sharp/libavif RGB exactly for checksum-pinned lossy and lossless
  quantizer-context-0 YUV 4:4:4 fixtures, including lossless identity color
- [x] Match Sharp/libavif RGBA exactly for the checksum-pinned 33x11
  draw-points screen-content fixture using luma and chroma palettes
- [x] Match agreeing libaom and dav1d native YUV exactly for the checksum-pinned
  320x280 skipped intra-block-copy fixture
- [x] Match agreeing libaom and dav1d native YUV exactly for the checksum-pinned
  1280x720 monochrome residual intra-block-copy fixture
- [x] Match agreeing libaom and dav1d native YUV exactly for the checksum-pinned
  512x128 YUV 4:4:4 skipped intra-block-copy plus block delta-Q fixture
- [x] Match agreeing libaom and dav1d native YUV exactly for a checksum-pinned
  rav1e 512x512 YUV 4:2:0 keyframe with four spatial alternate-quantizer segments
- [x] Exercise the rav1e spatial-segmentation fixture through the portable codec
  entry in Chromium and pin its RGBA output
- [x] Match agreeing libaom and dav1d native YUV exactly for the checksum-pinned
  SVT-AV1 512x512 frame with a skipped 64x64 intra transform-selection block
- [x] Exercise the SVT-AV1 skipped-transform fixture through the portable codec
  entry in Chromium and pin its RGBA output
- [x] Match agreeing libaom and dav1d native YUV exactly for four pinned
  1280x720 and 3840x2160 Microsoft YUV 4:2:0 frames that exercise reduced and
  full still-picture headers plus non-skipped intra-block copy
- [x] Exercise the pinned 1280x720 reduced-header still-picture fixture through
  the portable codec entry in Chromium and pin its RGBA output
- [x] Reject checksum-pinned entropy mutations whose intra-block-copy motion
  vectors overlap the current superblock or escape the decoded plane
- [x] Apply the checksum-pinned 8x6 integer clean aperture to its 16x12 coded
  image and match Sharp/libavif RGBA exactly
- [x] Exercise integer- and half-integer-origin clean-aperture cropping through
  the portable codec in Chromium and Firefox and pin both RGBA outputs
- [x] Apply a checksum-pinned half-integer-origin clean aperture to a 722x1024
  coded image and match Sharp/libvips within 0.01 normalized RGBA RMSE
- [x] Parse bounded AVIF animation track/sample metadata and match five explicitly
  selected independent color/alpha key samples to pinned FFmpeg/dav1d PNG oracles
- [x] Verify key frames, dependent frames and repeated references in Chromium.
  Compare 10-bit and 12-bit RGB and alpha output with jSquash at native depth.
- [x] Tone-map three checksum-pinned PQ YUV 4:4:4 fixtures to SDR against
  FFmpeg/zimg Reinhard evidence with maximum channel error at most 2 and PSNR above 50 dB
- [x] Validate HLG shared-luminance OOTF math against independently calculated
  neutral and saturated BT.2100 vectors and pin the end-to-end AVIF RGBA hash
- [x] Exercise PQ and HLG direct tone mapping through the portable codec in
  Chromium and Firefox and pin all five RGBA outputs
- [x] Decode a checksum-pinned Rec.2020/PQ matrix 10 constant-luminance fixture
  with clean-aperture cropping; match twelve libavif/dav1d native-YUV plus
  independent BT.2020 equation samples within one code value and pin full RGBA
  output in Node.js, Chromium, and Firefox
- [x] Reconstruct native 10-bit and 12-bit planes exactly for two
  checksum-pinned coded-lossless YUV 4:4:4 fixtures and hold displayed RGB
  maximum error to 1 against Sharp/libavif
- [x] Reconstruct native coded-lossless 10-bit and 12-bit YUV 4:2:0 planes
  and filter-free lossy 10-bit YUV 4:4:4 planes byte for byte against agreeing
  dav1d and libaom for three checksum-pinned fixtures
- [x] Exercise coded-lossless high-bit YUV 4:2:0 and filter-free lossy 10-bit
  YUV 4:4:4 decode through the portable codec entry in Chromium
- [x] Exercise palette-coded 8-bit and coded-lossless 10-bit and 12-bit
  decoding through the portable codec entry in Chromium
- [x] Exercise skipped intra-block-copy decoding through the portable codec
  entry in Chromium
- [x] Keep delta loop-filter syntax explicitly unsupported in the restricted
  quantization-matrix path
- [x] Normalize deterministic bit-flip corruption as `ImageError` across
  checksum-pinned single-band and multi-band super-resolution, high-bit tile,
  premultiplied-alpha, restoration-unit, and cropped-grid AVIF syntax classes
- [x] Reject truncated restoration-unit symbols, invalid Wiener and self-guided
  parameters, edge-unit grids, odd frame dimensions, and over-limit restoration
  state before unsafe reads or allocations
- [x] Match full-size Kodak and Fox post-filter pixels exactly against agreeing
  dav1d and libaom native YUV output
- [x] Measure checksum-pinned filtered 10-bit and 12-bit YUV 4:2:0 full-size
  decode and downscale workflows in isolated cold processes
- [x] Filter supported 10-bit and 12-bit stills in bounded rows. Compare
  native planes with dav1d and libaom and check crops against full decode.
- [x] Survey 237 AVIF files spanning 137 conformance/edge/invalid cases and a
  100-file GB82 matrix encoded by Sharp/libvips and FFmpeg/libaom; complete
  all 100 common-photo inputs and 103 conformance inputs
- [ ] Expand the compatibility corpus with rav1e, SVT-AV1, browser encoders,
  ImageMagick, cameras, and real web uploads
- [ ] Add malformed ISOBMFF, OBU, entropy, partition, coefficient, restoration,
  allocation, and decompression-bomb fuzzing
- [ ] Add a conformance corpus for every checked AV1 syntax combination rather
  than relying on shared photographic fixtures
- [x] Validate deterministic constrained-encoder samples with Sharp/libavif
  and FFmpeg/libaom, including odd dimensions across 64x64 superblocks
- [ ] Validate every encoded output with at least two independent decoders

Current measurements and compatibility details are recorded in:

- [Lossy AVIF rate and quality measurements](../../benchmark/results/avif-lossy-encode-2026-12-02.json)
- [`benchmark/results/avif-research-baseline-2026-08-06.md`](../../benchmark/results/avif-research-baseline-2026-08-06.md)
- [`benchmark/results/avif-phase-b1-bitstream-2026-08-06.md`](../../benchmark/results/avif-phase-b1-bitstream-2026-08-06.md)
- [`benchmark/results/avif-phase-b2-restricted-decode-2026-08-06.md`](../../benchmark/results/avif-phase-b2-restricted-decode-2026-08-06.md)
- [`benchmark/results/avif-common-opaque-420-2026-08-07.md`](../../benchmark/results/avif-common-opaque-420-2026-08-07.md)
- [`benchmark/results/avif-post-filters-2026-08-08.md`](../../benchmark/results/avif-post-filters-2026-08-08.md)
- [`benchmark/results/avif-qmatrix-sharp-2026-08-08.md`](../../benchmark/results/avif-qmatrix-sharp-2026-08-08.md)
- [`benchmark/results/avif-bounded-row-output-2026-08-09.md`](../../benchmark/results/avif-bounded-row-output-2026-08-09.md)
- [`benchmark/results/avif-high-bit-lossy-2026-08-09.md`](../../benchmark/results/avif-high-bit-lossy-2026-08-09.md)
- [`benchmark/results/avif-high-bit-post-filters-2026-08-09.md`](../../benchmark/results/avif-high-bit-post-filters-2026-08-09.md)
- [`benchmark/results/avif-layered-selection-2026-08-09.md`](../../benchmark/results/avif-layered-selection-2026-08-09.md)
- [`benchmark/results/avif-memory-bounded-superres-2026-08-09.json`](../../benchmark/results/avif-memory-bounded-superres-2026-08-09.json)
- [`benchmark/results/avif-compatibility-survey-2026-08-10.md`](../../benchmark/results/avif-compatibility-survey-2026-08-10.md)
- [`benchmark/results/avif-imazen-compatibility-2026-08-11.md`](../../benchmark/results/avif-imazen-compatibility-2026-08-11.md)
- [`benchmark/results/avif-imazen-compatibility-2026-08-11.json`](../../benchmark/results/avif-imazen-compatibility-2026-08-11.json)
- [`benchmark/results/avif-memory-bounded-filtered-2026-08-10.json`](../../benchmark/results/avif-memory-bounded-filtered-2026-08-10.json)
- [`benchmark/results/avif-memory-auxiliary-film-grain-2026-08-10.json`](../../benchmark/results/avif-memory-auxiliary-film-grain-2026-08-10.json)
- [`benchmark/results/avif-memory-high-depth-2026-08-09.json`](../../benchmark/results/avif-memory-high-depth-2026-08-09.json)
- [`benchmark/results/avif-imir-2026-08-09.md`](../../benchmark/results/avif-imir-2026-08-09.md)
