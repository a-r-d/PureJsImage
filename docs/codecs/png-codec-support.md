<!-- Generated from capabilities/manifest.json by npm run capabilities:generate. Do not edit directly. -->
# PNG codec support

This document is the capability contract for PureJsImage's first-party PNG
codec. A checked item is implemented in the current code. An unchecked item is
planned and must not be presented as supported until its output is independently
validated. The correctness section records which implemented paths currently
have focused fixture or benchmark coverage.

## Decode

### Container and compression

- [x] Standard eight-byte PNG signature and `IHDR` detection
- [x] Non-interlaced PNG images
- [x] Zlib/Deflate image-data decompression
- [x] Consecutive single or multiple `IDAT` chunks
- [x] Incremental compressed-data reads and streaming decompression
- [x] Allow extra bytes after the last decompressed scanline with
  `createPngCodec({ maxExtraInflatedBytes: 4 })`. Choose 0 to 65,536 bytes
  per image or APNG frame. The default is zero. Strict decoding
  (`tolerantDecoding: false`) always rejects extra bytes. A positive
  allowance still checks zlib and chunk checksums and counts all bytes
  toward `maxDecodedBytes`. Exceeding either limit gives `LIMIT_EXCEEDED`.
- [x] PNG row filters 0-4: None, Sub, Up, Average, and Paeth
- [x] `IDAT` CRC validation
- [x] Rejection of unknown critical chunks
- [x] Header-only metadata inspection without inflating image data
- [x] APNG frame-count inspection from `acTL`
- [x] Adam7 interlaced PNG decode
- [x] APNG frame selection with `{ frame: n }` and all-frame decode with `{ animated: true }`
- [x] Optional `limits.maxAnimationPixels` for all-frame decode and `encodePngAnimation`, counting full canvases and excluding a separate preview
- [x] Separate static previews, frame offsets, source and over blending, and all three disposal modes
- [x] On encoded stills, `purejsimage/photo-metadata` reads standard XMP and
  replaces or removes XMP and selected EXIF fields without pixel recompression.
- [x] `animated: true` supports frame ranges, delay overrides and compatible
  8-bit row filters, text and overlays on each selected composited frame.
- [x] With an explicit frame range or delay, a still PNG is one frame
  and counts toward maxAnimationPixels. Plain animated: true keeps the still path.
- [x] APNG frame delays and play counts when converting to animated GIF or WebP within the output format limits
- [x] Validate sequence numbers, frame counts, rectangles, checksums and canvas memory limits
- [x] CRC validation for every chunk during full decode, including `IHDR`,
  `PLTE`, `tRNS`, `IDAT`, ancillary chunks, and `IEND`
- [x] Critical-chunk ordering, uniqueness, and dependency validation, including
  consecutive `IDAT`, indexed-palette, and transparency rules
- [ ] Apple CgBI PNG normalization if real upload fixtures justify supporting
  that non-standard variant

### Pixel formats

- [x] Grayscale, color type 0, at 1, 2, 4, 8, and 16 bits
- [x] Truecolor RGB, color type 2, at 8 and 16 bits
- [x] Indexed color, color type 3, at 1, 2, 4, and 8 bits
- [x] Grayscale with alpha, color type 4, at 8 and 16 bits
- [x] Truecolor RGBA, color type 6, at 8 and 16 bits
- [x] Palette lookup through `PLTE`
- [x] Palette alpha through `tRNS`
- [x] Render out-of-range indices as opaque black with
  `createPngCodec({ invalidPaletteIndex: 'opaque-black' })` for PNG and APNG
  ([PNG 3, section 13.1](https://www.w3.org/TR/png-3/#error-handling)).
  The default codec and `tolerantDecoding: false` reject these indices.
  Missing or invalid palettes still fail.
- [x] Grayscale and truecolor color-key transparency through `tRNS`
- [x] Packed sub-byte sample extraction and expansion to 8-bit output
- [x] Exact big-endian 16-bit sample output without display normalization
- [x] Output as `gray8`, `rgb8`, `rgba8`, `gray16`, `rgb16`, or `rgba16`
  according to decoded depth and alpha needs
- [ ] Optional lower-bit-depth or indexed output preservation for workflows
  that do not need expanded pixels

### Color and metadata

- [x] Structural grayscale, indexed, and RGB color-family classification from
  the PNG color type
- [x] Alpha-presence reporting from the color type or `tRNS`
- [x] Embedded ICC profile (`iCCP`) parsing and color-managed conversion
- [x] Parse opaque GRAY profiles separately from RGB; convert checked 8-bit and 16-bit gray samples, and preserve compatible 16-bit gray profile samples into PNG with `keepIcc()`
- [x] `sRGB`, `gAMA`, and `cHRM` parsing with defined color-conversion behavior
- [x] Common full-range RGB `cICP` signaling for sRGB and Display P3
- [x] Convert 8-bit and 16-bit PNGs with `gAMA`, linear sRGB or Display P3 to
  sRGB for JPEG, WebP, AVIF, GIF, BMP, TIFF, TGA, Netpbm and default QOI output.
- [x] Apply `window()` in original grayscale units at 1, 2, 4, 8 and 16 bits.
- [x] Match raw and encoded overlays to linear sRGB, gamma and Display P3 PNG canvases
  after `to8Bit()`, leaving uncovered pixels unchanged.
- [x] Interpret hex backgrounds as sRGB when flattening, padding, rotating or extending these canvases.
- [x] Reject `keepIcc()` with a source profile after a display window or
  alpha extraction.
- [x] Keep both a supported `cICP` signal and its fallback ICC profile with
  `keepIcc().png()`. Other outputs reject this combination.
- [x] Convert 16-bit `iCCP` and `cHRM` plus `gAMA` samples to 16-bit sRGB like 8-bit samples; `keepIcc()` keeps the unconverted profile samples
- [x] Treat a full-range `cICP` chunk with unspecified (2) primaries and transfer as absent, so the other color chunks apply
- [x] Read EXIF orientation 1–8 from `eXIf`. `autoOrient()` applies it to
  dimensions and pixels. `keepExif()` saves orientation 1 after correction.
- [x] When EXIF has no orientation, read `tiff:Orientation` from one
  uncompressed Adobe XMP `iTXt` packet up to 64 KiB with empty language
  and translated keyword fields.
- [ ] Physical pixel dimensions (`pHYs`)
- [ ] Text chunks (`tEXt`, `zTXt`, and `iTXt`) with decompression limits
- [ ] Significant bits (`sBIT`), suggested palettes, background color, and
  histogram metadata where application workflows need them
- [x] Opt-in compatible ICC and EXIF preservation, with metadata stripped by
  default

### Memory and execution

- [x] Sequential scanline decode without a source-sized RGBA bitmap
- [x] Bounded 32-row output blocks with only the current and previous encoded
  scanlines retained for filtering
- [x] Fused crop output so pixels outside the requested horizontal region are
  not expanded into output blocks
- [x] Public crop, resize, PNG-to-PNG, and PNG-to-other-codec pipelines
- [x] Declared inflated scanline-size validation before decompression
- [x] Adam7 reconstruction that retains compact native samples only for the
  requested even rows instead of allocating a full source-sized RGBA frame
- [ ] Decoder-driven resize planning to avoid expanding source samples that
  cannot contribute to a large downscale
- [ ] Early termination after the requested bottom crop row while still
  defining whether remaining `IDAT` data and checksums must be validated
- [ ] Fully row-bounded Adam7 reconstruction whose retained state does not scale
  with the requested output height

## Encode

### Implemented target

- [x] First-party non-interlaced PNG encoding
- [x] 8-bit grayscale output from `gray8` input
- [x] 8-bit truecolor RGB output from `rgb8` input
- [x] 8-bit truecolor RGBA output from `rgba8` input
- [x] 16-bit grayscale output from `gray16` input
- [x] 16-bit truecolor RGB output from `rgb16` input
- [x] 16-bit truecolor RGBA output from `rgba16` input
- [x] Exact 8-bit indexed output, with `tRNS` alpha when needed, from `rgb8` or
  `rgba8` input with 256 or fewer colors when the indexed file is smaller
- [x] `palette: false` option that always writes grayscale, RGB, or RGBA
- [x] Exact alpha preservation with the default lossless settings
- [x] Zlib compression levels 0-9
- [x] Adaptive per-row selection across filters 0-4 when compression is enabled
- [x] Filter-0 output when compression level is 0
- [x] Default still PNG encoding writes top-to-bottom `IDAT` data without retaining a full pixel frame
- [x] CRC generation for every emitted chunk
- [x] Public `image.png()` and `image.encode('png')` APIs
- [x] Buffer and file sinks with cleanup of failed file output

- [x] Optional lossless still filter comparison with `optimize: true`
- [x] Deterministic `quantize` for 8-bit grayscale, RGB and RGBA, with 2 to 256
  colors, partial alpha and adjustable error diffusion. A grayscale ICC profile
  cannot be carried into indexed RGB output.
- [x] Indexed APNG with one shared palette and a limit on retained frame bytes
- [x] APNG output from APNG, GIF and WebP with `{ animated: true }` and `.png()`
- [x] Preserve standalone `cHRM` and linear sRGB `cICP` when saving a selected
  APNG frame as PNG or writing the animation as APNG.
- [x] `encodePngAnimation()` from `purejsimage/apng` accepts full RGBA8 frames
  with a known frame count. It keeps one canvas and queues the current
  frame's compressed chunks before reading the next frame.
- [x] Preserve play counts, fractional delays and transparency, including frames
  that clear pixels. Write one unchanged pixel for repeated frames.

### Planned for common output

- [ ] 1-, 2-, and 4-bit grayscale or indexed output when the source permits it
- [ ] Grayscale-alpha output without expanding grayscale to RGBA
- [ ] Adam7 interlaced output
- [ ] Separate APNG preview encoding
- [ ] Additional Deflate strategy and memory controls where they improve Lambda
  peak RSS or output size
- [x] Compatible ICC and EXIF metadata writing when explicitly preserved
- [x] Exact representable `gAMA`, `sRGB`, and supported full-range RGB `cICP`
  signaling for native 16-bit output
- [x] Preserve the white point and RGB primaries in `cHRM` when it is the
  only color signal. The output leaves the transfer curve unspecified.
- [ ] Physical-dimension and text metadata writing
- [x] Explicit control over ICC and EXIF stripping versus preservation

## Correctness and safety contract

- [x] Validate dimensions, color-type/bit-depth combinations, chunk extents,
  palette bounds, transparency lengths, filter values, and decoded row counts
- [x] Apply configurable input-size, dimension, pixel-count, frame-count, and
  decoded-byte limits before large allocations
- [x] Bound palette and chunk counts. Reject truncated scanlines and
  reject extra scanlines by default.
- [x] Verify representative RGBA round trips against an independent PNG decoder
- [x] Verify an indexed 8-bit PNG and a 16-bit grayscale PNG against an
  independent PNG decoder
- [x] Verify exact low-byte retention for 16-bit grayscale, RGB, RGBA,
  grayscale-alpha, color-key transparency, Adam7, and transformed round trips
- [x] Verify exact crop pixels and alpha preservation
- [x] Verify adaptive filtering reduces representative smooth-image output size
- [x] Benchmark large, transparent, indexed, cropped, resized, high-entropy, and
  100-megapixel production-style workflows in isolated processes
- [x] Add pinned deterministic fixtures for every legal non-interlaced
  color-type and bit-depth combination, every filter, multiple `IDAT` layouts,
  and each `tRNS` form
- [x] Add a pinned deterministic Adam7 compatibility corpus covering every legal
  color-type and bit-depth combination, crop behavior, and small-image pass edges
- [x] Add APNG fixtures covering default-image rules, frame rectangles, delay
  denominators, disposal operations, and blend operations
- [x] Add focused malformed fixtures for CRC failures, duplicate and misplaced
  chunks and non-consecutive `IDAT`; bytes after the complete `IEND` datastream
  are ignored for compatibility with padded or concatenated real-world files
- [x] Keep opt-in scalar and SIMD Rust/WASM non-interlaced 8-bit decoding at exact
  pixel parity for trailing `IEND` data, full-range `cICP`, and ICC v4 RGB `mAB`,
  with bounded TypeScript fallback after setup or midstream accelerator failures
- [ ] Add malformed chunk-order, CRC, Deflate, palette, transparency, and
  decompression-bomb fuzzing with strict allocation limits

## JPEG XL pipeline color signals

- [x] Preserve representable sRGB, linear and structured signals for 8-bit as well as 16-bit encoder input
- [x] Preserve requested compatible source ICC bytes through orientation and reject unrepresentable color semantics
