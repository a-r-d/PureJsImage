<!-- Generated from capabilities/manifest.json by npm run capabilities:generate. Do not edit directly. -->
# WebP codec support

This document is the capability contract for PureJsImage's first-party WebP
codec. A checked item is implemented in the current code. An unchecked item is
planned and must not be presented as supported until its output is independently
validated. The correctness section records the current fixture and benchmark
coverage.

## Decode

### RIFF container and image layout

- [x] RIFF `WEBP` detection and bounded chunk-extent parsing
- [x] Simple lossy WebP with a `VP8 ` image chunk
- [x] Simple lossless WebP with a `VP8L` image chunk
- [x] Extended static WebP with a `VP8X` canvas
- [x] Extended lossy WebP with a separate `ALPH` chunk
- [x] RIFF odd-length chunk padding
- [x] Canvas dimensions and alpha-presence metadata
- [x] On encoded stills, `purejsimage/photo-metadata` reads standard XMP and
  replaces or removes XMP and selected EXIF fields without pixel recompression.
- [x] `animated: true` supports frame ranges, delay overrides and compatible
  8-bit row filters, text and overlays on each selected composited frame.
- [x] Animated-image detection and `ANMF` frame counting
- [x] Animated WebP pixel decode only with `{ animated: true }` or an explicit `frame`
- [x] Optional `limits.maxAnimationPixels` for all-frame decode and `openWebpAnimation`, counting each full canvas once
- [x] Check `limits.maxInputBytes` before parsing bytes in `openWebpAnimation`
- [x] Animated WebP frame parsing, timing, alpha blending, disposal, and canvas
  composition, checked exactly against libwebp for lossless frames
  composition
- [ ] Complete `VP8X` reserved-bit, feature-flag, chunk-order, uniqueness, and
  chunk-dependency validation
- [ ] Incremental RIFF parsing; metadata and pixel decode currently retain the
  complete compressed WebP input

### Lossless VP8L pixels

- [x] 8-bit ARGB lossless pixel reconstruction
- [x] Normal and simple Huffman code representations
- [x] Literal pixels
- [x] LZ77 backward references and two-dimensional distance mapping
- [x] Color caches
- [x] Spatially varying Huffman entropy groups
- [x] For VP8L and compressed alpha, `limits.maxWebpHuffmanBytes` defaults to
  8 MiB per frame. The decoder counts 2 KiB per group plus the bytes in
  every lookup table, including code lengths, transform images and the
  spatial map. It raises `LIMIT_EXCEEDED` before allocating a group or
  lookup that would exceed the budget. Leave additional room for pixels,
  compressed input, transform maps, history and any WASM workspace.
- [x] Predictor transform
- [x] Color transform
- [x] Subtract-green transform
- [x] Color-indexing transform and packed palette indices
- [x] Exact alpha reconstruction
- [x] Bounded-row or tiled lossless reconstruction without retaining a full
  32-bit source pixel plane
- [x] Avoid duplicate full-frame storage while reversing color-indexing and
  other transforms

### Lossy VP8 pixels

- [x] Intra-coded VP8 key frames, bitstream versions 0-3
- [x] Boolean entropy decoding and updated coefficient probabilities
- [x] Segmentation maps, segment quantizers, and segment filter levels
- [x] One, two, four, and eight coefficient token partitions
- [x] Macroblock and 4x4 luma intra prediction modes
- [x] Chroma intra prediction
- [x] Skip signaling, coefficient token decoding, dequantization, and inverse
  transforms
- [x] Normal and simple in-loop deblocking filters, including sharpness and
  reference/mode deltas
- [x] YUV 4:2:0 to 8-bit RGB conversion
- [x] Raw extended alpha
- [x] VP8L-compressed extended alpha
- [x] None, horizontal, vertical, and gradient alpha filtering
- [x] Bounded macroblock-row VP8 reconstruction without full Y, U, V, and RGBA
  frame allocations
- [ ] Crop- and resize-aware reconstruction that avoids RGB conversion for
  pixels which cannot contribute to the output
- [x] Bilinear chroma upsampling across macroblock rows
- [x] Alpha-plane reconstruction in bounded rows

### Color and metadata

- [x] Static image width, height, alpha, bit-depth, and frame-count reporting
- [x] Opaque, binary-alpha, and partial-alpha output through `rgba8`
- [x] Embedded ICC profile (`ICCP`) parsing and color-managed conversion
- [x] Read EXIF orientation 1–8 with or without the JPEG EXIF prefix.
  `autoOrient()` corrects dimensions and pixels. `keepExif()` saves
  orientation 1 after correction.
- [x] When EXIF has no orientation, read `tiff:Orientation` from one
  UTF-8 XMP chunk up to 64 KiB flagged by `VP8X`.
- [ ] General XMP metadata parsing
- [x] Opt-in compatible ICC and EXIF preservation, with metadata stripped by
  default

### Pipeline execution

- [x] Region selection while decoded rows advance
- [x] Bounded `rgba8` output blocks during VP8 and VP8L reconstruction
- [x] Public crop, resize, WebP-to-WebP, and WebP-to-other-codec pipelines
- [ ] True region decode rather than cropping a fully reconstructed source
  frame
- [ ] Decoder-driven scaled output for large downscales

## Encode

### Choosing lossless output

Lossless WebP is intended for graphics, interface captures, screenshots, and other
repeated structure. For photographs, prefer lossy WebP, or PNG when exact lossless
photographic preservation is required. Compare both lossless encodings for the actual
source because lossless WebP can be larger than PNG on photographic content.

### Lossless implemented target

- [x] First-party static VP8L encoding
- [x] Exact 8-bit RGB and alpha preservation
- [x] `gray8`, `rgb8`, and `rgba8` pipeline input
- [x] Ordered pixel input staged in one 32-bit transformed frame with two
  predictor rows; the encoded payload is buffered so the RIFF length is known
  before output begins
- [x] Block-adaptive predictor transform across all 14 VP8L modes with
  VP8L-specified top-row, left-column, and right-edge behavior
- [x] Subtract-green transform
- [x] LZ77 backward references with adjacent-pixel, previous-row, and 16 recent
  hash-bucket match candidates plus two-dimensional VP8L distance coding
- [x] Adaptive 8-to-10-bit color-cache emission for repeated transformed colors
- [x] Per-image adaptive canonical Huffman trees with a complete-tree fallback
- [x] Spatially varying Huffman entropy groups
- [x] Cross-color and packed color-indexing transform selection
- [x] Compression `effort` control from 0 through 6
- [x] Near-lossless preprocessing through `nearLossless` quality from 0 through 100
- [x] Output below PureJsImage PNG across the pinned deterministic graphic,
  JPEG-decoded, and production-style transparent logo fixtures
- [x] Public `image.webp({ lossless: true })` and
  `image.encode('webp', { lossless: true })` APIs

### Lossy implemented target

- [x] First-party static intra-only VP8 encoding
- [x] Quality control from 1-100
- [x] YUV 4:2:0 output
- [x] `gray8`, `rgb8`, and `rgba8` pipeline input
- [x] Exact alpha preservation through an uncompressed `ALPH` chunk when needed
- [x] Rate-distortion mode choice across the four 16x16 luma modes with
  Walsh-Hadamard Y2 coding, the ten 4x4 luma modes, and the four chroma modes
- [x] Forward transforms, quantization, and coefficient coding
- [x] Per-image coefficient probabilities learned from the start of the frame,
  up to 65,536 coefficient entries and 16,384 mode entries
- [x] Skip flags for macroblocks with no coefficients when the whole frame fits
  in that sample and the flags save bytes
- [x] Two segments, with a finer quantizer for smooth-gradient macroblocks
- [x] Normal loop filter on textured images, at a level set from the quantizer
- [x] Hidden color under fully transparent pixels filled from nearby visible
  pixels, so edges and transparent areas cost fewer bits
- [x] Public `image.webp()` and `image.encode('webp')` APIs
- [x] `encodeToSize` from `purejsimage/encode-to-size` limits the complete still lossy
  WebP file in bytes. It can reuse up to 8 MiB of resized samples by default.
- [x] Lossy `webp({ effort: 6 })` checks all 16 samples when choosing a 4×4
  predictor and adjusts quantization and filtering. Effort 0 through 5 and
  the default keep the faster search. Both work with `lowMemory`.
- [x] `webp({ lowMemory: true })` encodes 128 luma rows at a time with 16
  rows of lookahead. Alpha and compressed output can still grow with image size.

### Lossy planned

- [ ] Bounded alpha encoding and streaming compressed output
- [ ] Multiple token partitions
- [ ] More than two segments and per-segment filter levels
- [ ] Loop-filter level search and sharpness tuning
- [ ] Compressed and filtered `ALPH` output
- [ ] Additional lossy search levels between the default and effort 6
- [ ] Output-size targeting and perceptual quality tuning

### Common container output planned

- [x] Animated WebP encoding with changed-rectangle lossy or lossless frames
- [x] Blended frames with transparent unchanged pixels when every changed pixel is
  opaque, and exact rectangle replacement otherwise
- [x] ICC and EXIF writing when explicitly preserved
- [ ] XMP writing or preservation
- [x] Explicit control over ICC and EXIF stripping versus preservation

## Correctness and safety contract

- [x] Validate RIFF and chunk extents, VP8/VP8L dimensions, lossless transform
  structure, Huffman trees, references, partitions, and entropy reads
- [x] Apply configurable input-size, dimension, pixel-count, frame-count, and
  decoded-byte limits before decoding
- [x] Reject truncated files, unsupported animations, VP8 interframes, reserved
  color-space modes, and unsupported alpha compression explicitly
- [x] Verify six independently encoded, checksum-pinned static fixtures from the
  official WebP galleries and Wikimedia Commons
- [x] Check exact lossless reference pixels and tolerance-bounded lossy reference
  pixels
- [x] Cover odd dimensions, transparent lossless graphics, lossy photographs,
  and compressed lossy alpha in the permanent benchmark profile
- [x] Benchmark metadata, decode, conversion, crop, resize, lossy encode, and
  lossless encode in isolated processes
- [x] Gate VP8 and VP8L decode memory with reproducible 4000x3000 pressure
  fixtures and oracle-derived output samples
- [x] Gate lossy decode against a pinned libwebp encode and gate lossy encode
  through an independent libwebp decode with PSNR floors in the focused test
  suite
- [x] Decode benchmark WebP output in a separate libwebp-backed oracle process
  and require pinned pixels before accepting a timing
- [x] Decode lossless encoder output through pinned Sharp/libwebp and require
  exact RGBA pixels, including deterministic high-entropy and graphic fixtures
- [x] Require pinned deterministic PNG and JPEG-decoded benchmark fixtures to
  remain smaller as lossless WebP than as PureJsImage PNG, and record the pinned
  production-style logo result alongside libwebp in an isolated size and peak-RSS
- [x] Document and benchmark the lossless encoder's source-sized 32-bit
  transformed frame and potentially source-sized buffered payload
- [ ] Account for cumulative VP8/VP8L planes, transforms, alpha, and output in a
  dedicated working-memory limit; the general decoded-byte limit does not yet
  represent every simultaneous allocation
- [ ] Expand the pinned corpus across independent libwebp versions, browsers,
  graphics tools, and real upload sources
- [x] Cover ICC and EXIF preservation with focused round-trip fixtures
- [ ] Add animated, XMP, unusual partition, alpha-preprocessing, and
  transform-stress fixtures as those capabilities are implemented
- [ ] Add malformed RIFF, chunk, Huffman, LZ77, VP8 partition, coefficient, and
  decompression-bomb fuzzing with strict allocation limits
- [x] Complete the 225-file Imazen WebP corpus decode-to-PNG baseline with 223
  successful static decodes and two structured animated-input rejections
- [x] Keep opt-in scalar and SIMD Rust/WASM VP8 row conversion and VP8L decode
  and encode transforms at exact TypeScript parity, with bounded row or block
  copies and transparent TypeScript fallback after setup or kernel failures
- [x] Keep opt-in Rust/WASM VP8 mode parsing, coefficient decoding, prediction,
  inverse transforms, loop filtering and bilinear RGBA conversion in one call per
  macroblock row, and cache-free VP8L entropy decoding, at exact TypeScript parity,
  resuming in TypeScript without duplicate rows after a failure
- [x] Decode lossy still images to exactly libwebp's pixels: all 224 lossy stills
  in the Imazen WebP corpus and all five lossy benchmark stills match
