# Changelog

All notable changes to PureJsImage are documented in this file.

## [Unreleased]

## [0.27.0] - 2026-12-18

### Added

- The [scientific registry](docs/scientific-reader-registry.md) now has 135
  readers. The 29 additions include GRIB1, MINC1 and instrument formats
  for microscopy, spectroscopy and surface metrology. Check the
  [corpus results](docs/scientific-corpus-expansion.md) for tested variants.
- Read [terrain grids](docs/geo-terrain-grids.md), [tiled rasters](docs/geo-tiled-rasters.md)
  and [weather radar](docs/geo-iris.md). GeoTIFF adds native complex samples and
  selected [LERC with Zstandard, JPEG 2000 and JPEG XL layouts](docs/tiff-cog-compatibility.md).
- [Search STAC and open individual assets](docs/satellite-archives.md), analyze
  [Sentinel-2 and Landsat windows](docs/geo-optical.md) and read calibrated,
  debursted Sentinel-1 IW data by swath.
- Position images with [RPCs or ground control points](docs/geo-architecture.md)
  and read geographic windows across the antimeridian.
- Read [CDF-5 and curvilinear grids](docs/netcdf-cf.md), additional GRIB2 packing
  modes and selected [cloud GeoZarr arrays](docs/geozarr-reader.md#selecting-cloud-arrays).
- Open the band files of an Earth Search `sentinel-2-c1-l2a` or `sentinel-2-l2a`
  STAC item with `openSentinel2StacScene` from `purejsimage/geo/readers/sentinel2`,
  then pass the result to `analyzeSatelliteRegion` for NDVI, NDWI, color composites
  or the cloud mask in Node and browsers. Each band uses its own `raster:bands`
  scale, offset and nodata, and only the files the chosen products need are opened.
  `sentinel-2-l2a` values already include the offset that their metadata declares,
  so for items with `earthsearch:boa_offset_applied` it is not applied again.
- `HttpRangeSource.open` accepts `identityUrl`, the URL to record in source
  identity and evidence when the request URL carries a signed token.

### Compatibility

- If you handle every `GeoDiagnosticCode` in a TypeScript switch, add cases for
  `bsb-affine-fit`, `netcdf-index-dimensions` and `netcdf-coordinate-name-conflict`.
- Use `overlappingGeoGridExtents()` for grids that cross the antimeridian.
  The singular helper rejects overlaps that need two separate rectangles.
- CCITT fax errors from TIFF now start with "CCITT fax" instead of "TIFF CCITT
  fax". Group 3 and Modified Huffman errors name their own coding instead of
  Group 4. A TIFF directory with complex float64 samples (BitsPerSample 128,
  SampleFormat 6) raises `UNSUPPORTED_OPERATION` instead of `INVALID_INPUT`.

### Fixed

- Reuse the file handle and up to 64 KiB of local file pages for nearby
  detector samples in contiguous HDF5 arrays, including NCEM EMD.
  HTTP range selection and cache settings stay the same.
- Detect supported HyperSpy experiments with generic HDF5 names, large NDPI
  slides and ODIM radar files within the default scientific probe limits.
- Stop waiting when a STAC search, asset signer or initial range request is
  canceled. Recognize selected cloud groups from their Zarr metadata filenames.
- Keep signed URL tokens private. HTTP range errors leave out query strings and
  fragments, and `openStacAsset` records the unsigned asset URL as the source
  identity. STAC search and asset reads reject redirected responses even when a
  custom `fetch` follows redirects.
- Reject TIFF files with JPEG XL compression when they are opened or probed for
  metadata unless `openJpegXlSequence` is configured. Before, they failed only
  at decode.
- Reject irreversible or quantized JPEG 2000 segments in TIFF from their headers,
  before any tile is decoded. JPEG 2000 data in TIFF or NITF whose size, bit depth
  or signedness disagrees with the file is rejected at its SIZ marker.
- Parse ER Mapper headers in linear time. A crafted 64 KiB line took about
  2.7 seconds and now takes under a millisecond.
- Open GeoZarr CF longitude and latitude axes stored as float32, such as a
  global 0.1 degree grid. The reader allows for rounding in the stored type and
  still rejects values that are off the grid.
- Return correct values when one band is read from a multi-band tiled raster
  with samples wider than one byte. No current reader produced this layout.

## [0.26.0] - 2026-12-17

### Added

- The [scientific reader registry](docs/scientific-reader-registry.md) grows from
  36 to 106 readers. New readers include HDF5, NetCDF-4, NPZ, Zarr, Zeiss CZI,
  Nikon ND2, Leica LIF, NASA PDS3 and PDS4, and GRIB2. Check the
  [format limits](https://purejsimage.com/scientific-formats/) for each reader.
- Compare spectra from two regions with `readRegionSpectrum()`, sum or average
  selected channels with `reduceSpectralRange()` and form a virtual detector
  image with `reduceVirtualDetector()`. Use `exportScientificNpy()` to save
  native samples or `createVirtualOmeZarrStore()` to expose a dataset as OME-Zarr.
- Preview a selected image plane or crop in the browser, inspect spectra and
  [export a native array](docs/scientific-reader-registry.md#export-a-native-array).
- Read Delmic Odemis HDF5 spectra, intensity images, time traces and
  angle-resolved scans with [`delmicReader`](docs/scientific-reader-registry.md#delmic-odemis-hdf5).
  Select a measurement by acquisition path and a detector image by scan position.
- Read DigitalMicrograph series, Boolean masks and complex samples, early
  HyperSpy spectra, signed 64-bit NCEM EMD arrays and Bruker BCF energy by X
  planes. Gzip ENVI rasters expand into bounded memory at open.
- Read native planes through `document.pixelSpace` for GeoTIFF control points
  without a pixel scale and NetCDF grids with irregular coordinate vectors.
  The Geo reader keeps these arrays separate from affine grids.

### Changed

- Point documentation, package metadata and citation links to
  [PureJsImage/PureJsImage](https://github.com/PureJsImage/PureJsImage).
  The [agent guide](https://purejsimage.com/docs/agents/) links to the library,
  LabViewer and the independent image test corpus.

### Fixed

- Resolve OME-TIFF planes across companion files by filename, UUID and TIFF
  directory. Preserve irregular time coordinates and reject contradictory
  plane mappings. Keep 16-bit PNG samples in the scientific reader.
- Include `THIRD_PARTY_NOTICES` when reporting the unpacked npm package size.
- Correct ENVI map origins and BLO detector order. Read single-component
  LERC2 v4 tiles, ASCII grids with one sample per line and indexed EDF fields.
  Ignore FITS blank values outside the stored integer range.
- Keep single-vector HyperSpy RPL spectra and report the extra endpoint found
  in some EMSA 1.0 spectra. Set `strictPointCount` to reject count mismatches.
- Explicit GeoZarr and SRTM HGT probes report invalid JSON metadata and
  malformed tile sizes. Automatic detection can still skip unrelated inputs.
- Keep automatic documentation deployments tied to the same GitHub
  repository when its owner changes.

## [0.25.0] - 2026-12-16

### Added

- Read, embed and render HDR gain maps with `readJpegXlGainMap()`,
  `embedJpegXlGainMap()` and `renderJpegXlGainMap()` from `purejsimage/jpegxl`.
  JPEG XL output keeps compatible still-image maps through crops, resizes,
  quarter turns, flips and automatic orientation. Set `gainMap: false` to
  remove a map or `gainMap: true` to require one.
- Pass `threads` to `Image.open()` to use workers for eligible large JPEG XL
  stills in Node and browsers. Encoding supports effort 1. More workers use
  more memory. The default stays single-threaded.
- Inspect JPEG XL animation timing, embedded preview dimensions and extra
  channels with [`inspectJpegXl()`](docs/jpeg-xl.md#check-the-header-before-decoding).
  The packed frame size estimate now accounts for wide integers and Float32 output.
- Lossless JPEG XL can produce smaller 16-bit grayscale, RGB and RGBA files at
  [efforts 5, 7 and 9](docs/jpeg-xl.md#choosing-an-effort-for-16-bit-lossless-images).
  The extra search costs encoding time and temporary memory. Efforts 1
  (the default) and 3 skip it.
- Write 10-bit or 12-bit Rec. 2020 PQ and HLG AVIF stills with
  `encodeHdrAvif()` or `writeHdrAvif()` from `purejsimage/hdr`. Use
  `image.hdrAvif({ displayBoost: 4 })` to encode a rendered gain map.
- Write AVIF gain maps with straight alpha, one or three gain channels
  and matching sRGB or Display P3 primaries on SDR and HDR bases.
- Set `keyFrameInterval` on AVIF animations to search for motion in lossy
  frames or reuse unchanged lossless blocks. The default keeps each frame
  independent.
- Pass `threads` to `Image.open()` to read and write large AVIF grids in
  Node with up to four jobs. Large RGBA stills can encode exact alpha
  alongside color. The default uses one job.
- Decode AVIF inter-intra blending, film grain on dependent frames and
  progressive layers in color and alpha grid cells.
- Improve lossy 8-bit AVIF 4:2:0 compression for RGB8 and RGBA8 sources.
  The encoder uses the BT.601 matrix and tests additional prediction modes.
  Encoded bytes and file sizes can change at the same quality setting.
- Fix AVIF chroma prediction at clipped transform edges and scalar gain
  extraction from RGBA rows.
- Use `avif({ chromaSubsampling: '444' })` to keep full color detail in
  lossy AVIF stills. The default remains 4:2:0.
- Use `avif({ bitDepth: 10, quality: 85 })` for lossy 10-bit AVIF. Choose
  12 for 12-bit output. Both support grayscale, 4:2:0 and 4:4:4, with a
  separate alpha quality option.
- Set `bitDepth: 10` or `bitDepth: 12` with `avif({ lossless: 'rgb' })` to
  keep RGB and alpha at that precision. With `lossless: true` the encoder
  preserves the converted 4:2:0 planes. High-depth input can stay at 16 bits
  through a crop or resize until encoding.
- Use `colorOutput: 'preserve'` to decode 10-bit and 12-bit SDR AVIF stills
  and grids as 16-bit RGBA. The default display output remains 8-bit.
- Open a sequence with `animated: true` and use `avif()` to write a key-frame
  animation with optional alpha. Use `frameRange` and `delayMs` to select
  frames and set their timing. The `loop` option sets the total number of plays.
- Decode supported dependent AVIF frames for playback, ranges and seeks.
  Each color or alpha sample can include up to eight hidden reference
  pictures. Single-reference motion supports fractional translation, local
  warp, overlapped prediction and deblocking. Compound prediction supports
  average and distance weighting, wedge and difference masks, and skip blocks.
- Use `avif({ tileSize: 512 })` to write a large still as a grid. Odd-sized
  color grids use 4:4:4 and reject explicit 4:2:0.
- Decode AVIF key frames with AV1 timing and frame IDs, including independent
  spatial layers selected by `a1op`.
- Read a still AVIF's XMP packet with `readXmp()` from
  `purejsimage/photo-metadata`. Use `keepXmp()` to copy one UTF-8 packet
  unchanged to AVIF or JPEG XL from still AVIF, JPEG XL or explicitly
  enabled HEIF input. This can include private data. The limit is 16 MiB.
- Add [Jimp WebP, Express, Uppy, Node-RED, webpack, Vite and Astro integrations](docs/integrations.md).
  Each integration installs separately. The core `purejsimage` package still
  has zero runtime dependencies.

### Fixed

- Correct one-level sample errors in 8-bit AVIF `lossless: true` output.
  Encoded bytes can change. AV1 level signaling now follows image size.
- AVIF skips deblocking when both base luma levels are zero. Animated
  AVIF now honors premultiplied alpha track references. Encoding rejects
  translucent backgrounds that previously became opaque.
- AVIF grids now honor premultiplied alpha links between paired grids.
  Mixed straight and premultiplied cells remain unsupported.
- Use the correct 4x4 transform for lossless AVIF inter-frame chroma.
- Interpolate 4:2:0 and 4:2:2 chroma across AVIF grid seams and clamp the
  visible edges. Ordinary still crops read only contributing cells, including
  neighboring chroma when needed.
- Improve lossless AVIF RGB and alpha compression with directional
  prediction and entropy estimates. Predict red and blue detail from green.
- Filter eligible 8-bit, 10-bit and 12-bit AVIF stills in moving row
  windows, including images with aligned alpha.
- PNG output planning now accounts for the decoded AVIF sample depth and
  alpha channel.
- Brightness changes no longer tint neutral grays. Grayscale, threshold,
  histogram, overlays on gray images, warp backgrounds and SVG masks round
  exact Rec. 709 half steps consistently.
- `smartCrop()` now rounds half-pixel crop sizes the same way on both axes.
  Entropy crops use the same gray levels as `grayscale()`.
- TIFF decoding now preserves tags, JPEG tables and adjacent tiles when
  a custom source reuses a Node Buffer between reads.
- `metadata()` and `autoOrient()` now read EXIF orientation in PNG, WebP and
  still AVIF images. AVIF rotation and mirror properties take priority over EXIF.
- Resizing or re-encoding a PNG with only a `cHRM` color chunk now preserves
  the color coordinates without requiring an ICC profile.
- PNG thumbnails in JPEG, WebP, AVIF and GIF now use the same sRGB colors
  for equivalent 8-bit and 16-bit gamma, linear sRGB and Display P3 inputs.
- `keepIcc().png()` keeps the primary `cICP` color signal alongside the fallback
  ICC profile. Other formats reject requests to keep both.
- Saving an APNG or extracting a frame now keeps its PNG color signal.
- `window()` uses the original grayscale range for PNG, JPEG XL, TIFF, PGM
  and grayscale PAM images. JPEG 2000 applies the window before rounding
  samples to 8 bits or resizing.
- Extracted alpha masks no longer inherit a color curve. Keeping an embedded
  ICC profile after extracting alpha or applying a window raises `UNSUPPORTED_OPERATION`.
  JPEG XL masks keep their orientation and intrinsic dimensions when the
  geometry stays the same.
- Encoded overlays now match the canvas in sRGB, linear sRGB, gamma-tagged
  PNGs and Display P3. Converting the overlay leaves uncovered pixels alone.
  APNG frames blend in their original color space before conversion to sRGB.
- `rotate(0)` and full turns no longer clear a pending EXIF orientation.
- JPEG uses the first EXIF directory even when a later one has a rotation tag.
  JPEG, PNG, WebP and still AVIF can use XMP orientation when EXIF has none.
  JPEG to JPEG XL transcoding rejects an XMP rotation or mirror it would lose.
- Resizing a crop keeps the requested edges. JPEG crops use full-resolution
  samples when the image has subsampled color or the crop cuts through an
  8 × 8 block. JPEG 2000 and JPEG-derived JPEG XL crops also use full-resolution
  samples. This can take longer and use more memory for JPEG 2000.
- Resizing rounds half-pixel dimensions consistently. Opposite rotations
  keep the same canvas size when an edge lands on an integer.
- Resizing transparent edges keeps flat colors from getting brighter in
  JavaScript and WASM. `circle()` keeps transparent pixels hidden at the rim.
- Selecting a GIF frame restores the previous canvas as playback does.
  Frames that clear to transparency reserve one of the 256 palette entries.
- BMP, QOI, TGA, Netpbm and Radiance HDR accept cropped rows without padding
  after the last pixel. TIFF accepts the same layout from a WebP decoder.
- Hard gradient stops change color at the requested position. Offscreen SVG
  symbols count toward the bounds of filtered and masked groups.

### Performance

- Speed up JPEG entropy decoding, metadata reads, reconstruction and
  resizing. JPEG graphics and opaque PNGs can produce smaller files.
  The encoded bytes can change even when decoded pixels stay the same.
- Reduce work in transparent PNG resizing and in JPEG XL Modular and
  VarDCT processing.
- Eligible 8-bit AVIF stills now apply deblocking, CDEF and restoration in
  rows, including matching alpha. The decoder reuses released output bands.
  Filtered 10-bit and 12-bit frames still retain native YUV planes.
- Lossless AVIF 4:2:0 encoding now works in bands of up to 72 luma rows.
- AVIF grid crops skip reconstruction of cells outside the crop. The decoder
  reuses prediction and coefficient buffers and copies fewer rows during CDEF.
- Exact AVIF alpha encoding uses at most 68 padded rows of alpha samples,
  including when the first transparent pixel appears late in the image.

## [0.24.0] - 2026-12-15

### Added

- Preserve 8-bit pixels and alpha with `avif({ lossless: 'rgb' })`.
- Apply a 4 × 5 RGBA matrix, add overlapping colors, invert lightness or value,
  recolor an image and remove a background color. Measure the alpha-weighted
  average color or skip near-black and near-white backgrounds when finding the
  dominant color. See the [ImageScript migration guide](docs/migrate-from-imagescript.md).
- Render static SVGs with local styles, reusable symbols, masks, nested clips,
  group opacity, dashed strokes, rounded corners, arcs and simple filters.
  Draw paths with smooth curves and arcs. Supply fallback fonts for labels.
- Select an embedded HEIC thumbnail with `resolutionLevel` and decode 8-bit monochrome
  HEVC stills through the [experimental import](docs/codecs/heif-codec-support.md).
  Select a visible frame with `frame` or export a timed sequence with
  `animated: true`. The decoder now handles composition offsets, hidden reference
  pictures, single-reference HEVC P pictures, predicted stills, simple HEVC Mini
  images and 10-bit 4:2:0 Range Extensions stills. Use `frameRange` and
  `delayMs` to trim or retime playback. Hidden pictures and repeated reference
  decoding count toward the animation pixel limit.
- Grid crops skip tiles outside the region. Large photo
  conversions reuse HEVC scratch buffers. On Node.js, streaming PNG compression
  can overlap with filtering one more band of up to about 512 KiB per encoder.
  A failing sink may be reported after that band has been prepared.
- Use `image.to8Bit()` to prepare higher-depth still images for byte-based edits
  while keeping grayscale, RGB and existing alpha channels.
- Create canvases, trim borders, edit alpha and channels, and combine overlays,
  shapes, gradients and bitmap text. See the [drawing examples](README.md#draw-a-badge-and-place-several-overlays).
- Apply [warps](README.md#warp-an-image), row filters and color adjustments.
  Use [statistics](README.md#measure-an-image-and-choose-a-threshold) to extract
  palettes, normalize contrast or choose an Otsu threshold.
- Select and retime [animation frames](README.md#edit-a-range-of-animation-frames)
  and apply compatible edits to each frame.
- Read and write [photo metadata](README.md#copy-xmp-between-file-formats).
  Use Node or Web streams for input and output, or request encoded details with
  [`resolveWithObject: true`](README.md#get-encoded-output-details-or-a-data-url).
  Existing calls to `toBuffer()` still return bytes.
- Add resize kernels and [size constraints](README.md#resize-without-enlarging-small-uploads-and-write-a-stream).
  For small inputs, use `withoutEnlargement: 'clamp'` to cap the output box
  with cover or fill. The boolean option keeps its previous behavior.
- Convert a still WebP logo to PNG for React PDF while preserving transparency
  with the [Node.js recipe](examples/recipes/webp-to-png.ts) (#60).

### Fixed

- Decode full-range 8-bit 4:4:4 YCgCo AVIF colors and preserve partial
  32-bit BGRA icon alpha when a legacy mask conflicts with it.
- Decode AVIF color and alpha correctly when a custom image source reuses its read buffer.
- Respect the JPEG XL intensity target in sRGB XYB images and in grayscale
  XYB images with the sRGB transfer curve and D65 white point.
  This fixes brightness when decoding or encoding with a target other than 255 nits.
- Node PNG encoding now reports cancellation and failed writes to the caller.
  Aborting a completed write leaves queued duplex output readable. Reopening a
  changed input file fails before cached bytes can mix with the new file.
- JPEG thumbnails account for orientation storage after resizing. Crops retain
  full resolution when a resize keeps either axis unchanged. Progressive JPEG
  crop plans report the region the decoder reads.
- Timed HEIC thumbnails follow the selected orientation, and HEIC alpha uses
  its own clean aperture. Single-frame GIFs keep their requested delay.
- Output details follow the original EXIF orientation after flips and turns.
  Edits can use alpha added by rotation, and `to8Bit()` handles wide integer
  JPEG XL samples. Closed SVG strokes retain the first join, and faint paths
  and ellipses preserve their opacity.
- FITS wavelength selection respects separable PC and CD matrices. Cutouts
  reject unsupported legacy matrices. Cancelling a FITS write interrupts
  blocked Web stream writes, including gzip output.
- Reprojecting onto the same sky grid preserves missing pixels. Photometry
  excludes float32 ENVI ignore values, spectral variance handles missing
  channels, and full-sky HEALPix queries include the antipode.
- Histograms count values that round to the upper edge. Ending a spectral
  composite early closes all three channel readers.
- Concurrent renders from one local file now share the pending open and close
  the file after the last reader finishes.
- Reject Node `toFile()` destinations that refer to the input file, including
  hard links and symbolic links, before truncating the file.
- TypeScript projects using the `WebWorker` library can import `purejsimage/browser`
  and pass an `OffscreenCanvas` to `fromCanvas()` without adding DOM types.
- Switch between View image and Convert in the demo with the Left and Right arrow keys.
  Only the selected tab is in the Tab order (#65).

### Testing, CI and docs

- Find the [Sharp on Vercel guide](https://purejsimage.com/guides/sharp-vercel/) and related
  serverless fixes by error message. Searches for Jimp or Sharp still lead to the migration guides.
- Show how to match Jimp 1.7 `.posterize(4)` with a lookup table that preserves alpha (#62).
- Check that mirrored phone photos in the React upload example keep the sun on the correct side (#61).
- Ask contributors to discuss new dependencies with a maintainer before adding them.
- Explain why `toFile()` can write JPEG bytes to a file named `thumb.png` and how to save a PNG (#63).

## [0.23.0] - 2026-12-13

**FITS users upgrading from 0.22.0** should recompute measurements from the original
files if they used 64-bit floating-point images with non-default `BSCALE` or `BZERO`.
Version 0.22.0 returned the stored values without applying the scale or offset.

### Added

- Write FITS tables and compressed tiles, check HDU integrity and export coordinate-aware cutouts.
- Align and stack astronomical exposures, reproject sky measurements, measure stellar flux,
  extract spectra and explore HEALPix, HiPS, XRADIO and planetary SER data through explicit imports.
- Read additional XISF and ASDF data and write selected numeric arrays. Try the new workflows
  in the [astronomy viewer](https://purejsimage.com/astronomy/).

### Fixed

- Render and measure compressed FITS images when a row spans several tiles.
  The same fix applies to volume projections and spectral calculations.
- Release the input when a caller stops reading a shaded preview early.
- Apply `BSCALE` and `BZERO` to Float64 FITS images before reading spectra or exporting cutouts.
- Reject custom scaling and BLANK for 64-bit integer images in the plain FITS
  writer, matching the tiled writer and reader. Standard unsigned offsets still work.
- Read the equatorial reference frame from HEALPix headers and report unsupported
  equinoxes or conflicting frame names.
- Sample different columns when estimating ZScale display limits so gradients
  and repeating patterns remain visible.

### Performance

- Restore PNG encoding speed for full-color screenshots with transparency. The JavaScript
  encoder writes the same bytes.
- Reduce peak memory when resizing large BMP files by reusing decoded rows after the
  resize step releases them.
- Speed up JPEG color conversion and PNG row decoding in JavaScript. The optional
  WASM decoders also reduce JPEG and PNG memory use and speed up AVIF decoding.
- Reuse transform buffers when choosing JPEG XL tiles and narrow palette searches
  when dithering indexed PNG and APNG images.
- Estimate lossless WebP match costs from the transformed pixels at higher efforts.
- Process larger blocks of scientific data at a time in the Zstd, LZ4 and Blosc
  decoders and optimize xxHash64 checksums.

### Testing, CI and docs

- Use Node.js 26.15.0 LTS for development and CI. The package still supports
  Node.js 22 and newer, plus modern browsers.
- Exercise damaged FITS, ASDF, XISF and SER files in the corruption tests.
- Test that the thumbnail endpoint returns HTTP 400 and `Upload interrupted` without
  exposing the underlying error when an upload fails after the last byte.

## [0.22.0] - 2026-12-13

### Fixed

- Read Hubble FITS images with repeated `ORIGIN` strings. The reader keeps each header
  entry and omits `ORIGIN` from the summary when the values disagree.
- Restore the original Copy button label after repeated clicks.
- Find the 500 KB and 100 KB upload guides with searches like `500kb` and `100KB`.

### Added

- Explore Hubble images and a TESS light curve in the [astronomy viewer](https://purejsimage.com/astronomy/).
- Read FITS tables, exact 64-bit images, Rice and gzip tiles and whole-file gzip.
  Write uncompressed FITS images and cubes. Convert between pixels and sky coordinates
  for supported undistorted TAN headers.
- Read numeric ASDF arrays, monolithic XISF images and labeled astronomy Zarr
  cubes through the [scientific API](https://purejsimage.com/scientific/astronomy/).
- Save a single page from a scanned TIFF as a PNG with the new recipe.
- Search the documentation by task, format or API method with Ctrl+K or Cmd+K.
- Compare five resize modes and step through a baseline JPEG one strip at a time.
- Find the codec checklists, browser guide, architecture and benchmark archive in [docs](docs/README.md).
- Meet the contributors in the README and follow the updated first pull request guide.
- Limit WebP Huffman table memory per frame with `maxWebpHuffmanBytes`.
  Lossless WebP and compressed alpha default to 8 MiB.
- Allow up to 65,536 extra decompressed bytes per PNG raster with
  `createPngCodec({ maxExtraInflatedBytes })`. The default remains zero.
- Limit waiting inputs with `maxQueuedBytes` and control the browser worker's
  quality search cache with `maxCacheBytes`.
- Round corners and apply luminance or alpha masks with `purejsimage/rgba`.
- Compare first and repeated JPEG resizes in Node.js across Sharp, Jimp,
  PureJsImage, ImageScript and jSquash.
- Reproduce 96 Canvas crop measurements and try clipping a photo to the
  canvas when the browser crops the wrong region.
- Add a recipe that makes a wide logo and a square padded PNG from one source image.
- Check that a mirrored JPEG crop keeps the correct side of the photo.
- Build a standalone JPEG size limit tool with Bun in `examples/bun-attachment/`.
- Rank similar photos with `perceptualHash()` and `hammingDistance()` from
  `purejsimage/similarity`. Try the comparison in the browser.
- Measure text layout and wrapping with `measureText()` from `purejsimage/text`.
- Set `limits.maxAnimationPixels` to cap total canvas pixels across GIF, APNG
  and WebP animations. The limit is off by default.
- Opt into opaque black for missing PNG and APNG palette entries with
  `createPngCodec({ invalidPaletteIndex: 'opaque-black' })`.
- Run JPEG examples with Astro, Deno and Supabase, or import a Node-RED flow.
- Composite raw overlays, apply row masks, trim borders and compare RGBA8
  pixels with `purejsimage/rgba`.
- Download eight EXIF orientation test images and check browser previews.
  Try the React upload and migration starters or build a JPEG endpoint with
  Express, Next.js or Cloudflare Workers.
- Edit RGBA8 pixels, apply a mask or cut a round avatar with `purejsimage/rgba`.
- Find examples by task on the homepage. Follow the Jimp and Sharp migration
  guides or troubleshoot Lambda packaging, photo orientation and PNG transparency.
- Set `autoOrient` and a JPEG or lossy WebP byte limit in a browser worker.
- Keep just the Artist and Copyright tags from JPEG EXIF with `keepPhotoCredits()`.
- Generate a dominant color and BlurHash with `purejsimage/placeholder`.
- Assemble an animated PNG from RGBA8 frames with `purejsimage/apng`.
- Render simple SVG shapes, paths and labels to RGBA8 with `purejsimage/svg`.
  Labels require a font supplied by the caller.
- Try JPEG upload limits in the browser and reproduce the file size experiment
  in Node.js. New guides cover Uppy, thumbnails, responsive images and Jimp pixels.

### Changed

- Run focused checks for small contributions and select browser and corpus tests
  by codec. Reuse passing checks for matching merges and run the full suite nightly.
- Check crop and resize dimensions before transferring a buffer to a browser worker.
- Check `maxInputBytes` before reading WebP headers in `openWebpAnimation()`.
- Reuse AVIF transform samples across four frequencies and skip coefficient
  writes when estimating lossy encoding costs.
- Compress skewed symbol distributions in lossless WebP images and WebP alpha
  channels with shorter codes when the original tree exceeds the format limit.
- Add a first test to the contributor guide and fix local Astro development
  and preview when the server starts in the background.
- Split browser CI into parallel suites and reuse the validated site for Pages.
  Packing builds the library. Publishing still runs the full fast check.
- Update the 0.21.0 citation and link the existing research software records.

## [0.21.0] - 2026-12-12

### Added

- Use `fromRaw()` and `toRaw()` for gray, RGB and RGBA pixels in 8-bit, 16-bit
  or float32 buffers. The browser entry also supports `fromImageData()`,
  `fromCanvas()` and `toImageData()` for 8-bit sRGB pixels.
- Run crop, resize and encode jobs in a dedicated Web Worker with `purejsimage/worker`.
  The client supports cancellation, progress and a bounded queue. Byte inputs are
  copied by default. Opting into transfer detaches the whole buffer on acceptance.
- Use `purejsimage/variants` to make several sizes and formats from one still image.
  JPEG thumbnails can reserve a working memory budget. `purejsimage/encode-to-size`
  searches for a JPEG or lossy WebP that fits a byte limit.
- Position a cover crop around a focal point, pick a region with `smartCrop()`
  or remove transparent borders with `trimTransparent()` from `purejsimage/smart-crop`.
- Read APNG frames and convert animations between PNG, GIF and WebP. Open an APNG
  with `{ animated: true }` for the animation or `{ frame: 0 }` for its first frame.
  The default image can be a separate preview.
- Compare lossless PNG filters with `png({ optimize: true })` or opt into lossy
  palette reduction with `quantize`. Quantization holds the input samples and
  uses one palette for all frames of an APNG.
- Crop a JPEG on its block grid with `preserveCoefficients: true` to avoid
  another round of compression.
- Lossy WebP supports `lowMemory` to bound YUV row storage and `effort: 6` to
  search more predictors and adjust quantization. Each can change the output.
  The default encoder keeps its previous output.
- `jpeg({ optimize: true })` writes smaller JPEGs at the same visual quality. It weights
  quantization by frequency, picks quantization for graphics from the first rows, reduces ringing
  beside sharp strokes, lowers small coefficients when longer zero runs save enough bits, and
  builds baseline Huffman tables from up to 1 MiB of coefficients. Quality 95 and above uses 4:4:4
  chroma in this mode unless `chromaSubsampling` is set. At SSIMULACRA2 70 the 1204x800 fox photo
  is 23,105 bytes (jSquash 23,198, Sharp 26,234) and a workbench screenshot is 28,888 bytes
  (jSquash 29,419, Sharp 39,319). At score 70 the files are 11% to 41% smaller than the default
  encoder's. On five test images at scores 50, 70 and 90, the files are smaller than Sharp's at all
  15 points and smaller than jSquash's at 14. Encoding in this mode took 5% to 183% longer than the
  default in our tests. Default output is unchanged. The WASM JPEG
  accelerator leaves this mode to the TypeScript encoder.

### Changed

- Progressive JPEG thumbnails use less memory for coefficients. Large RGBA
  downscales reuse released PNG blocks. AVIF decoding reuses work in restoration,
  inverse transforms and arithmetic decoding.

Speeds below are paired medians against 0.20.0 on an idle machine.

- PNG output in Node is faster, with the same bytes on every benchmark file. Short filtered rows
  are batched before zlib (77 writes instead of 301 for a 2400x2400 JPEG to PNG), and large
  `toBuffer()` output uses 256 KiB zlib pages. JPEG to PNG is 15% faster in TypeScript and 27%
  faster with the WASM accelerators, with 14% lower peak memory. AVIF to PNG is 5% faster in
  TypeScript and about 18% faster with WASM.
- The default JPEG encoder skips the forward DCT and quantization for blocks of one flat color, with
  identical output. A 1200x480 logo PNG to JPEG is 20% faster.
- With the WASM accelerators, JPEG decode and resize are faster with byte-identical output. The
  Rust JPEG decoder extracts signed amplitudes with a bit rotation, uses a second lookup table for
  common long AC codes, and clears only the coefficients a reduced IDCT reads. The Rust resize
  pairs columns from both halves of the output row, widens bytes with SIMD, and sums premultiplied
  RGBA box blocks with SIMD. Resizing a 4000x3000 JPEG to 1200 px is 10% faster, the Twilio MMS
  workflow 9%, the 6000x4000 photo pipeline 6%, and crop and resize 3%.
- Lossless WebP decoding is faster with identical pixels. TypeScript expands entropy codes one row
  at a time, and TypeScript and Rust share packed Huffman tables, so WASM no longer rebuilds code
  trees. TypeScript copies repeated pixels in bulk, and Rust uses specialized scalar and SIMD
  predictor loops. A 4000x3000 lossless WebP resized to JPEG is 21% faster in TypeScript and 23%
  faster with WASM. A 400x301 lossless WebP with alpha to PNG is 20% and 14% faster.
- Lossy WebP decoding is faster with identical pixels. TypeScript reads coefficient probabilities
  in scan order, handles zero runs directly, refills two bytes at a time, and reuses released output
  bands (one band allocation instead of 125 for a 1600x2000 image). Rust reconstructs directly into
  its row planes and checks bounds once per SIMD filter operation. A 1024x772 lossy WebP to PNG is
  27% faster in TypeScript and 13% faster with WASM. A 1600x2000 WebP resized to JPEG uses 10% less
  peak memory in TypeScript and is 3% faster with WASM. A 4000x3000 lossy WebP resized to JPEG uses
  13% less peak memory in TypeScript.

### Testing, CI and docs

- Added reproducible comparisons for multi-size uploads, byte-limited attachments,
  transparent screenshots, browser responsiveness and WebP at matched visual quality.
- The JPEG chart on the website's `/quality/` page includes the optimized encoder.
- The OME-Zarr viewer turns off its label controls while a store reopens, so a label picked during
  the reopen is no longer lost. Reset cancels queued screen updates so they cannot restart tile
  requests after the counters clear. The browser test now waits on counters and held tile requests
  instead of a short-lived loading marker, which made it fail at random in WebKit.

## [0.20.0] - 2026-12-06

### Added

- `blur()`, `grayscale()`, and `modulate()` process streamed 8-bit gray, RGB, and RGBA images.
- `jpeg({ preserveCoefficients: true })` writes JPEG to JPEG orientation, quarter turns, and flips
  by moving the quantized DCT coefficients instead of decoding and re-encoding, so there is no new
  compression loss. A turn that would move a partial edge block to the top or left throws unless
  `trimEdges: true` is also set, which drops that partial block row or column.
- `purejsimage/accelerators/wasm/avif` is an optional Rust/WASM accelerator for AVIF decoding. It
  decodes whole AV1 tiles in Rust: entropy decoding, prediction, inverse transforms, deblocking,
  CDEF, loop restoration and color conversion, in a bounded window of superblock rows. It covers
  8-bit and 10-bit stills, alpha items, multi-tile frames and grids, with pixels identical to the
  TypeScript decoder on all 107 committed AVIF files. A failure falls back to TypeScript mid-image
  without repeating or dropping rows. With the WASM accelerators, the 1204x800 fox resized to JPEG
  takes 61% less time than with the earlier filter-only accelerator (212 to 83 ms), crop and resize
  72% less (199 to 57 ms), and full decode to PNG 33% less, with 13% to 14% lower peak memory. A
  3840x2160 image with alpha decodes in 0.6 s instead of 12 s. The WASM files are 301 KB (scalar)
  and 346 KB (SIMD), or 88 KB and 105 KB gzip. The default TypeScript decoder does not load them.
- `image.text()` draws text with a font loaded by `loadFont()` from the new `purejsimage/text`
  entry. It reads TrueType and CFF outlines, WOFF 1 through `loadFontAsync()`, Unicode `cmap`
  formats 4 and 12, and kerning from `kern` and `GPOS` pairs. It wraps at `maxWidth`, aligns left,
  center or right, and places glyphs at quarter-pixel steps. You supply the font; none is bundled.
  Complex shaping, right-to-left layout, hinting, color fonts, CFF2 and WOFF2 are not supported.
  The text entry is 34 KB minified (14 KB gzip), and the core bundle grows by 241 bytes. Drawing a
  48 px line on a 1200 px image takes about 0.3 ms with a warm font.
- `avif({ quality, lossless, alpha, effort })` writes lossy AVIF. The encoder searches 4x4 to 32x32
  partitions, directional, smooth, Paeth and chroma-from-luma prediction, DCT, ADST and identity
  transforms, two to eight color palettes on graphics, and per-superblock delta-Q, and picks
  deblocking and CDEF strengths. Every tested file decodes to the encoder's own reconstruction in
  dav1d. At matched SSIMULACRA2 it writes smaller files than jSquash on 7 of 16 test images and
  larger files than Sharp on all 16; screenshots and charts show the largest gap.
- `sharpen()` applies a Gaussian unsharp mask to streamed 8-bit gray, RGB, and RGBA rows.
- `composite()` blends an encoded overlay onto streamed rows with gravity, offsets, and opacity.

### Changed

- PNG output in Node prepares the next filtered block of up to 256 KiB while zlib compresses the
  previous one, instead of only blocks up to 128 KiB. Full-size PNG output of the 1204x800 AVIF fox
  takes 8.9% less time with the TypeScript decoder (421.6 to 386.1 ms) and byte-identical files. The
  extra memory is at most one 256 KiB block.
- `avif()` now writes lossy AVIF by default at quality 72. Across 16 test images its median
  SSIMULACRA2 matches Sharp's default within 0.1 point, and its files total 41% more bytes than
  Sharp's defaults. The 4000x3000 JPEG resized to an 800x600 AVIF drops from 475,947 to 99,431
  bytes, and encoding takes 35% less time (914 to 589 ms). Pass `lossless: true` for the previous
  output, which is unchanged byte for byte. Alpha stays lossless unless you pass `alpha` quality.
- Default TypeScript AVIF decoding is faster on large images with identical pixels. CDEF skips
  blocks it cannot change and prepares its filter taps once per block, chroma deblocking is
  simpler, and DC transforms no longer allocate edge arrays. A 3840x2160 image with alpha decodes
  in 1.3 s instead of 9.6 s, a 16-tile 4K image in 0.8 s instead of 3.9 s, and wide grids about 21%
  faster with 16% lower peak memory. The fox resize is 3.9% faster and other small images are
  unchanged.
- With the WASM accelerators, JPEG workflows are faster with byte-identical output. Progressive
  resize takes 19.6% less time (228 to 183 ms), the 1024 px MMS workflow 10.8% less, the 1200 px
  resize 7.5% less, crop and resize 7.9% less, the northstar pipeline 5.8% less, and a 2048x2048
  PNG to JPEG 7.4% less. Baseline AC decoding is faster, progressive refinement skips coefficients
  outside the crop, the SIMD encoder skips empty coefficient runs, and vertical resize taps are
  processed in pairs. The WASM files grow by 2 to 11 KB.
- TypeScript JPEG decoding is faster with byte-identical output. Reduced-resolution baseline decoding
  reads packed AC coefficients, the 4x4 inverse DCT converts samples faster, progressive refinement
  reads each coefficient once, 4:2:2 chroma is interpolated in pairs (dropping 60 KB of lookup
  tables), constant 8x8 blocks are reconstructed directly, and crop geometry is resolved once per MCU
  band. With the default TypeScript engine, the 4000x3000 JPEG resized to 1200 px takes 18% less
  time (425 to 348 ms), the 1024 px MMS workflow 18.5% less, crop after resize and the sharpen and
  quarter-turn workflows 16% to 18% less, progressive resize and crop-resize about 9.5% less, JPEG to
  PNG 8.7% less, and auto-orient 3.4% less.
- Codecs and readers that only need to decode JPEG now import the JPEG decoder alone. The JPEG XL
  specialized entry and the TIFF, OME-TIFF and Aperio SVS readers are 25 to 28 KB smaller.
- AVIF preserves nonopaque input with an 8-bit lossless alpha item. Pass `background: "#ffffff"`
  for the previous white background.
- AVIF decoding in TypeScript is 5% to 7% faster with identical pixels. Loop restoration shares
  box sums between passes and uses less scratch memory per band, adaptive probability updates take
  fewer steps, inverse transforms write residuals straight into prediction rows, and coefficient
  scan contexts are cached. The 1204x800 fox decodes to PNG about 5% faster, and the resize and
  crop-resize workflows are about 7% faster.
- EXIF auto-orient is faster with byte-identical JPEG output: 12% with the WASM accelerators
  (about 70 ms instead of 80 ms for a 1200x1800 photo) and 7% in TypeScript. The 90 degree
  transposition copies RGB in packed pairs and still keeps one compact copy of the frame.
- PNG encoding is faster with byte-identical files. The adaptive filter stops scoring the None
  filter once it loses, row history is copied once per batch, and on Node large PNGs fill the next
  deflate block while zlib compresses the current one. JPEG to PNG takes 7.6% less time in
  TypeScript (with 12% lower peak memory) and 11% less with the WASM accelerators. Lossless WebP
  to PNG is 6% to 7% faster.
- The TypeScript Lanczos resize computes two neighboring RGB outputs from shared reads and writes
  gray and RGB rows as consecutive bytes. Output is byte-identical. The 4000x3000 JPEG resized to
  1200 px takes 7% less time, the 1024 px MMS workflow 8% less, and crop after resize 10% less.
- The TIFF decoder reuses its output block when the next pipeline step releases it, as the JPEG
  decoder already did. Resizing a 4000x3000 RGB TIFF no longer allocates a new 384 KB block for
  every 32 rows (36 MB per image). The TypeScript TIFF to 1000 px JPEG workflow takes 53 ms
  instead of 64 ms with 21% lower peak memory, and it no longer switches between a 54 ms and a
  63 ms speed from one process to the next. Output is byte-identical.
- Lossy WebP encoding is faster with byte-identical files. The encoder no longer copies transform
  buffers for each candidate, rounds signed coefficients directly, shortens the boolean coder's
  hot path, reuses color conversion for repeated RGB pixels, and keeps only the edges later
  predictors need for fully transparent blocks. The transparent logo encodes in 36 ms instead of
  49 ms in TypeScript; the 1200 px photo takes 230 ms instead of 244 ms with the WASM
  accelerators; resizing the 36-frame animated WebP takes 4.6% to 6% less time on both engines.
- The lossy WebP encoder writes much smaller files for graphics. It fills the hidden color under
  fully transparent pixels from nearby visible pixels, as libwebp does by default, predicts thin
  lines better, and stores empty blocks more compactly so larger images can use skip flags. At
  equal PSNR and SSIM, graphics files are about 35% smaller on average (the transparent logo 65%,
  a line chart 18%, text 3 to 4%), and photos are unchanged. The transparent logo at quality 75
  drops from 9,876 to 3,796 bytes while PSNR rises from 42.95 to 48.67 dB; Sharp/libwebp writes
  6,088 bytes at 47.51 dB. Encoding the logo is also faster: 50 ms instead of 66 ms in
  TypeScript and 42 ms instead of 48 ms with the WASM accelerators. Lossy WebP output no longer
  keeps the color values of fully transparent pixels; their alpha stays exact.
- The TypeScript JPEG encoder keeps one fast compiled version. V8 had discarded and recompiled the
  entropy coder each time the last bit writer of an image was garbage collected, so small JPEG
  outputs ran at two speeds about 13% apart. The constant Huffman tables now live in one
  long-lived writer. PNG to JPEG takes about 22 ms instead of 27 to 28 ms, and TIFF to JPEG about
  3% less, with byte-identical files.
- The optional WASM resize accelerator sums 4x4 RGB box blocks four pixels at a time with exact
  averaging. Resizing the 4000x3000 TIFF to a 1000 px JPEG with the WASM accelerators takes about
  40 ms instead of 42 to 52 ms, with 5% lower peak memory, and is now faster than the TypeScript
  resize. Output is byte-identical.

### Testing, CI and docs

- `npm run fuzz:release` now also damages committed AVIF samples for the optional WASM AVIF
  accelerator and generated TrueType, CFF, CID-keyed CFF and WOFF fonts for `purejsimage/text`. Each
  AVIF build gets 1,536 copies per sample (single tile, multi-tile, alpha, grid and 10-bit), and
  each font 512 copies plus targeted table, charstring and WOFF edits. Every copy must decode or
  load cleanly or throw `ImageError`, and AVIF copies that both decoders accept must match pixels.
  The campaign found no failures.
- The existing codec fuzz test gave every case a slice of the same file-backed buffer, so bit flips
  accumulated from case to case. Each case now mutates its own copy.
- The website has a new `/quality/` page with rate-quality charts for JPEG, WebP, AVIF and JPEG XL
  against Sharp, jSquash, ImageScript, Jimp and wasm-vips. `npm run quality:curves` regenerates it.
- The public web codec, competitor and GIF benchmarks were republished on 2026-12-06.

## [0.19.0] - 2026-11-27

### Added

- GIF output: `image.gif()` and `encode('gif')`. Images with 256 or fewer colors keep their exact
  colors. Other images get a Wu palette refined with three k-means passes, and Floyd-Steinberg
  dithering in serpentine order that fades out where the source already has edges or texture
  (`dither` from 0 to 1, default 1). Alpha below 128 becomes transparent. On 600 px photos and a
  smooth gradient, plain PSNR is 0.4 to 2.4 dB below Sharp/libimagequant and PSNR after a 3x3 blur
  matches or beats it, with files from 16% smaller to 8% larger. The 2400x3000 portrait resized to
  800 px and written as GIF takes 519 ms against 569 ms for ImageScript and 961 ms for Sharp.
- Animated GIF: `open(input, { animated: true })` runs crop, resize, rotate, flip, and flop on
  every frame and writes an animated GIF with the source delays and loop count. Each frame stores
  only its changed rectangle, with unchanged pixels inside it written as transparent, and the
  encoder chooses each frame's disposal one frame later so pixels that turn transparent are
  cleared. `{ frame: n }` now selects any frame. `openGifAnimation()` and `encodeGifAnimation()` in
  `purejsimage/codecs/gif` read and write frames directly. A 36-frame 480x270 photographic GIF
  resized to 240 px takes 296 ms against 371 ms for ImageScript and 3,765 ms for Sharp; the
  70-frame CC0 GIF resized to 100 px takes 58 ms against 72 and 85 ms.
- Optional WASM resize accelerator at `purejsimage/accelerators/wasm/resize`. Register
  `wasmResizeAccelerator` in the `accelerators` list to run Lanczos 3 resizing and the box
  pre-shrink for `rgb8` and `rgba8` images in Rust/WASM, including premultiplied alpha and opaque
  RGBA. Output is byte-identical to the TypeScript resize in the scalar and SIMD builds. It works
  on the same bounded rows as the TypeScript kernel and falls back to TypeScript for other kernels
  and formats, or if WASM fails during a resize, without repeating rows. Applications that do not
  register it are unchanged. Each build is about 32 KB (11 KB gzipped). With the JPEG, PNG and WebP
  accelerators also registered, resizing a 12 MP JPEG to 1200 px takes 173 ms instead of 246 ms,
  and the 1024 px MMS JPEG workflow 169 ms instead of 250 ms.
- Animated WebP: `open(input, { animated: true })` decodes every frame of an animated WebP,
  applying alpha blending and disposal, and `webp()` writes animated WebP. Each output frame encodes
  the rectangle that changed, at even offsets; when every changed pixel is opaque the frame blends
  with transparent unchanged pixels, otherwise it replaces the rectangle exactly. Durations and
  the loop count carry over unless `loop` is set. `{ frame: n }` selects one frame, and
  `openWebpAnimation()` and `encodeWebpAnimation()` in `purejsimage/codecs/webp` read and write
  frames directly. Lossless frames decode exactly like libwebp, including partial-alpha blending.
  The 36-frame lossy WebP resized to 240 px takes 461 ms against 645 ms for ImageScript and
  292 ms for Sharp; converting it to GIF takes 804 ms against 1,187 and 6,920 ms.
- ICO output: `image.ico({ sizes })` writes one entry per size, 16, 32, and 48 by default, up to
  256. Each size fits the image on a transparent square with Lanczos resizing. Sizes below 256 are
  32-bit BMP entries with AND masks; 256 is a PNG entry.
- The benchmark suite adds a `gif` profile with generated 36-frame photographic and 24-frame
  transparent sticker GIFs, animated resize and round-trip workflows, last-frame decoding, and
  photo and logo GIF output, plus a favicon workflow in the `ico` profile. Every GIF frame of the
  output is decoded with omggif during validation. The performance page and README now publish
  GIF speed and peak memory charts against Sharp, ImageScript, and Jimp.

- `open(input, { threads })` turns on parallel PNG compression in Node. It is off by default; the
  default single-threaded path, its output bytes, speed and memory are unchanged. With
  `threads: 4`, Node compresses filtered scanlines in 384 KiB chunks on its libuv thread pool, at
  most four jobs per image, each primed with the previous chunk's last 32 KiB so the joined zlib
  stream compresses almost as well. Allow roughly 1.5 MiB of extra memory per job. Pixels are
  identical and files stayed within 1% of the default size on the benchmark images. AVIF to PNG
  takes 319 ms instead of 475 ms with `threads: 4`. Images with at most 384 KiB of scanlines,
  single-threaded runtimes and browsers use the sequential compressor. The benchmark suite adds a
  separate `purejsimage-threads` engine for this mode.

### Changed

- Still images run their transforms in the pipeline executor's own loop again instead of the
  shared helper added for animation. With the helper, V8 discarded and recompiled the JPEG encoder
  and TIFF reader code, and the TypeScript 4000x3000 TIFF to JPEG workflow ran about 5% slower;
  the restored loop measured 3.1% faster in a same-path comparison, with no change on the other
  workflows checked.
- The benchmark hillclimb runner now runs the base and candidate builds from one shared path.
  Running them from different directories had shifted identical code by up to 16% in peak memory
  and 13% in time on some workflows.
- The lossy WebP encoder now uses four more VP8 tools: a normal loop filter on textured images
  at a level set from the quantizer, two segments that give smooth-gradient macroblocks a finer
  quantizer, coefficient probabilities learned from the start of each frame, and skip flags for
  macroblocks with no coefficients when the whole frame fits in that sample. The `quality` scale
  is unchanged. At equal PSNR and SSIM, files are on average 10.5% and 16.8% smaller on six
  photos and 20.5% and 23.0% smaller on five graphics. The transparent logo at quality 75 drops
  from 12,222 to 9,876 bytes while PSNR rises from 42.16 to 42.95 dB; Sharp/libwebp still writes
  6,088 bytes at 47.51 dB. Encoding is also faster: the logo takes 64 ms instead of 72 ms in
  TypeScript and 48 ms instead of 67 ms with the WASM accelerators, and the 12 MP photo 561 ms
  instead of 574 ms and 248 ms instead of 263 ms.
- The optional WASM accelerators are faster again, with output unchanged. With all of them
  registered:
  - resizing the transparent 1200x480 logo PNG to 800 px takes 11 ms instead of 27 ms, against
    11.6 ms for Sharp single-thread, because the resize accelerator skips fully transparent spans
    and reuses results for repeated pixel groups. In Node the PNG encoder also lets deflate buffer
    one filtered block, so the TypeScript engine takes 41 ms instead of 44 ms;
  - resizing a 12 MP JPEG to 1200 px takes 113 ms instead of 121 ms, from a shared bit buffer for
    short Huffman codes, symmetric terms in the half-scale inverse DCT, and quantizing four
    coefficients at a time in the SIMD JPEG encoder;
  - resizing the lossy 1600x2000 WebP portrait to a JPEG takes 92 ms instead of 105 ms, from
    packed arithmetic-decoder state, fixed mode-tree offsets, skipping loop-filter edges with no
    change, and inverse transforms on four coefficients at once;
  - applying EXIF orientation 6 to a JPEG takes 79 ms instead of 92 ms.
- Lossy WebP decoding now uses bilinear chroma upsampling and BT.601 fixed-point color
  conversion, in TypeScript and in the optional WASM accelerator. Decoded pixels now match libwebp
  exactly on all 224 lossy still images in the Imazen WebP corpus and on the five lossy benchmark
  images; before, 48 corpus images matched and the rest averaged 42 dB PSNR. Nearest-neighbor
  chroma had shown most on saturated edges. The TypeScript decoder is about 1% slower, and PNG
  files written from decoded WebP photos can be a few percent larger because the chroma is
  smoother.
- The lossy WebP encoder now chooses a prediction mode for every macroblock: the four 16x16 luma
  modes, the ten 4x4 luma modes and the four chroma modes, scored by distortion plus estimated
  bits. Before, every block used DC prediction. On six test images at quality 50, 75 and 90,
  files are 1.4% to 24.7% smaller with higher PSNR and SSIM in all 18 cases; the transparent logo
  at quality 75 drops from 15,034 to 12,222 bytes. Encoding a 12 MP photo is about 10% slower in
  TypeScript; the extra working memory is one macroblock row.
- In Node, PNG decoding inflates image data with `node:zlib` in 64 KiB chunks instead of the
  web `DecompressionStream`, which cut the hand-offs on the 100 MP test image from 24,698 to
  6,386. Browsers are unchanged. With only TypeScript codecs, resizing a 12 MP PNG takes 269 ms
  instead of 297 ms with 6% lower peak memory.
- The optional WASM accelerators are faster. With all of them registered:
  - resizing a 12 MP JPEG to 1200 px takes 121 ms instead of 173 ms, from faster Huffman
    lookups, half-scale inverse DCT and 4:2:2 conversion in the JPEG decoder and SIMD vertical
    filtering in the resize accelerator, with output still identical to TypeScript;
  - the 100 MP PNG downscale takes 641 ms instead of 893 ms with 6% lower peak memory;
  - resizing the lossy 1600x2000 WebP portrait takes 105 ms instead of 152 ms with 12% lower peak
    memory, because the WebP accelerator now decodes a whole macroblock row per call.

- The optional JPEG WASM accelerator now decodes progressive JPEG: DC and AC first and
  refinement scans, end-of-band runs, and restart intervals, at full, 1/2 and 1/4 scale. It keeps
  compact coefficient planes and reconstructs rows in bounded bands, like the TypeScript decoder,
  and the pixels are identical. If WASM fails, TypeScript finishes the rows that remain. Resizing
  the progressive 12 MP test JPEG to 1200 px on the WASM engine takes 264 ms instead of 554 ms.
  Progressive crops and 1/8-scale decodes still use TypeScript.
- The optional WebP WASM accelerator now runs VP8 coefficient decoding, prediction, inverse
  transforms and loop filtering, and VP8L entropy decoding for streams without a color cache.
  Decoded pixels are unchanged. Resizing the 1600x2000 lossy WebP portrait to a JPEG takes 152 ms
  instead of 227 ms with 14% lower peak memory, and the lossy photo to PNG 110 ms instead of 133 ms.
  The scalar module grew from 9 KB to 27 KB (4 KB to 11 KB gzipped).
- PNG CRC checks switch to an eight-bytes-at-a-time table once 256 KiB has been checked. Small
  PNGs keep the byte loop, which is faster before V8 optimizes the larger loop. The optional PNG
  WASM decoder also reads the previous row in place instead of copying it for each row.
- GIF decoding reads every frame descriptor up front and composites frames on one canvas, with
  disposal methods 0 to 3. LZW data is gathered from its sub-blocks before decoding, codes are
  read with one 16-bit refill, and opaque pixels are written as 32-bit values. Selecting a frame
  skips frames hidden behind a later full-canvas frame without transparency. Opening an animated
  GIF without `animated` or `frame` still fails; the error now names both options.
- PNG output from 8-bit RGB or RGBA pixels is now an indexed PNG when the image has 256 or fewer
  colors and the indexed file is smaller. The pixels are the same. The encoder compresses the RGB
  or RGBA stream and an 8-bit palette-index stream side by side, stops the index stream when a
  257th color appears, and writes the smaller complete file. The logo crop benchmark now writes
  3,611 bytes instead of 5,645, the 200 x 200 GIF frame 472 bytes instead of 1,173, and the
  256-color TIFF 20,668 bytes instead of 46,502. Compressing twice adds about 1 ms to those
  conversions. Photos usually need a 257th color in their first rows; Earthrise, whose top half
  is almost all black, converts in 224 ms instead of 217 ms. Until the encoder knows the color
  count, it holds compressed output in memory instead of writing it to the sink. Opaque indexed
  files decode as `rgb8`. Grayscale and 16-bit output are unchanged. Pass
  `png({ palette: false })` to always write grayscale, RGB or RGBA.
- Resizing RGBA images with Lanczos 3 is faster with identical output. Each pair of neighboring
  output pixels now shares one read and premultiplication of every source pixel they both use,
  from a coefficient table capped at 512 KiB. A 4000 x 3000 transparent PNG resized to 2048 px
  wide and saved as JPEG takes 786 ms instead of 873 ms, and the transparent logo resize to PNG
  is 10% faster.
- Lossy WebP with alpha and lossless WebP convert to PNG faster with identical output. WebP copies
  compressed alpha straight from each decoded lossless row into the output, the lossless decoder
  handles its first predictor row outside the hot loop, and PNG adaptive filtering keeps the
  Average residuals it computes while scoring a row after an Average row. The 800 x 600 lossy
  WebP with alpha converts to PNG in 68 ms instead of 78 ms, and the 386 x 395 lossless WebP in
  31 ms instead of 36 ms.
- The optional JPEG WASM decoder now handles half- and quarter-resolution decoding and reduced
  4:4:4 crops, which used to fall back to TypeScript. It also uses a faster full-resolution inverse
  DCT and exact integer color conversion, and refills compressed input between MCUs, so its WASM
  memory for a 4000 x 3000 photo is 576 KiB instead of 5.1 MiB. With `wasmJpegAccelerator`
  registered, the 1200-pixel JPEG resize benchmark takes 244 ms instead of 437 ms (TypeScript:
  448 ms), JPEG crop and resize 273 ms instead of 464 ms, and the 24-megapixel photo pipeline 379 ms
  instead of 660 ms. Decoded pixels are unchanged, and the decoder `.wasm` files are about 20%
  smaller.
- The optional PNG WASM accelerator is faster than the TypeScript path again. It rebuilds Paeth rows
  with SIMD for four-byte pixels, scores adaptive filters with SIMD, reuses Paeth residuals, skips
  all-zero rows, writes inflated data straight into WASM memory and reuses output blocks that the
  pipeline releases. With `wasmPngAccelerator` registered, PNG resize takes 275 ms instead of 375 ms
  (TypeScript: 300 ms), PNG crop and resize 225 ms instead of 309 ms, JPEG to PNG 123 ms instead of
  231 ms, and the 100-megapixel downscale 1115 ms instead of 1252 ms with 194 MiB peak RSS instead of
  208 MiB. Output bytes are unchanged.
- Rotation by an arbitrary angle is faster with identical output. It samples from a bounded
  96 x 96 RGBA window, copies areas where all four source pixels match, skips transparent margins,
  and reads neighboring temporary tiles together, so the benchmark logo needs 903 tile reads instead
  of 2,920. Rotating the 1200 x 480 transparent logo by 17 degrees to JPEG takes 65 ms instead of
  168 ms, with 12% lower peak RSS.
- PNG decoding, RGBA resizing and JPEG encoding are faster with identical output. PNG Paeth rows
  are rebuilt one byte lane at a time and swapped instead of copied. The RGBA resize reads each
  pixel as one 32-bit word, takes alpha scales from a table and adds four vertical taps per pass.
  The JPEG encoder blends alpha in integer math, rounds quantized coefficients faster and writes
  common AC codes with their magnitude bits from one 8 KiB table. A 4000 x 3000 transparent PNG
  resized to 2048 px wide and saved as JPEG takes 872 ms instead of 1106 ms, a 2048 x 2048 noise PNG
  converts to JPEG in 332 ms instead of 373 ms, PNG crop and resize is 15% faster, and JPEG resize
  is 3 to 5% faster.
- PNG adaptive filtering and lossless WebP encoding and decoding are faster with identical output.
  PNG Paeth scoring uses a 256 KiB lookup table that loads with the PNG encoder. Lossless WebP
  decoding skips channels whose Huffman code has one symbol. The lossless encoder sizes its LZ77
  token storage from runs of equal pixels, skips zero pixels when it chooses color transforms,
  reuses palette indices, and predicts and packs the lossy alpha plane in one pass. PNG to lossless
  WebP takes 100 ms instead of 127 ms, lossy WebP to PNG 146 ms instead of 162 ms, and the
  transparent logo's lossy WebP encode 72 ms instead of 89 ms with the same 16,264-byte file.
- A resize now runs before a flip, flop, rotation by a multiple of 90 degrees, or EXIF
  auto-orient that comes ahead of it in the pipeline, so the orientation step moves the smaller
  image. This applies when the resize cannot crop or pad: a single dimension, or `fit` set to
  `fill`, `inside` or `outside`, with any kernel except `nearest`. A JPEG rotated 90 degrees and
  resized also gets the same reduced-resolution decode as a plain resize. On the 12-megapixel
  benchmark JPEG, rotate 90 then resize to 1200 px wide takes 572 ms instead of 1013 ms, with
  154 MiB peak RSS instead of 192 MiB. A 2.16-megapixel phone JPEG with EXIF orientation 6
  auto-orients and resizes to 800 px in 90 ms instead of 153 ms. PNG and other inputs without
  reduced-resolution decoding give identical pixels. JPEG output differs slightly because of the
  reduced-resolution decode, as a plain JPEG resize already does.
- Resizing RGBA images with transparent areas is faster with identical output. The Lanczos 3
  horizontal pass skips output pixels whose source taps are all transparent, and reuses a row's
  filtered values for 32-pixel groups whose source bytes match the previous row. PNG adaptive
  filtering also skips scoring over all-zero margins. The 1200 x 480 transparent logo resizes to
  800 px PNG in 37 ms instead of 65 ms, and peak RSS is 4% lower.
- Lossy WebP (VP8) decoding is faster with identical pixels. The boolean decoder refills 16 bits
  at a time and reads coefficient signs without a branch, empty and DC-only blocks skip the full
  inverse transform, loop-filter work with zero adjustment is skipped, and full-width RGBA bands go
  to the pipeline without another copy. The 1600 x 2000 benchmark photo resizes to JPEG in 239 ms
  instead of 288 ms, with 6% lower peak RSS. Partitions that start with 0xFF keep the previous
  byte-at-a-time decoder.
- Baseline JPEG decoding is faster with identical pixels. Short AC Huffman codes decode together
  with their signed value from one lookup, sparse IDCT rows accumulate in locals, 4:2:0 color
  conversion shares chroma interpolation between neighboring pixels, and the encoder quantizes
  coefficients as it writes them. EXIF auto-orient of the 2.16 MP benchmark JPEG takes 151 ms
  instead of 215 ms, JPEG to PNG 240 ms instead of 354 ms, and JPEG crop and resize is 4% faster.
  JPEG output bytes are unchanged.
- Lossless WebP decoding is faster with identical pixels. Huffman codes up to 8 bits decode from
  one lookup table, the LZ77 history is sized from the largest distance the stream's codes can
  reach instead of always 1 MiB pixels, and predictor loops are chosen once per tile. The
  400 x 301 benchmark image decodes and converts to PNG in 42 ms instead of 52 ms, and allocates
  about 0.5 MB less history.

- EXIF auto-orient of a JPEG is 48% faster: 220 ms instead of 421 ms for the 2.16 MP
  `auto-orient-6` benchmark, with 5% lower peak RSS. The orientation transform reads each
  spooled tile once, copies RGB pixels in runs instead of one small copy per pixel, and reuses
  an output band after the encoder releases it. The JPEG encoder copies RGB and grayscale rows
  in bulk and uses a factored forward DCT. Coefficients near a rounding boundary are recomputed
  in the original order, so JPEG output bytes are unchanged. Plain JPEG resize to JPEG is 3%
  faster too.
- Progressive JPEG decoding is faster: the 12 MP progressive resize benchmark takes 600 ms
  instead of 735 ms. AC scans decode runs of blocks between restart and buffer-refill points
  without returning to the async scan loop, common Huffman codes decode from one 8-bit lookup,
  all scans share one entropy buffer, and 4:2:0 color conversion shares chroma interpolation
  between neighboring pixels. Coefficients stay in compact Int16 storage and pixels are still
  rebuilt in bounded MCU rows. Output is unchanged.
- AVIF decoding is faster with identical pixels. On the 1204 x 800 benchmark photo, full decode
  to PNG takes 495 ms instead of 674 ms, resize to JPEG 322 ms instead of 515 ms, and crop and
  resize 239 ms instead of 437 ms, each measured in 21 alternating pairs. Peak RSS is up to 5%
  lower. The AV1 decoder reuses sums and scratch rows in the deblocking, Wiener and self-guided
  restoration filters, restores only the strips a crop needs, computes the radius-2 self-guided
  pass only on rows it uses, simplifies symbol renormalization and coefficient contexts, batches
  range-checked inverse transforms, shares chroma interpolation between neighboring pixels, and
  no longer allocates palette context when screen content tools are off. When the decoder reports
  that every pixel is opaque, the first resize filters RGB only and skips the alpha channel; its
  output bytes match the RGBA path.
- PNG encoding is faster with byte-identical files. Adaptive filtering keeps the Paeth residuals
  it computes while scoring a row instead of filtering the row again when Paeth wins, uses a 4 KiB
  Paeth lookup table, and writes all-zero rows without scoring. JPEG to PNG on the 2400 x 2400
  benchmark photo takes 356 ms instead of 446 ms, and AVIF to PNG is 7% faster.
- Registering the JPEG XL codec, for example through `allCodecs`, no longer loads its VarDCT,
  animation, native-sample and encoder code. That code loads on the first JPEG XL decode or encode
  that needs it. Since 0.17.0 the codec had grown to 1.7 MB of JavaScript that loaded with
  `allCodecs`, so JPEG, PNG, WebP, AVIF and TIFF workflows paid for it without reading JPEG XL. On
  eight web codec benchmark workflows, peak RSS is now 29 to 58 MiB lower, for example 170.7 MiB
  instead of 200.0 MiB on the 24-megapixel photo pipeline. Importing the library with `allCodecs`
  takes 79 ms instead of 151 ms. The first JPEG XL encode in a process takes about 50 ms longer
  because it loads the encoder then. Code that registers only the codecs it uses, such as
  `[jpegCodec, pngCodec]` or `allWebCodecs`, was not affected. The minified Core + JPEG XL bundle
  grows by 5.3 KB and the JPEG XL specialized APIs bundle by 6.8 KB, because a single-file bundle
  wraps each module that loads later.
- Registering the AVIF codec, including through `allWebCodecs`, no longer loads the AV1 encoder or
  unpacks the AV1 quantization matrices. The encoder loads on the first AVIF encode, and the
  matrices on the first decode that uses them. Importing `allWebCodecs` takes 14.2 MiB instead of
  16.8 MiB of extra RSS, and `allCodecs` 20.1 MiB instead of 23.6 MiB. Peak RSS on JPEG, PNG and
  WebP benchmark workflows is about 3 to 10 MiB lower.
- Registering codecs now loads only their format detection and header code. Pixel decoding,
  encoding and metadata parsing for JPEG, PNG, WebP, AVIF, TIFF, JPEG 2000, JPEG XL, BMP, GIF,
  HDR, ICO, Netpbm, QOI and TGA load on first use. Importing the library with `allCodecs` adds
  8.2 MiB of RSS and takes 19 ms instead of 28.2 MiB and 80 ms, and `allWebCodecs` adds 4.5 MiB in
  8 ms instead of 13.5 MiB in 43 ms. Peak RSS on the web codec benchmark workflows is 7% to 15%
  lower, for example 145 MiB instead of 169 MiB on the 24-megapixel photo pipeline and 135 MiB
  instead of 159 MiB on the 1200-pixel JPEG resize. In Node, `fs/promises` loads only when
  temporary files are turned on. Output is unchanged. The first decode or encode of a format in a
  process loads its module, which adds about 5 to 10 ms for JPEG and PNG. On its own, the split
  made small images 1 to 2.5 ms slower per warm run. The PNG and lossless WebP changes in the next
  entry more than make up for it. Large workflows are within 1%.
- PNG decoding, PNG adaptive filtering and lossless WebP decoding are faster with identical
  output. PNG decoding adds the four bytes of a Sub-filtered RGBA pixel in one 32-bit operation,
  adaptive filtering finds all-zero row margins four bytes at a time, and the lossless WebP bit
  reader reads one 32-bit word per lookup instead of refilling a byte at a time. Compared with the
  code before lazy codec loading, the 400 x 301 lossless WebP to PNG benchmark takes 38 ms instead
  of 41 ms, the transparent logo resize and PNG to JPEG benchmarks are 1% faster, and all three
  use 11% to 14% less peak RSS.
- JPEG XL lossless effort 7 is 3.4 to 8.1 times faster on the eight 1-megapixel comparison images:
  182 s instead of 819 s in total, with files 0.29% larger in total. Effort 7 now trains predictor
  trees once on four times the default samples, and also on the default samples only when that
  pass keeps no tree. It skips the 256-color palette search for opaque images, document patches
  when flat screenshot patches already shrink the image, flat patches with local color, local color
  groups, and extra hybrid integer splits on groups over 65,536 residuals. Effort 9 keeps all of
  these searches. See "Lossless effort 7 and 9" in `docs/jpeg-xl.md`.

### Fixed

- Lossy WebP output with transparency now compresses its alpha channel. The encoder wrote alpha
  as raw bytes, one byte per pixel, so the 1200 x 480 transparent benchmark logo at quality 80 was
  590,616 bytes. It now writes the alpha plane as a lossless VP8L stream, the method libwebp uses
  by default, and the same logo is 16,264 bytes. Alpha values stay exact. When compression would
  not make the alpha plane smaller, the encoder keeps raw alpha. Encoding the logo takes 87 ms
  instead of 58 ms and peak RSS is about 6 MiB higher.
- JPEG XL lossy effort 7 on screenshots and text no longer takes several minutes per megapixel.
  Its exact palette check runs the lossless effort-7 search, which took over 400 s on a
  1-megapixel RGBA text image and now takes 65 s.
- Keep a sampled GRAY ICC profile, such as Photoshop's Dot Gain profiles, on a grayscale JPEG in
  lossless `keepIcc().jpegxl()` output. The JPEG decoder emits equal RGB channels, which now fold
  back to gray samples with the exact profile. These encodes failed with `INVALID_INPUT` before.
  RGB samples with unequal channels still cannot carry a GRAY profile and fail with
  `INVALID_INPUT`.
- Check a kept ICC profile's compressed stream when the JPEG XL encoder is created. When the
  stream is over 4 MiB, a matrix and curve profile now writes its equal structured color, and other
  profiles fail with `LIMIT_EXCEEDED` before any rows. Both failed in `finish()` after every row
  was written before.

### Testing, CI and docs

- The web benchmark worker now runs one last-resort major garbage collection between the warmup
  and the measured run. It frees warmup garbage, shrinks V8's young generation and returns pooled
  heap pages. Three plain collections used to leave 15 to 30 MiB of freed warmup memory resident,
  and how much depended on how V8 had sized its heap, so peak RSS for identical runs split into two
  clusters about 14 MiB apart. On the 1200-pixel JPEG resize, 18 peak RSS samples now span 101 to
  110 MiB instead of 125 to 146 MiB, with unchanged wall time. Absolute peaks for JavaScript
  engines are about 30 MiB lower than before, so older and newer peak RSS numbers are not
  comparable. `npm run bench:hillclimb` now copies the candidate's worker into the base revision
  too, so both sides measure the same way.
- `npm run bench:hillclimb` takes `--profile` for web workloads outside the `web-codecs` profile,
  such as `transforms`, `standard` and `webp`. It still defaults to `web-codecs`.
- The PureJsImage benchmark engine now opens frame 0 on the two workflows that benchmark the first
  frame of an animated GIF, `gif-first-frame-png` and `lambda-logo-gif`. Both failed for
  PureJsImage after animated GIF decoding started to require an explicit frame. Pipeline
  workflows can set a `frame` field for this.
- The published web codec benchmark is rerun at `4e4a22e0`, after the lazy codec loading, the
  JPEG, PNG, WebP, rotation and resize speedups and the faster JPEG and PNG WASM accelerators. The
  README table, website charts and public snapshot use the new run, with the same 143 passing and
  25 unsupported cases. Compared with the previous snapshot, PureJsImage's median wall time across
  workflows fell 5.2% and the WASM configuration's fell 16.0%; the other engines moved -2.1% to
  +1.2%. The run uses the new garbage collection before each measured run, which lowered peak RSS
  for every engine (the other engines by 1.5% to 9.6%), so peak RSS is not comparable with older
  snapshots. With default settings, PureJsImage is faster than ImageScript 4.0.0 on 19 of 21 shared
  workflows and uses less peak RSS on all 21. ImageScript is still faster on the small transparent
  PNG resize (38 ms against 43 ms) and AVIF to PNG (457 ms against 472 ms).
- `AGENTS.md` now allows parallel execution only behind the explicit, default-off `threads`
  option, with capability detection in the runtime adapters, bounded memory per thread, and a
  separate benchmark engine. The single-threaded path stays the default and the main target.
- The website's X-Ray, HDR, OME-Zarr, and 4D-STEM workers now ignore messages that do not come
  from the page that created them. They share one check with the JPEG XL workbench worker.
- Local benchmark servers log request errors instead of sending error text and stack traces in
  the HTTP response.
- The JPEG XL transform-gap fixture script passes its build paths to the shell through quoted
  environment variables, so a checkout path with spaces or shell characters still works.
- The JPEG XL comparison harness adds ImageScript 4.0.0, a pure TypeScript library, as a subject.
  ImageScript decodes to RGBA8 and encodes lossless and lossy JPEG XL; 16-bit samples, extra
  channels, animation encode, ICC access, region reads and JPEG reconstruction are reported as not
  exposed. Chromium runs use the installed Chrome, each job may take 20 minutes, and reports record
  the machine load average. The published comparison results are not refreshed yet.
- The `web-codecs` and `competitors` benchmark profiles add ImageScript 4.0.0 as an engine, and
  the package size comparison adds its public import. ImageScript runs with its default options,
  except that EXIF orientation is applied only in workflows that ask for it. It passes all 21 web
  codec workflows and all competitor workflows except the HEIC one, which it cannot decode. Its
  metadata workflows decode the full image because it has no header-only reader. Its AVIF decoder
  and encoder use worker threads by default, so its AVIF CPU time is higher than its wall time.
- The published web codec benchmark is rerun with ImageScript as an eighth engine. The README
  table, website charts and public snapshot use the new run, with 143 passing and 25 unsupported
  cases. The seven other engines keep the same results, and their median wall times moved −4% to
  +3%, with load averaging 4.3. Against the TypeScript PureJsImage path, ImageScript is faster on 8
  of 21 workflows and uses less peak RSS on 4. On the 24 MP photo pipeline it takes 1346 ms and
  334.0 MiB, against 723 ms and 154.3 MiB. It is faster at EXIF auto-orient (161 ms against 410
  ms), AVIF decode and lossless WebP decode. Its JPEG to AVIF encode takes 2395 ms of wall time
  and 8.4 s of CPU, against 949 ms. On the 100 MP PNG downscale its peak RSS is 1268.4 MiB,
  against 204.2 MiB.
- The web codec and competitor charts size each workflow group and the legend from the number of
  engines, so eight engines no longer overlap the next group's title or the axis labels.
- Two tiled JPEG XL patch tests now pin streams 2 and 3 bytes larger, from the effort-7 hybrid
  split change. A new test checks that effort 7 still finds document patches on a white text
  page. Pinned libjxl 0.12.0 decodes every sample of the new streams.
- `npm run lint` reports no warnings. JPEG XL code replaces non-null assertions with `?? 0` sample
  reads and checked plane reads. JPEG XL encoder and decoder output is unchanged.
- Development dependencies are updated to clear most `npm audit` advisories: Astro 7.4.13 for the
  website, Vitest 4.1.12, and aws-cdk-lib 2.278.0 with CDK CLI 2.1149.0 for the Lambda benchmark.
  An override gives archiver readdir-glob 4.0.0. image-js 1.7.0 now resolves colord 2.14.0, so
  its recorded bundle grows by 1.5 KB minified.
- The root install no longer includes the packages used only by the viewer and scientific
  competitor benchmark lanes (Cornerstone3D, Viv, deck.gl, NiiVue, ITK-Wasm image-io,
  OpenSeadragon, cogeotiff, h5wasm, nifti-reader-js, and npyjs). `npm run typecheck:lanes` checks
  those harnesses against the pinned installs in `benchmark/viewers` and
  `benchmark/competitors-js`, and a new CI job runs it. The root `npm audit` drops from 54 to 31
  advisories. The ones left come from the pinned Jimp and sharp comparators.
- The benchmark comparators move from Jimp 1.6.0 to 1.7.0 and from sharp 0.35.3 to 0.35.5, so the
  root `npm audit` drops from 31 advisories to none. Sharp oracle output in the JPEG, WebP, AVIF,
  and JPEG XL tests is byte-identical. Jimp 1.7.0 moves to zod 4 and file-type 21. Its minified
  bundle grows from 577 KiB to 937 KiB (zod is 376 KiB of it), gzip from 175 KiB to 264 KiB, and
  its installed size from 29.3 MiB to 31.2 MiB. Sharp's wrapper grows by 446 bytes and its
  installed size by 0.5 MiB. Interleaved same-machine reruns of the Jimp smoke, transform, and
  competitor workflows show Jimp importing in 140 to 170 ms instead of about 80 ms, with 4 to 11
  MiB more peak RSS on most workflows and up to 32 MiB more on three. Wall time did not change
  beyond run-to-run noise.
- The published web codec benchmark is rerun with PureJsImage 0.18.0, Jimp 1.7.0 and sharp
  0.35.5. The README table, website charts and public snapshot use the new run. All 122
  supported cases pass with no invalid output. Against the August 24 run, median wall time moved
  -3% for PureJsImage, +17% for Jimp and +15% for single-threaded sharp. Engines whose versions
  did not change (sharp with default threads, image-js and jSquash) moved -1% to +4%. PureJsImage
  peak RSS on the 24-megapixel photo pipeline is 197.3 MiB, up from 181.8 MiB, and Jimp's is
  1198.6 MiB.
- The published web codec benchmark is rerun again after the JPEG XL and AVIF codecs started
  loading their heavy code on first use. All 122 supported cases still pass. Against the earlier
  November 24 run, PureJsImage median peak RSS is 14.1 MiB lower and median wall time 2.9% lower.
  Peak RSS on the photo pipeline is 180.1 MiB, 85.0% below Jimp's 1197.3 MiB, and benchmark
  startup import is 110.9 MiB in 83 ms instead of 130.2 MiB in 146 ms. `auto-orient-6` and
  `jpeg-to-png` read 18 to 30 MiB higher than before, because of the benchmark harness swing
  described in the next entry. The run's speed check flagged nine rows, all for sharp, image-js
  and jSquash, whose versions did not change.
- The benchmark worker decodes the measured output for validation after peak-RSS sampling stops,
  as wall timing already did, and no longer decodes the warmup output. Both decodes counted toward
  peak RSS before. They added up to 70 MiB to PNG output rows and left allocator pages resident
  in a timing-dependent way, which made some rows swing by about 30 MiB between runs. With the
  same build, PureJsImage `auto-orient-6` now measures 147 to 153 MiB in six runs instead of 188
  to 220 MiB, `jpeg-to-png` 147 to 152 MiB instead of 202 to 238 MiB, and the photo pipeline 154
  to 160 MiB. Every engine's peak RSS drops by the cost of decoding its output. The published web
  codec snapshot is rerun with this measurement. PureJsImage peak RSS on the photo pipeline is
  153.6 MiB, 87.2% below Jimp's 1197.1 MiB, and `auto-orient-6` and `jpeg-to-png` read 150.4
  and 150.1 MiB. Against the previous snapshot, median wall time per engine moved -8.9% to +4.8%
  at a load average of 4.3, and the speed check flagged 11 rows across all engines.
- The benchmark result index marks a competitors run as a headline source only when it covers
  every workflow in the profile, as it already did for web codec runs. The public snapshot
  writer publishes the newest headline run. Since August 29, the one-workflow native-precision
  baseline runs counted as the newest competitors run, so `benchmark:public:write` failed.
- The TIFF competitor conformance run is redone with Jimp 1.7.0 and the sharp 0.35.5 oracle.
  Every result matches the August run except one: Jimp 1.7.0's file-type 21 reads
  `valid/pc260001.tif` as a Sony ARW raw file and refuses to decode it, so Jimp now decodes 73 of
  the 106 comparable files instead of 74. The website TIFF comparison shows the new run.
- The sharp benchmark engine now decodes the iPhone HEIC fixture to decide whether it can run the
  HEIC workflow. libheif 1.23.5 reads the file's metadata without an HEVC decoder, so the old
  metadata check reported a failed run instead of an unsupported one.
- The `transform-quarter-turn-jpeg` benchmark passes again for PureJsImage. Its pixel samples were
  set from bilinear output one day before the default resize kernel moved to Lanczos 3, and one
  sample sat in fine texture where the two kernels differ. The two inner samples now sit in flat
  areas, use values from an independent sharp Lanczos 3 resize, and still reject a
  counter-clockwise turn. PureJsImage output is unchanged.

## [0.18.0] - 2026-11-22

### Upgrade notes

- JPEG XL lossy encoding at effort 7 and 9 now follows libjxl's distance scale for opaque 8-bit
  sRGB photos. The same `distance` gives files about half the size of 0.17.0 (6,873 instead of
  14,892 bytes on the test photo at distance 1). Lower `distance` to keep the earlier quality.
- JPEG XL effort 9 is new and slow. It adds complete searches on top of effort 7.
- Exact JPEG to JPEG XL transcode now rejects Exif orientation other than 1 and non-sRGB or
  malformed ICC profiles before coefficient work.
- Resize and pixel storage conversion now reject explicitly premultiplied RGBA input.
- HDR gain-map rendering now rejects base and alternate primaries that differ, and reports the
  emitted linear RGB space instead of the container YUV labels.
- New subpath entries: `purejsimage/jpegxl` (native samples, sequences, sessions and transcode),
  `purejsimage/hdr` (provisional), `purejsimage/evidence` and `purejsimage/analysis/4d-stem`.

### Added

- Add slow JPEG XL effort 9. It retains effort 7's tools and adds complete AC
  iteration, strategy, luma-context, cone-frame and advanced Modular DC searches.
  Effort 7 omits these alternatives. Effort 9 lossless encoding uses the effort-7
  search policy.
- JPEG XL ordinary VarDCT opening and planning now defer pixel decoding until
  iteration. Internal-frame indexing seeks directly to each header and applies
  the header budget to parsed headers. Final decoding retains its existing
  memory preflight and full-frame output. Explicit sessions add embedded previews,
  complete DC and pass stages, native resolution boundaries, selective groups,
  source-bound caches, cancellation and a browser Range explorer. Unsupported
  selective dependencies use declared static fallbacks or strict rejection.
- Added JPEG XL structured color, all eight orientations, independent straight and premultiplied
  alpha, compressed ICC, high-depth and float HDR output, and bounded metadata preservation.
  The lossless encoder preserves the supported color and alpha semantics, with explicit intrinsic
  size and tone-mapping options. Native and float output is checked against pinned libjxl; SDR
  tone mapping is explicit. Unsupported color conversions fail instead of relabeling pixels.
- Expanded the first-party JPEG XL codec with checked static VarDCT and progressive decode,
  JPEG-derived pixel decode, a deterministic stable lossless Modular encoder for six native pixel
  formats, and explicit coefficient-domain JPEG transcode and reconstruction APIs. The Modular
  encoder supports effort 1, 3, 5, and 7 plus explicit 8 through 16-bit color and independent
  straight-alpha precision in 16-bit storage. Eligible
  8-bit Huffman baseline and progressive JPEGs are verified by byte-exact reconstruction before
  success. Pixel-lossless fallback is explicit and never silently replaces the exact path. The new
  local `/jpeg-xl/` worker workbench, public guide, capability contract, browser tests, package
  checks, and correctness-gated benchmark keep each capability boundary visible. Both exact JPEG
  transcode and lossless Modular encoding are stable for their documented subsets. Common static
  8-bit sRGB photograph decoding now covers the checked VarDCT strategy, progressive, chroma
  resampling, alpha, patch, spline, restoration, noise, and internal-frame boundary. Its 300-file
  real-photo gate has no incorrect output, and the ordinary large-photo path uses bounded
  restoration bands instead of source-sized float color planes.
- Decode all 27 JPEG XL VarDCT transform types, including rectangular and
  256x256 transforms, with scratch sized for the transforms present. Verify
  grouped global Palette and Squeeze RGB8/RGB16 streams. Report the complete
  native-plane fallback required by spatial Modular transforms.
- Emit JPEG XL DC and progressive color stages with group-local integer alpha,
  including global Squeeze and associated 2x shifted alpha. Plans include
  required later-pass alpha sections and retained native alpha storage.
  Verify independent samples, partial groups, cache reuse, cancellation and limits.
- Extend selective JPEG XL VarDCT DC and pass sessions to supported SDR alpha,
  SDR16, linear16, and PQ16 cases, including associated shifted alpha. Add
  exact one-component 8-bit Huffman JPEG transcode and reconstruction for
  baseline and progressive scans.
- Add bounded JPEG XL Level 10 native decode and lossless writing for unsigned
  samples through 31 bits, IEEE binary16/binary32 bit patterns and CMYK black
  channels. Level 10 output uses a container with `jxll=10`.
- Add explicit binary32-to-RGBA16 and embedded-profile CMYK-to-RGBA8 conversion,
  while keeping raw channels available. All 39 pinned official valid cases pass,
  including exact CMYK and binary32 native output.
- Add JPEG XL sequence iteration, exact rational timing, explicit frame selection,
  reference composition and streamed lossless/Experimental lossy animation writing.
- Add typed native channel extraction and bounded planar encoding, including
  binary16 bit patterns, grouped shifted alpha/depth and original GRAY/RGB ICC
  preservation. Extraction and display conversion have separate boundaries.
- Expand JPEG XL reconstruction with previous-channel MA-tree properties, custom
  inverse opsin and upsampling, Gaborish/EPF settings, all eight Modular/XYB patch
  modes, YCbCr chroma, synthetic noise/splines and raw progressive dependencies.
  All 39 official conformance cases remain individually reported; native extraction
  remains distinct from display conversion.
- Extend JPEG XL ordinary Modular input to mixed floating alpha, wide integer
  samples and legal custom floating layouts. Preserve matching integer ICC
  profiles, convert RGB LUT8/LUT16 XYZ profiles and relative custom HDR color,
  accept floating CMYK black, decode VarDCT floating color and alpha, write Float32
  animations and render selected HDR VarDCT frames. Retain luminance metadata on
  Float32 re-encode. Add explicit Modular float mantissa rounding with exact alpha.
  Support HLG/custom/associated-alpha forward writing and crop independent native
  groups in bands. Verify pinned libjxl/LittleCMS output, browser behavior and
  isolated memory use. Keep unsupported profile and progressive layouts explicit.
- Complete ordinary JPEG XL float ICC/HDR conversion, float-preserving lossless
  binary32 encoding and source-domain composed float/CMYK frames. Preserve
  matching ICC, associated alpha, orientation, intrinsic size and luminance
  metadata. Require explicit animated-frame selection. Validate against libjxl,
  LittleCMS and exact-gamma FFmpeg/zimg references in Node and three browsers,
  including budget, cancellation, sink failure and isolated resource checks.
- Convert ordinary static Modular IEEE binary16/binary32 structured SDR input
  to straight sRGB16 through `colorOutput: 'srgb'`. Support gray/RGB, integer
  or IEEE alpha, linear, gamma, BT.709, sRGB, P3, Rec. 2020 and relative custom
  chromaticities. Straighten before explicit SDR clipping and evaluate floats
  without integer input rounding. Pin 17 libjxl/LittleCMS references and test
  crop, resize, PNG and JPEG XL output in Node and three browsers.
- Read static Modular JPEG XL IEEE binary16 and binary32 gray/RGB input through
  the ordinary pipeline. Preserve finite signed samples and highlights in float32
  rows, including mixed and associated alpha. Support crop, resize and explicit
  range conversion for integer output. Render supported static CMYK ICC input
  through 16 bits to straight sRGB rows, including integer or IEEE alpha.
  Reserve native planes, normalized extras, output rows and profile tables.
- Convert structured JPEG XL SDR color through 16-bit integer precision in the
  ordinary pipeline, including linear, gamma, BT.709, P3, Rec. 2020 and relative
  custom chromaticities. Support gray alpha, independent and associated alpha,
  group-boundary crops and full-depth PNG/JPEG XL output with bounded color tables.
- Render supported JPEG XL GRAY/RGB ICC integer input through 16 bits in the
  ordinary pipeline. Support gray alpha and mixed or associated integer alpha
  without an 8-bit intermediate. Preserve converted ranges through PNG output
  and JPEG XL re-encoding, reserve profile-table memory before native decode,
  and keep incompatible GRAY profile preservation an explicit error. Fix
  opaque grayscale PNG reopening with a preserved GRAY profile.
- Add explicit JPEG XL binary16/binary32 gray and RGB display conversion with
  mixed integer or IEEE alpha, straightening before range mapping. Preserve
  native samples and source color meaning. Write shifted native planes across
  multiple Modular groups, including shift-3 DC sections. Add explicit direct
  16-bit ICC conversion for supported GRAY, RGB, and CMYK native layers with
  gray-alpha expansion and straight RGBA16 output.
- Added the provisional `purejsimage/hdr` entry for Ultra HDR XMP and ISO 21496-1 gain-map JPEG and
  AVIF workflows. It provides bounded JPEG relationship inspection, exact metadata normalization,
  encoded child extraction, caller-selected linear `rgbf32` or `rgbaf32` rendering, paired crop,
  flip, orientation, quarter-turn, and resize operations, dual or single-representation compound
  JPEG output, and a constrained opaque sRGB one-channel gain-map AVIF writer. Ordinary JPEG decode
  still returns the SDR primary. The local HDR Surgery workbench runs the same code in a validated
  browser worker. The provisional extraction API now names original encoded children explicitly and
  exposes a separate transformed-component preview. Transformed rendering emits independently owned
  row blocks without a complete adapted Float32 image. Its caller limit covers the retained decoded,
  transformed, aligned-map, encoded-artifact, and output staging buffers as one aggregate budget.
  JPEG input is limited to SDR primaries, transformed JPEG primaries carry a deterministic sRGB ICC
  profile, JPEG marker ordering preserves JFIF first, rounded map geometry is accepted within one map
  pixel, and AVIF gain-map coded images signal primaries and transfer characteristics 2.
- Added the explicit `purejsimage/evidence` entry with bounded summary and trace sessions, logical
  and physical source-byte accounting, redacted source identity, managed lease accounting, analysis
  provider and tile evidence, live event subscribers, and JSON-safe version 1 reports. The ordinary
  pipeline can explain crop pushdown, scaled decode, precision conversion, remaining stages, and
  full-frame fallbacks without decoding pixels. `HttpRangeSource` also has an optional bounded
  adaptive policy; fixed blocks remain the default.
- Added the client-side Raster X-Ray page for local files and CORS-enabled HTTP Range sources, plus
  a deterministic six-workflow evidence matrix and seven-workload range-policy benchmark. Raster
  X-Ray covers ordinary PNG and JPEG, TIFF/COG, AVIF, JP2, and a bounded OME-Zarr preview tile with
  selectable block-to-range dependencies.
- The lazy core execution chunk is 65.1 KiB and the shared scientific entry is 190.1 KiB minified
  after adding opt-in pipeline, reader, dataset, plane, series, block, conversion, and dependency
  evidence. Their checked ceilings are 68 KiB and 192.4 KiB. Importing either entry still creates no
  evidence session or collector.
- Began the Phase 3 flagship at `/4d-stem/`. The client-side worker opens a deterministic processed
  Merlin MIB acquisition, links scan and diffraction views, produces virtual detector maps and
  scan-region reductions through the explicit `purejsimage/analysis/4d-stem` provider bundle, and
  reports observed source reads, tile-cache activity, cancellation, decoded blocks, and managed
  memory. The generated CC0 fixture has odd scan and detector dimensions and exact operation tests.
- Added a generated browser reader catalog for all explicit scientific reader exports. The generic
  explorer accepts a primary file and selected companions, loads likely reader chunks from safe
  hints, keeps bounded byte probing authoritative, supports explicit reader and dataset selection,
  and explains the separate directory-like OME-Zarr path. The linked 4D-STEM workspace now uses
  conservative semantic axis-role recognition, exports display PNGs and evidence JSON, exposes
  numeric annulus controls, reports unique source coverage and retained cache state, and closes its
  worker-owned resources explicitly.
- Added native-precision ordinary pipelines. Fixed-width interleaved formats now keep exact sample
  bytes through crop, flip, EXIF orientation, and quarter turns. `gray16`, `rgb16`, `rgba16`,
  `grayf32`, and `rgbf32` resize directly with nearest, bilinear, and Lanczos 3 kernels.
- Added `convertPixelFormat()` for explicit integer and float storage conversion with defined
  ranges, nearest rounding, and required alpha-add or alpha-removal policies. Added opt-in
  linear-light resize for declared sRGB or linear 8-bit and 16-bit RGB and RGBA pixels.
- PNG now emits and accepts native `gray16`, `rgb16`, and `rgba16` blocks. Legal 16-bit grayscale,
  truecolor, grayscale-alpha, RGBA, color-key transparency, and Adam7 inputs retain their low sample
  bytes through supported transforms and streaming 16-bit PNG output.
- The ordinary output path now loads its portable execution engine on first use. The measured
  initial core chunk is 24,421 minified bytes and the execution chunk is 58,715 bytes. Each has a
  separate 64 KiB ceiling, so the existing core size limit remains unchanged.
- Experimental HEIF/HEIC reconstructs auxiliary alpha for a directly coded or
  grid primary, including monochrome HEVC alpha items and alpha planes that do
  not match the primary size. Limited-range alpha luma uses the same nclx/VUI
  range rule as color. Direct primaries with a grid alpha item stay unsupported.
- Experimental HEIF/HEIC now decodes common uncompressed `unci` stills, including
  packed sub-byte RGB and zlib or deflate generic compression with tiled icef
  extents. Brotli, compressed unit type 3, and HEIF Mini stay unsupported.
- Experimental HEIF/HEIC now reconstructs 8-bit HEVC Range Extension 4:4:4 intra
  stills. 4:2:2, 10-bit Range Extension, and inter-predicted items stay unsupported.
- The Imazen codec-corpus runner now includes `heic-conformance` through the
  experimental HEIF decoder. Valid HEVC stills and common uncompressed stills can
  pass. Timed sequences, Mini, brotli, and inter-predicted items stay unsupported,
  and decoder-dependent edge cases are flexible.
- Experimental HEIF/HEIC now reconstructs independent raster-order HEVC slice
  segments in one coded picture. `transform_skip_flag` is parsed only for 4x4
  transform blocks, which was the CABAC desync behind the Nokia winter/autumn
  "slice segmentation" failures. In-picture tiles can be scanned, but tiles
  combined with WPP and dependent slices stay unsupported.
- Experimental HEIF/HEIC decode now accepts identity-derived (`iden`) primaries, parses bounded
  XMP MIME items without needing them for pixels, and prefers native `irot`/`imir` transforms over
  a conflicting EXIF orientation so auto-orient cannot rotate a photo twice. Metadata inspection
  still does not reconstruct HEVC sample state.

### Changed

- Encode opaque 8-bit sRGB photos at JPEG XL lossy effort 7 and 9 with
  transform, quantization and loop-filter decisions ported from libjxl v0.12.0
  (BSD-3-Clause, see `THIRD_PARTY_NOTICES`). On this path `distance` follows
  libjxl's scale. On 64 development photos a given distance gives a median
  SSIMULACRA2 within 0.5 of wasm-vips, with files 4% to 11% smaller. Callers
  who already use effort 7 or 9 get much smaller files at the same distance
  (6,873 instead of 14,892 bytes on the test photo at distance 1), so lower the
  distance to keep the earlier quality. Artwork with many flat blocks,
  progressive output, visible alpha, other color and bit depths, efforts 1, 3
  and 5, and encodes that exceed `maxWorkingBytes` keep the established
  encoder. Effort 9 uses the effort-7 decisions. The JPEG XL bundle ceilings
  rise to 640,000 and 713,000 minified bytes.
- Speed up the exact-palette check that JPEG XL lossy effort 7 and 9 run on
  images with at most 2,048 colors. The check now skips learned-tree searches
  whose starting stream is more than four times the size the palette must beat.
  On the development photos in that range the encoded files are unchanged and
  the slowest encode falls from 25.7 to 3.4 seconds.
- Search palette color orders for RGB8 JPEG XL lossless input at effort 7 and 9,
  as RGBA8 input already did. A 513x257 image with 246 colors shrinks from 5,504
  to 2,247 bytes, below the 2,262-byte RGBA8 file. On the 104 RGB8 images of the
  synthetic lossless corpus, 30 files are 10.6% smaller and none grows. RGB8
  palette images take a median 3.3 times as long at these efforts, and a
  1024x768 palette image takes 27 seconds instead of 15. Orders that repeat the
  first-seen order or an earlier order are skipped with no change in output, so
  2- and 3-color RGBA8 icons encode about 40% faster. When `maxWorkingBytes`
  is too small for the order search, the encoder now keeps its earlier candidate
  for RGB8 and RGBA8 input instead of failing.
  Lossy effort 7 and 9 judge exact palettes by this RGB stream, so more palette
  images keep exact colors. A 128x128 gray ramp at distance 4 now encodes
  exactly in 1,187 bytes instead of a 2,812-byte VarDCT file.
- The established JPEG XL lossy encoder still handles efforts 1, 3 and 5, progressive output,
  visible alpha, other color and bit depths, artwork with many flat blocks, and encodes that
  exceed `maxWorkingBytes`. It gains these changes:
  - Add bounded DCT32 and both 16x32/32x16 choices for regular effort-7 opaque
    sRGB RGBA8 photos with more than 2,048 visible colors, above 4,194,304 and
    through 16,777,216 pixels, at distances 2 through 4. Learn their coefficient
    orders, verify complete independent pixels
    and browser behavior, and retain the preceding path if optional storage cannot
    fit.
  - Preserve JPEG XL effort-7 opaque RGB DC precision on eligible RGBA8 photos
    up to 16 megapixels. Meet or beat both pinned WASM encoders at matched
    SSIMULACRA2 70, 80 and 90 on the original 12 MP photo. Verify complete
    independent pixels, package exports and allocation recovery, and retain
    Butteraugli tradeoffs and the broader unmeasured compression scope.
  - Reduce eligible JPEG XL effort-7 opaque RGBA8 artwork by quantizing edge
    colors while preserving every occurrence of flat-region colors and exact
    alpha. Keep the prior output when optional storage cannot fit. Verify the
    original matrix, three browser engines and measured encoding costs, while
    retaining unresolved quality comparisons.
  - Reduce JPEG XL effort-7 VarDCT strategy and quantizer metadata with optional
    left prediction and separate row models. Compare complete metadata bits,
    keep the best completed candidate when extra search exceeds storage limits,
    and preserve independently decoded pixels and exact alpha. Verify native
    depths, progressive output and Chromium behavior.
  - Improve eligible JPEG XL effort-7 VarDCT compression with separate AC models
    for DCT8 and the other supported transform families. Compare complete files
    at natural and learned coefficient orders, preserve decoded pixels and exact
    alpha, and keep the best completed stream when optional search exceeds the
    working budget. Record the extra encoding work and bounded scratch.
  - Improve eligible multi-group JPEG XL effort-7 VarDCT compression with learned
    coefficient orders. Preserve decoded pixels, choose only smaller complete
    files, and retain the prior stream when optional search exceeds working
    storage. Verify native 8/16-bit alpha, progressive output and Chromium behavior.
  - Improve JPEG XL effort-7 VarDCT alpha compression with first-party repeat
    coding, gradient or left prediction, and gradient contexts. Preserve exact
    8/16-bit alpha and decoded colors, retain smaller existing streams, and fall back when optional scratch
    exceeds the memory budget. Check regular and progressive output in Chromium
    and record the matched-quality transparency results.
  - Improve JPEG XL effort-7 lossy compression on checked opaque RGBA8 photos
    with finer color DC precision. Preserve exact alpha and existing AC/filter
    choices. Bound the extra palette check, retain the prior policy for small
    palettes and other image classes, and record matched-quality measurements.
  - Improve JPEG XL effort-7 lossy grain, text edges and PQ texture with bounded
    local quantizer refinement before transform selection. Small sRGB RGBA artwork can use a smaller Modular stream
    that preserves visible RGB and every alpha sample. Lossy mode may normalize
    RGB under zero alpha. Native HDR precision is preserved. Lossy encoding
    is Stable for the documented static integer subset. Lossy animation remains
    Experimental. Missing quality comparisons stay unscored.
  - Reduce JPEG XL effort-1 RGB8 encoding work with fixed AC quantization scales
    and an aligned-block color path. Independently decoded output stays unchanged
    on the 12 MP runtime case and the approved 2 MP quality matrix.
- Close the remaining measured JPEG XL integer-lossless size gaps with optional
  group layouts and bounded local color prediction. Meet or beat the pinned peers
  in all 45 comparable corpus cells and four original-size controls. Preserve
  exact samples, existing working limits and smaller complete files. Update the
  comparison website and retain the open lossy, float, CMYK and animation scope.
- Improve JPEG XL effort-7 lossless compression with optional denser prediction
  training. Keep the previous complete group on ties or allocation-limit
  failure, preserve exact samples and original working budgets, and record
  remaining compression gaps and added search work.
- Improve selected JPEG XL lossless screenshot training with exact per-channel
  predictor and zero-sample shortcuts. Preserve unsampled residuals, original
  memory limits and independently decoded samples, and record protected costs.
- Reduce selected JPEG XL effort-7 screenshot files with smaller display groups
  and bounded training and match caches. Keep cheap frames on their prior groups,
  preserve exact RGB/RGBA samples and verify partial groups and DC boundaries.
- Try bounded learned prediction for each existing JPEG XL effort-7 RGBA8
  palette order. Choose only smaller complete files, preserve exact samples,
  and keep the previous stream when optional scratch exceeds working storage.
  Record the added encoding work and independent/browser checks.
- Improve JPEG XL effort-7 palette prediction with bounded learned trees. Keep
  the complete previous group search as a size floor, release losing candidates,
  and preserve exact samples when optional training exceeds working storage.
- Reduce JPEG XL reference-patch metadata with a bounded choice of three or four
  prefix models. Include every model header in the size comparison, preserve
  exact patch fields and pixel sections, and keep the prior stream when optional
  scratch exceeds the working limit.
- Extend the exact JPEG XL effort-7 artwork candidate to one megapixel. Keep
  complete files only when they save at least five percent, preserve visible
  colors and exact alpha, and release optional storage on loss, budget failure
  or cancellation. Record the extra encoding cost and independent/browser
  checks. Correct the stale forward-color support note.
- Improve JPEG XL effort-7 lossless compression by choosing residual bit layouts
  independently for each learned ANS histogram. Preserve exact samples, keep
  smaller existing sections, and retain the prior stream when optional search
  exceeds allocation limits. Record the measured graphics and screenshot gains.
- Correct JPEG XL sampled lossless tree-cost estimates for large groups. Scale
  branch and histogram costs consistently to improve compression within the
  existing tree, histogram and storage bounds.
- Improve single-group JPEG XL effort-7 lossless color compression with bounded
  reversible-transform sampling and one additional encoded candidate. Preserve
  exact 8/16-bit samples and alpha. Retain the previous stream when it is smaller
  or the optional search exceeds the working-memory limit.
- Reduce JPEG XL effort-7 lossless page sizes with exact RGB8/RGBA8 reference
  patches on pale pages and colored flat backgrounds, and a larger bounded
  palette-order search. Preserve alpha, invisible RGB and untouched samples.
  Keep smaller complete files and account for the
  extra display copy and reference atlas within the working-memory limit.
- Improve JPEG XL effort-7 lossless compression with bounded learned prediction
  trees and shared ANS histograms. Preserve exact 8/16-bit samples and hidden RGB,
  keep smaller existing candidates, and verify Node/browser output and independent
  libjxl/Rust decoding. Record remaining screenshot, graphics and lossy size gaps.
- Improve multi-group JPEG XL effort-1 lossless compression with separate channel
  models, constant-channel offsets, local color transforms and bounded repeat
  coding. Preserve exact 8/16-bit samples and the smaller existing representation.
  Record the added encoding cost and remaining higher-effort and lossy gaps.
- JPEG XL exact JPEG transcode now uses deterministic clustered ANS contexts, spatial DC
  prediction, observed coefficient orders, move-to-front context maps, and bounded Brotli
  reconstruction payloads. All 250 files in the pinned real JPEG cohort reconstruct byte-for-byte
  through `djxl`. The size percentiles and 12 MP performance gates pass, so exact transcode is
  stable for its documented three-component 8-bit Huffman subset.
- JPEG XL exact transcode now rejects Exif orientation other than 1 and non-sRGB or malformed ICC
  before coefficient work, so byte-exact reconstruction cannot hide incorrect display semantics.
  Modular decode reports checked sRGB or linear-sRGB semantics consistently on metadata and decoder
  output. Selected XYB and JPEG-derived output report decoder-converted sRGB. The
  encoder requires explicit supported sRGB semantics, and unmeasured encoder managed memory is
  reported as unavailable instead of zero. Raw VarDCT strategy 1 Hornuss is no longer claimed. The
  local workbench preflights native browser memory and reports signed size changes, exact
  verification, and the optional smaller-output policy.
- HDR gain-map rendering now reports the emitted linear RGB space instead of retaining container
  YUV matrix and range labels. It rejects base and alternate primary mismatches until a float gamut
  conversion is available, validates exact ISO rationals against normalized values, keeps pending
  EXIF orientation composable through paired transforms, rejects transformed output until pending
  orientation is applied, propagates AVIF open cancellation, and closes or aborts AVIF output sinks.
- The PR #32 hardening pass now rejects explicitly premultiplied RGBA input before resize or pixel
  storage conversion, counts aborted shared-range consumers without mislabeling the surviving
  physical transfer, keeps managed-allocation overflow categories separate from caller labels,
  preserves safe 4D-STEM navigation indices above the uint32 range, and validates complete worker
  messages before updating the linked explorer.
- Experimental HEIF/HEIC displayed 8-bit 4:2:0 conversion now uses nearest
  chroma samples, matching the Main 10/PQ path. Against ImageMagick/libheif, the
  libheif example still is 0.034652 normalized sRGB RMSE after the existing
  1024px comparison resize.
- Streaming resize now skips the Lanczos resample stage when the exact-integer box shrink already
  lands on the requested geometry, uses a specialized unrolled integer kernel for the common rgb8
  factor-4 shrink, and consumes decoder blocks directly instead of an async per-row iterator.
  Output bytes are unchanged. Seven paired isolated-process trials of the 4000x3000 TIFF to 1000px
  JPEG benchmark improved the wall median from 68.29 ms to 37.51 ms (-45.1%) and peak RSS from
  280 MiB to 214 MiB (-23.7%); the 4000x3000 PNG resize improved by 8.8% and the 1600x2000 WebP to
  JPEG conversion by 7.7% with identical outputs.
- The TIFF decoder no longer makes an intermediate whole-span copy when prefetching encoded
  segments, and uncompressed segments reuse the cache-owned buffer directly unless fill-order
  reversal or a predictor mutates rows in place. Imazen TIFF corpus outcomes are unchanged
  (148 pass / 2 unsupported / 4 rejected-safely, zero failures).

### Fixed

- Encode input without a color tag to JPEG XL as sRGB, as browsers and cjxl do. JPEG, WebP,
  BMP, TIFF, QOI and untagged PNG input to `.jpegxl()` failed with `UNSUPPORTED_OPERATION`
  before. A 16-bit PNG with only a gAMA value keeps that gamma with sRGB primaries. Untagged
  float32 input, such as Radiance HDR and PFM, is written as linear sRGB, as cjxl reads PFM.
- Keep a JPEG, PNG or other source ICC profile in JPEG XL with `keepIcc()`. Lossless output keeps
  the unconverted samples and copies the profile exactly. For 8- and 16-bit RGB, RGBA and gray
  samples, the Modular encoder writes the profile in the image header and compresses the samples
  as it does untagged ones, at any frame size: a 320x240 photo is 69.7 KB at effort 3 instead of
  the 246.5 KB the native writer produced. Lossy output cannot embed a profile, so it writes the
  equal JPEG XL color description for matrix and curve profiles: sRGB, Display P3, Rec. 2020 or
  custom primaries such as Adobe RGB, with an sRGB, BT.709, linear or gamma curve. Lossless output
  also writes that description when a gray profile sits on gray samples decoded as RGB, or when
  float or gray-with-alpha samples exceed the native writer's working budget. Other profiles,
  such as LUT profiles and ProPhoto RGB, whose green primary lies outside the spectral locus,
  still need lossless output. The PNG decoder now reports
  `icc.relevance: 'emitted-pixels'` for samples it leaves in the embedded profile.
- Decode grayscale JPEGs and gray-with-alpha PNGs that carry a GRAY ICC profile. They failed to
  open before unless `keepIcc()` kept the profile.
- Read the curve of a GRAY ICC profile with a Lab connection space as L*, as the ICC
  specification defines. Gray PNG and JPEG XL decoding treated it as linear Y, so such images
  came out too light: sample 128 under a gamma 1.0 curve became 188 instead of the 119
  that LittleCMS gives.
- Move a kept Exif orientation into the JPEG XL header and record 1 in the Exif box, as libjxl
  does. `keepExif().jpegxl()` on a photo with an Exif orientation failed before.
- Convert 16-bit PNGs with an iCCP profile, or with cHRM and gAMA, to 16-bit sRGB like 8-bit
  PNGs. They failed for PNG and JPEG XL output before unless `keepIcc()` was used, and cHRM files
  failed either way. `keepIcc()` still keeps the unconverted samples and the profile. 16-bit PNGs
  with only gAMA, sRGB or cICP keep their native samples and signal, as before.
- Treat a full-range PNG cICP chunk with unspecified (2) primaries and transfer as absent, so the
  other color chunks apply. Such files failed to open before. Partly unspecified or narrow-range
  cICP values still fail with `UNSUPPORTED_OPERATION`.
- Fix JPEG XL decoding of multi-group Modular files and of Exif, XMP and JUMBF boxes from an
  `ImageSource` that reuses its read buffers. The decoder kept group sections and metadata
  payloads after later reads, so large lossless files could fail as truncated.
- Fix learned JPEG XL coefficient-order signaling when a single group uses
  prefix entropy. Preserve complete pixels for square and rectangular transforms.
- Fix JPEG XL opaque RGBA8 files with internal Modular DC frames. Decode their
  declared alpha dependency in single and grouped sections, and retain final
  pixels through ordinary, session, sequence and native-layer APIs.
- Correct the browser encoder-budget regression to distinguish optional search
  fallback from required allocation limits. Verify exact fallback pixels and
  give the expanded compression searches bounded additional CI execution time.
- Preserve the existing smaller JPEG XL Modular result when comparing lossy
  palette candidates. Keep the original exact pixels on the family-context
  regression graphic and verify its complete file fingerprint.
- Decode grouped lossless JPEG XL streams with scalar palettes before reversible
  color transforms. All 16 pinned comparison inputs now decode exactly, including
  seven previously rejected files. Bound inverse-transform allocations before
  decoding each group band.
- Count retained alpha planes when enforcing JPEG XL session cache limits. Evicted
  previews can be decoded again with the same pixels. Report full working planes
  for selective SDR alpha passes across color groups.
- Reset native sample controls when opening a new JPEG XL input, ignore errors
  from replaced browser workers, and reject malformed preview messages.
- Accept known structured color produced by decoder conversion when a source-only
  ICC descriptor remains attached or the optional rendering intent is absent.
  Emitted-pixel ICC profiles still require their existing preservation path.
- Decode RGB8 JPEG XL global implicit delta palettes across groups with bounded
  index bands and prediction rows. The official `delta_palette` fixture now
  matches the independent reference exactly.

### Testing, CI and docs

- Split the tests into a fast tier for `npm run check` and a slow tier of exhaustive JPEG XL
  encoder searches for `npm run test:slow` and `npm run check:full`. The fast tier ran in 98
  seconds instead of about 12 minutes. CI runs the slow tier in its own job. Local
  `npm run browser:test` runs the heavy JPEG XL parity files in Chromium only;
  `npm run browser:test:full` and CI run them in every browser.
- Hold the whole-slide viewer browser test's range reads until it has checked the opening state,
  so the check no longer races the network in WebKit. The geo COG cancellation test holds its
  range reads the same way until it clicks Cancel, instead of relying on a 400 ms delay.
- Keep the OME-Zarr page within a 390 px phone screen when the browser falls back to a wider font,
  as the CI runners do. Firefox and WebKit CI failed on this page since 3 November.
- Give every docs site page Open Graph and Twitter share tags. Pages without
  their own image use a new 1200 x 630 site card. Publish the JPEG XL
  flat-palette evidence file that the comparison page links to, point the TIFF
  corpus source link at `imazen/codec-corpus`, give the JPEG XL converter its
  own title, and shorten seven page descriptions to 160 characters or less.
  The docs build now fails when a page omits share tags, repeats a title, has a
  description over 160 characters, or links to unpublished JPEG XL evidence.
- Verify all six selected JPEG XL transparency comparisons against current
  public output, with exact alpha, complete independent pixels and both
  black/white quality metrics. Record the smaller files and preserve missing
  interpolation brackets and broader compression limits.
- Add a pinned JPEG XL compression investigation with exact lossless effort
  controls, opaque-alpha and native prediction-model checks, and matched-quality
  lossy filter measurements. Explain remaining encoder compression gaps.
- Fetch the pinned tundra JPEG from its byte-identical Wikimedia copy after Flickr
  began returning HTTP 403 to the browser CI jobs. Keep the existing checksum.
- Update JPEG XL browser checks for the separate tool pages and committed fixtures.
  Allow the existing two-encode quality regression test enough time on shared CI runners.
- Clarify README API choices, browser examples and JPEG XL tool links. Keep the
  whole-slide showcase near the opening and retain the benchmark results. Move format support near the top, with
  concise format notes, optional WASM coverage and dated speed examples.
- Record completed lossless compression qualification and preserve missing
  lossy quality brackets as unresolved comparisons.
- Pin libjxl float-plane and RGBA16 references for 17 mixed gray/RGB
  color and alpha cases, including integer, IEEE, associated and shifted alpha.
- Pin independently decoded native alpha, black, and binary16 depth grids for
  odd JPEG XL multi-group shifted output.
- Verify early linear 16-bit JPEG XL RGBA stages against a pinned partial
  jxl-oxide pass image and final pixels against pinned libjxl color and alpha.
- Pin partial jxl-oxide first-pass alpha references for SDR8 and PQ16 JPEG XL,
  before the complete encoded payload is available.
- Add JPEG XL M9 production-hardening gates for twelve cross-feature workflows,
  twelve mutation families, twelve resource and cancellation cases, packed Node
  22/24 imports, three browsers and strict evidence admission.
- Split M9 CI into integration/security, Node package, browser and scheduled fuzz
  jobs, with failure artifacts and checksum-keyed caches for pinned oracle builds.
- Cache the pinned tundra photo in the browser CI jobs and retry pinned downloads that answer
  HTTP 429 or 503, after Wikimedia began rate limiting the shared runners. Pinned downloads send a
  User-Agent that names the project and its repository, as Wikimedia's policy asks.
- Describe the shipped JPEG XL encoder in the README and list every implemented codec in
  `ROADMAP.md`.

## [0.17.0] - 2026-08-24

### Added

- Added an explicit optional Rust/WASM WebP accelerator with scalar and SIMD modules for VP8 row
  color conversion, VP8L predictor and color transforms, lossless encode transforms, and lossy
  RGBA or gray to YUV420 conversion. Measured RGB input keeps the existing paired-row TypeScript
  conversion because it is faster end to end. The TypeScript codec still owns RIFF parsing, entropy
  coding, limits, metadata, and bounded row orchestration. Module or kernel failures fall back to
  the TypeScript path. The pull-request corpus workflow now forces scalar and SIMD WebP runs and
  checks exact decode pixels, deterministic encode bytes, and actual kernel use.
- Added a pull-request-only Imazen corpus workflow for JPEG, PNG, WebP, TIFF, GIF, and BMP. The
  workflow checks out the corpus at a pinned commit, runs every file in an isolated process, fails
  on per-file behavior changes, and uploads the generated reports for review.
- Added forced scalar and SIMD Imazen lanes for JPEG, PNG, and WebP. Eligible inputs must execute
  the selected WASM kernels. JPEG and PNG decode pixels remain exact, deterministic scalar and PNG
  encoders require byte parity, and the SIMD JPEG AAN encoder keeps its existing PSNR and size gate.

### Changed

- Refreshed the stable-codec, cross-library web-codec, JPEG, PNG, and WebP WASM benchmarks, package
  metrics, result index, README charts, website charts, and accelerator benchmark pages after the
  current codec and runtime work.
- Node orientation and rotation now use lazy chunked memory by default. Pass
  `{ temporaryFiles: true }` as the second argument to `createImageLibrary()` to opt into a lower
  process-RSS file spool. The opt-in path probes file creation, writing, reading, and truncation
  before consuming image rows. Failed setup or later file writes fall back to memory. The previous
  64 MiB Node memory fallback ceiling has been removed; normal image limits still apply.
- The optional WebP WASM accelerator now uses four-pixel SIMD for VP8L color transforms, fuses the
  common inverse color, predictor, and subtract-green row sequence into one call, and specializes
  uniform mode-11 prediction. Seven paired 4000x3000 lossless WebP trials reduced the median from
  617.90 ms to 518.50 ms, with exact output and a 2.00% peak RSS reduction.
- The optional Rust/WASM JPEG encoder now uses a separable f32 AAN transform, precomputed
  reciprocal quantization factors, and four-pixel SIMD RGB and RGBA compositing and color
  conversion. Unused SIMD scratch arrays were removed. Seven paired end-to-end trials reduced the
  `png-to-jpeg` workflow median by 24.58% with the output quality, size, and correctness gates
  unchanged.
- The optional Rust/WASM JPEG decoder now skips the full IDCT for DC-only blocks. Seven paired
  end-to-end trials reduced the `jpeg-to-png` workflow median by 5.64% with exact output
  correctness and a 0.46% peak RSS reduction.
- JPEG WASM exactness now covers DC-only inverse-transform half-integer boundaries and scalar
  encoder values immediately below a positive half-integer. The Rust decoder now validates the
  end-of-scan marker after its final MCU while still allowing legal bytes after EOI.
- Rust/WASM JPEG and PNG builds now reserve a bounded 128 KiB stack, trap on unexpected panics,
  and reject out-of-bounds or overlapping JPEG buffers before reading or writing memory. Initial
  accelerator memory remains within four WebAssembly pages.
- The Imazen corpus command now accepts `--baseline <directory>` and exits with an error when a
  file changes outcome, completed stage, structured error, diagnostic, child exit code, or signal.
  Timing and machine metadata remain outside the comparison.

## [0.16.0] - 2026-08-21

### Added

- Added the `purejsimage/geo` raster API with CRS and affine grid metadata, resolution levels,
  bands and non-spatial axes, bounded pixel and world views, target-grid comparison, caller-supplied
  coordinate transforms, inverse-mapped reprojection, and the existing band math, terrain,
  statistics, histogram, and line-profile operations.
- Added lazy geo readers for GeoTIFF and COG, GeoZarr v2 and v3, world-file TIFF, JPEG, and PNG,
  georeferenced ENVI, Esri ASCII Grid, SRTM HGT, and classic NetCDF CDF-1 and CDF-2 files with
  regular rectilinear CF coordinates. The readers preserve native sample values, selected
  multidimensional axes, cancellation, source ownership, and bounded region access where the
  source format permits it.
- Added a generated geo compatibility manifest and deterministic CI benchmarks for remote COG,
  sharded and multidimensional GeoZarr, ENVI, classic NetCDF, and identity reprojection. The
  benchmark records request, byte, cache, chunk, shard, pixel, timing, and memory evidence while
  enforcing selective reads and output correctness.
- Added the `/geo/` browser demo with deterministic local fixtures, public Kentucky aerial imagery,
  a USGS Grand Canyon elevation COG, pan and zoom controls, hillshade, live range telemetry, clear
  loading and error states, and copyable examples for the active GeoTIFF or GeoZarr view.

### Changed

- The installed-package Geo consumer now runs deterministic range-backed GeoTIFF and
  multidimensional GeoZarr workflows through the public Geo, scientific, and tile-runtime entries.
  It also checks stable resource identity, cancellation ownership, exact cleanup, reprojection, and
  a browser Worker bundle. The Geo architecture guide now documents this application pattern.
- GeoTIFF overview levels now derive their affine transform when an overview repeats CRS metadata
  without its own model transform. Hillshade reads its required one-pixel source border without
  weakening the 196,608-pixel output limit, and geo views preserve exact nodata values and source
  level identity. Geo reprojection policies, serialized plans, and result provenance now preserve
  caller-supplied full-range int64 and uint64 nodata as canonical decimal strings.

## [0.15.0] - 2026-08-20

### Added

- Added the measured `/ome-zarr/` browser demo for viewport-bounded pan and zoom of public
  OME-NGFF whole-slide stores. It reuses the first-party scientific reader in a worker, reports
  object, Range, byte, source-cache, bitmap-cache, decode, and cancellation activity, and includes
  a deterministic sharded three-level browser fixture plus an opt-in Jackson Laboratory live smoke
  test.
- Added a dingus-compatible OME-Zarr conformance command pinned to the finalized OME-NGFF 0.5
  revision. Its report separates normative and optional strict cases, keeps contradictory upstream
  plate cases as explicit exclusions instead of passes, and complements the expanded bounded-read
  public corpus across IDR, BIA, Sanger, SSBD, and OME 2024 stores.
- Added checked OME-Zarr attribute-conformance and public-compatibility JSON evidence, a generated
  Markdown compatibility report, and a weekly/manual Node 22 workflow that uploads temporary
  reports without committing changing network results. The public corpus now explicitly exercises
  multidimensional time, HCS well/field, and bioformats2raw series layouts.

### Changed

- HTTP range responses now stream into the exact requested buffer, validate visible
  `Content-Length` before reading, cancel immediately on excess bytes, and reject oversized,
  infinite, or truncated bodies without first materializing the complete response. The public
  OME-Zarr HTTP store now documents ownership, close/LRU/statistics behavior and exposes a
  JSON-safe root-object identity summary; dated compatibility evidence records those root
  validators without claiming a version for the complete store.
- OME-Zarr descriptors now expose immutable normalized `omeZarrLevels` storage metadata, including
  logical chunk and outer shard shapes, codec names, and shard-index location. Blosc 1 decoding now
  supports 8-element-aligned bitshuffle blocks, including the zstd payloads used by the verified
  Jackson OME-NGFF 0.5 stores.
- OME-Zarr 0.5 now enforces required OMERO channel colors/windows and plate version/layout rules,
  reads path-backed scale and translation vectors, preserves multiscale generation metadata, and
  honors explicit `OME.series` lists. Remote naked roots discover both Zarr v3 and v2 metadata;
  object opening uses Range GET first and falls back to HEAD only when browser-visible
  `Content-Range` is unavailable. Compatibility reads now cover corners, nonzero auxiliary axes,
  inner-chunk boundaries, and outer-shard boundaries while recording codec, chunk, shard, request,
  and fetched-byte evidence per dataset.
- OME-Zarr readers now expose an explicit strict-by-default metadata validation policy. The narrow
  compatible mode accepts only reviewed versionless 0.5 plates, does not synthesize a version, and
  exposes an immutable `OME_ZARR_PLATE_VERSION_MISSING` warning. The web demo opts into this
  consumer-oriented mode, while conformance and public compatibility evidence remain strict.
  Conformance reporting is labeled as the official 0.5 attribute case corpus rather than total
  hierarchy or pixel-data conformance, and exclusions now carry pinned expected/actual results,
  final-spec sections, and review dates.

## [0.14.0] - 2026-08-20

### Added

- Added deterministic bounded numeric-raster plans and tile executors for parsed band math,
  normalized difference, linear combinations, subtraction, terrain slope/aspect/hillshade,
  regional statistics and histograms, line profiles, explicit target-grid resampling, and
  caller-supplied inverse reprojection. Plans record raw/scaled value handling, units, nodata,
  algorithm versions, and coordinate-transform identity and accuracy; the executors expose explicit
  tile and memory limits without introducing runtime dependencies or full-raster materialization.

### Changed

- Browser convert demo now keeps the original and converted images side by side on
  large screens, and the output list includes constrained AVIF encode.


## [0.13.0] - 2026-08-19

### Added

- Added tile-bounded scientific-raster decoding for TIFF JPEG compression 7. Three-component RGB
  and YCbCr tiles decode to RGB, while four-component photometric-RGB files with ExtraSamples=0
  preserve all four components for CIR and band math instead of passing through the RGB-only
  display path. Complete and JPEGTables-composed streams are supported. Public KyFromAbove Phase
  1–3 four-band orthophoto layouts were inspected and recorded in
  `tests/fixtures/kyfromabove/manifest.json`. Old-style JPEG compression 6 remains display-only.

### Changed

- Split `HttpRangeSource` cancellation into `openSignal`, `lifetimeSignal`, and per-read
  `read()` signals. Deprecated `open({ signal })` now cancels only the probe and is not
  retained as the source lifetime. Concurrent signaled reads of one block share one fetch;
  the network request aborts only when the source lifetime ends or no consumer still needs
  it. Stats now report transfer bytes, unique source-byte coverage, coalesced consumers,
  and aborted consumers. Migration: callers that previously used `signal` to dispose the
  returned source must use `lifetimeSignal`; use `openSignal` when cancellation should apply
  only while opening the source.

- Speed up 8-bit RGBA PNG decode by copying unfiltered scanline bytes instead of
  sampling each channel, and by walking CRC-32 with an indexed loop instead of
  `for-of`. Local `png-resize-1000` fell from 537 ms to 416 ms (−23%) with an
  exact output hash; neighbor `stress-100mp-downscale` improved 48% and
  `png-alpha-resize` improved 9%. Imazen PNG stayed 162 pass / 14 rejected-safely.
  CRC-32 now has ISO-HDLC and Node zlib oracles; decode tests cover 32-row
  blocks, last-column and cross-block crops, and 16-bit RGBA high-byte output.

## [0.12.0] - 2026-08-18

### Added

- Added a deterministic Cloud Optimized GeoTIFF compatibility corpus, checked compression matrix,
  public bounded `inspectCog()` structural report, explicit compression ID/name errors, and a
  simulated-HTTP-range viewport benchmark that asserts overview selection and reports requests,
  bytes fetched, cache hits, first decoded tile-block latency, and decoded pixels.

- Added typed GeoTIFF spatial references to ordinary TIFF scientific dataset descriptors and
  SubIFD levels, including CRS authority/code and citation, six-parameter pixel-to-model affine,
  invertible inverse, model bounds, pixel-is-area/point semantics, scalar or component GDAL nodata,
  and JSON-safe source metadata. Region reads remain in raster pixel coordinates, and malformed
  optional georeferencing does not block native TIFF pixels.

- Expanded the official common-web (`web-codecs`) suite with JPEG→AVIF, JPEG→lossy WebP, AVIF
  crop+resize, the Lambda JPEG thumbnail, progressive JPEG resize, and lossless WebP alpha decode.
  The published speed and memory SVG charts include those jobs, and the README now shows both
  charts.
- Added the explicit `purejsimage/scientific/readers/ome-zarr` reader for OME-NGFF 0.4 and 0.5
  image multiscales on first-party Zarr v2 and v3 directory stores. Selected planes fetch only
  intersecting regular or `sharding_indexed` chunks through the existing companion resolver; bytes,
  gzip, zlib, zstd, crc32c, transpose, shuffle, and Blosc 1 (LZ4/zlib/zstd/memcpy) are implemented;
  missing chunks become fill values. Sibling and root NGFF labels become separate datasets with
  `image-label` colors; plate wells become one dataset per field. A ZIP archive with root-level
  `zarr.json` or `.zgroup` opens as a single-file store without companions. Partial last chunks,
  sharded inner endian, Blosc split streams, and the C-Blosc compressor enumeration are handled.
  A pinned IDR 6001240 coarsest-plane slice cross-checks NGFF 0.4 Blosc/LZ4 against 0.5 sharded
  Blosc/zstd. The reader also accepts omitted v3 `chunk_key_encoding`, exact integer and hex
  `fill_value`s, F-order padded last chunks, numeric OMERO colors, UTF-8 BOM metadata, and
  big-endian shard indexes, and rejects overlapping shard payloads. `any-axis-pair` planes are
  packed into destination row order. Zarr v2 `fill_value: null` decodes present chunks and fails
  on absent ones instead of inventing zeros; a present zero-byte chunk is malformed; missing
  shard inners use only the uint64 all-ones sentinel pair. Directory dataset identity includes
  defining metadata plus a session store id; ZIP identity stays the archive source. Chunk lookup
  uses a bounded LRU so `maxOpenSources` is not a lifetime visit limit. Clipped last chunks no
  longer fail when the nominal chunk exceeds the decode budget; empty optional `.zattrs`, trailing
  dataset slashes, bare one-byte NumPy dtypes, `numcodecs.*` codec ids, and case-insensitive
  NaN/Infinity fills are accepted. bioformats2raw `0/`, `1/`, … series roots and a single nested
  ZIP store prefix are supported; ambiguous multi-root ZIPs stay rejected. Series discovery also
  works without a root `.zattrs` file, `bioformats2raw.layout` may be a numeric string, and
  `seriesCount` counts series groups rather than every collected dataset. ZIP stores named
  `*.zarr` / `*.ome.zarr` probe as OME-Zarr, macOS `__MACOSX/` sidecars no longer make a unique
  nested root look ambiguous, a root `labels` list does not hide bioformats2raw series, and extra
  integer series beyond `maxDatasets` raise `LIMIT_EXCEEDED`. ZIP probes use name-plus-magic
  evidence and do not open the archive. Generic Zarr v2 groups are not detected without NGFF
  attributes. Zarr storage fill is recorded as `zarrFill` rather than `noDataValue`; v3 rejects
  null and non-numeric integer fills; shard-index codecs must declare endian; nonempty
  `storage_transformers` are unsupported; NGFF axes must be time, then channel or custom, then
  2–3 spatial axes; OMERO colors must be six hex digits or 0–0xffffff; and the chunk cache is
  bounded by `maxCachedChunkBytes`. Pinned IDR slices now include 6001240 sibling labels, an
  IDR0010 0.5 plate well, an IDR0001 0.4 plate field, and an IDR0101 translation image. BloscLZ,
  Snappy, bitshuffle, tables, RFC-9 zip-comment/`jsonFirst` requirements, nonempty storage
  transformers, repeated transpose codecs, and writers remain explicit unsupported operations.
  ZIP members are limited before decompression; sharded plane reads resolve each shard once;
  `bioformats2raw.layout` must be `3`; and directory calibration cites the resolved metadata
  resource id. Plane-session caches stay bounded and layer over the persistent chunk LRU;
  a source larger than `maxCachedChunkBytes` is held at most as one transient shard.

### Changed

- Speed up first-party AVIF decode after the retained inverse-transform skip: decode equiprobable
  bits without a throwaway CDF, skip zero-coefficient dequant, upsample interior 4:2:0 chroma
  without edge clips, renormalize the arithmetic coder with integer shifts, clamp YUV bytes with
  integer rounding, hoist SGR prefix-row bases, and inline the common 8-bit 4:2:0 convert. Local
  `avif-fox-resize-jpeg` fell from 589 ms to 500 ms (−15%) with an exact output hash; neighbor
  `avif-fox-full-png` improved 11%. The Imazen AVIF survey stayed 36/36 decoded with maximum RGB
  error 2; post-filter, color, high-bit, tile, q-matrix, and common-photo oracles were unchanged.
- Speed up first-party AVIF inverse transforms by reusing residual scratch and skipping 1D
  transforms on all-zero rows and columns. Local `avif-fox-resize-jpeg` fell from 621 ms to 589 ms
  (−5%) with an exact output hash. The Imazen AVIF survey stayed 36/36 decoded with maximum RGB
  error 2; post-filter, high-bit, tile, q-matrix, and common-photo oracles were unchanged.
- Speed up first-party AVIF loop restoration by specializing the 8-bit SGR box filter, restoring
  8-bit SGR/Wiener as unit-width tiles in 8-row bands, and applying interior Wiener 7-tap filters
  directly from the CDEF plane. Local `avif-fox-resize-jpeg` fell from 838 ms to 623 ms (−25%) with
  an exact output hash; neighbor `avif-fox-full-png` improved 18%. High-bit restoration stays on
  4-wide 4-row tiles so Int32 prefix squares do not overflow. The Imazen AVIF survey stayed 36/36
  decoded with maximum RGB error 2.
- Fuse 8-bit AC Huffman prefix decoding into scaled JPEG block decode. Local `jpeg-resize-1200`
  fell from 543 ms to 511 ms (−7%) with an exact bitstream hash; neighbor `jpeg-crop-resize`
  improved 3.9% and `northstar-photo-pipeline` improved 3.4%. Imazen JPEG stayed 39 pass / 2
  unsupported / 167 rejected-safely / 46 accepted.
- Speed up JPEG resize-to-encode pipelines by unrolling the scale-2 4×4 IDCT, skipping vertical
  chroma bilinear on 4:2:2 (chroma already has full vertical resolution), and unrolling the encoder
  DCT. Local `jpeg-resize-1200` fell from 715 ms to 543 ms (−24%) with an exact bitstream hash;
  neighbor `jpeg-crop-resize` improved 18%. Imazen JPEG stayed 39 pass / 2 unsupported / 167
  rejected-safely / 46 accepted.
- Speed up scaled JPEG decode by skipping unused AC store after the last zigzag the reduced IDCT
  reads, fusing leftover Huffman bit skips, unrolling the scale-4 2×2 IDCT, stopping restart
  indexing once the crop target is passed, and inlining leftover-AC skip on the entropy reader.
  Official `northstar-photo-pipeline` fell from 1181 ms to 802 ms (−32%) on top of the previous
  scaled-IDCT work, with an exact bitstream hash. Neighbor `jpeg-crop-resize` improved 13.5%;
  `jpeg-resize-1200` kept its exact hash. Imazen JPEG stayed 39 pass / 2 unsupported / 167
  rejected-safely / 46 accepted.
- Speed up large JPEG crop-then-resize pipelines by snapping unaligned decoder crops to a
  containing scale-aligned box so scaled IDCT can run. Official `northstar-photo-pipeline` fell
  from 2857 ms to 1181 ms (−59%). Pixel samples stayed inside the documented ±8 tolerance; the
  lossy JPEG bitstream changed as expected. Aligned neighbors kept exact hashes. Imazen JPEG
  stayed 39 pass / 2 unsupported / 167 rejected-safely / 46 accepted.
- Speed up JPEG-to-PNG conversion by recycling decoder row buffers after encode, specializing
  adaptive PNG filter scoring for RGB8, and skipping bilinear luma interpolation when luma is
  already full resolution. Official `jpeg-to-png` fell from 552 ms to 444 ms (−20%) with a 6.5%
  peak-RSS drop on the recycle path; neighbor `jpeg-resize-1200` improved 4.5%. Output hashes and
  the Imazen JPEG/PNG corpora were unchanged.
- Fail full official `web-codecs` and `competitors` benchmark runs when any matched pass/pass wall
  median is more than 10% slower than the published headline snapshot. Single-workflow hillclimb
  runs are not gated.
- Publish web-codec and competitor benchmark charts as SVG instead of rasterizing them to PNG.
- Speed up first-party AVIF decode after the retained restoration gather/prefix work: hoist SGR
  prefixes, unroll Wiener and SGR blend, copy interior CDEF windows, reuse inverse-transform
  scratch buffers, specialize 4:2:0 chroma upsample, and specialize 8-bit Wiener rounding. Official
  `avif-fox-resize-jpeg` fell from 1452 ms to 803 ms (−45%) and `avif-fox-full-png` from 1573 ms to
  987 ms (−37%) on the 2026-08-17 web-codec snapshot, with unchanged output hashes.
- Speed up first-party lossless WebP encoding by replacing the shifting LZ77 candidate table with a
  ring buffer, recording match tokens once for histogram and bitstream emission, and scoring color
  cache sizes in a single scan. Isolated 1200x480 effort-4 encode of `transparent-logo-1200x480`
  fell from 166 ms to 100 ms with an unchanged bitstream.
- Speed up first-party lossy WebP encoding by adding the DC predictor during reconstruction instead
  of prefilling each 4x4, and by finalizing RGB8 chroma in the 2x2 write. Isolated 1200x900
  quality-80 encode of the tundra frame fell from about 44 ms to 32 ms with an unchanged bitstream.

## [0.11.0] - 2026-08-16

### Added

- Added the explicit `purejsimage/codecs/web` entry with the frozen `allWebCodecs` JPEG, PNG, WebP,
  and AVIF aggregate, plus a correctness-gated common-web benchmark profile with AVIF metadata,
  full-decode, resize, conversion, and external Sharp and jSquash comparison rows. The historical
  ordinary competitor profile remains unchanged.

- Completed the initial Milestone H interchange and detector set with explicit portable readers
  for RPL/RAW, EMSA/MAS, NRRD, MetaImage MHD/MHA, NIfTI-1/2 including bounded `.nii.gz`, NPY,
  NanoMegas BLO, processed Merlin MIB, and rectangular ANG/CTF orientation maps. The readers
  preserve native numeric samples and calibration evidence, provide bounded selected reads where
  their storage permits, reject recognized unsupported variants, ship as individual package
  entries, and pass generated structural, hostile-limit, packed-consumer, size, and real-Chromium
  coverage. Pinned RosettaSciIO files independently exercise RPL/RAW, ISO EMSA, BLO, and processed
  Merlin MIB without redistributing their GPL binaries. EDAX and Bruker BCF remain the roadmap's
  explicit later items.

- Added the public `purejsimage/scientific/readers/ncem-emd` reader for the fixture-proven
  Berkeley/openNCEM 0.2 subset. It accepts integer or decimal-string versions, discovers numeric
  groups below `/data` or `/signals`, preserves exact labeled coordinates and bounded scalar or
  array acquisition metadata, and performs selected HDF5 hyperslab reads. Three pinned real
  RosettaSciIO application files join generated hostile and independent h5py coverage without
  redistributing their GPL binaries; Direct Electron `.de5` remains explicitly unsupported.
- Added the separate public `purejsimage/scientific/readers/velox-emd` E2 image reader with
  hierarchy-based probing, bounded per-frame JSON under an aggregate budget, separate detector
  datasets and frame axes, native scalar and complex data, preserved positive-half uncentered FFT
  storage, and explicit
  pruned-spectrum-image errors. Every metadata column is preserved, while calibration-critical
  conflicts fall back to index axes with a structured warning. Generated hostile fixtures and
  pinned TEM stack, DPC, and FFT files verify the reader without committing the GPL fixture
  binaries. Sparse Velox spectra remain gated on the Lab Viewer spectrum surface and explicit
  event-decoding contracts.
- Added structured calibration provenance to scientific axes, including validated embedded,
  sidecar, derived, and format-default evidence. GSF, FITS, MRC/CCP4, OME-TIFF, and Aperio SVS
  readers now identify the exact source resource and stable metadata locator behind each available
  physical axis.
- Added the public `createImageCodecScientificReader()` fallback adapter and individually
  importable PNG, JPEG, WebP, BMP, and JP2 scientific readers. They preserve codec pixels and
  component semantics, source identity, cancellation, block release ownership, and explicit reader
  registration without linking codecs into the base scientific entry.
- Added `purejsimage/scientific/readers/tiff`, a native-precision ordinary TIFF reader with labeled
  page axes, incompatible-series separation, SubIFD resolution levels, bounded normalized optional
  metadata, native N-channel layouts, and lower probe priority than OME-TIFF and Aperio SVS.
- Added bounded FEI SFEG/Helios and Zeiss SEM TIFF calibration profiles with fixture-backed physical
  axes, embedded evidence, normalized acquisition metadata, and non-fatal malformed-tag handling.
- Added a package-private bounded DM3/DM4 tag-tree indexer with checked 32-bit and 64-bit structure,
  separate payload byte order, recursive value descriptors, deterministic duplicate-name paths,
  lazy image payload spans, and size-limited metadata projection for the upcoming scientific
  reader.
- Added the public `purejsimage/scientific/readers/digital-micrograph` reader for supported DM3/DM4
  rank-2 through rank-4 scalar images and volumes, all signed/unsigned 8/16/32-bit and
  float32/float64 samples, fixture-proven packed BGRA, calibrated axes and intensity units,
  bounded namespaced Gatan metadata, and direct selected-region reads. Rank-1, complex,
  undocumented packed, encrypted, and external image content remains explicitly unsupported.
- Added a generated scientific-reader capability section covering every public reader descriptor,
  package export, hint, resource model, dataset kind, direct-range boundary, evidence, and fixture
  source. Added a pinned, checksum-verified RosettaSciIO DigitalMicrograph compatibility corpus
  workflow without redistributing its GPL-licensed fixture binaries in the package repository.
- Added evidence-gated DigitalMicrograph multidimensional semantics: ordinary X/Y/Z volumes,
  Gatan-tagged X/Y/energy EELS spectrum images, and C-ordered 4D-STEM exposed logically as
  scanX/scanY/kx/ky with direct kx/ky diffraction-plane reads. Ambiguous rank-4 arrays remain
  neutral. A pinned small DM4 volume and bounded HTTP-range verification of LiberTEM's 1.19 GB
  CC-BY-4.0 Zenodo 4D-STEM fixture cover the new mappings without committing the large file.
- Added honest one-axis scientific datasets with explicit native series-read capabilities, bounded
  `ScientificSeriesBlock` output, strict series request normalization, and a bounded row/column
  adapter over existing plane readers. Existing plane-only descriptors and readers remain
  unchanged.
- Added the public `purejsimage/scientific/readers/tia-ser` reader for FEI/Thermo TIA SER v528 and
  v544 scalar spectra, spectrum images, and image series. It indexes calibrated elements and valid
  counts without eager payload reads, preserves incomplete elements as bounded document metadata,
  provides direct canonical sample reads, and is verified against pinned real RosettaSciIO files
  without redistributing their GPL-licensed binaries.
- Added the public `purejsimage/scientific/readers/tia-emi` companion reader for portable embedded
  `ObjectInfo` XML, numbered SER resource composition, acquisition metadata, stable identities,
  and evidence-preserving reciprocal-space reinterpretation. Contradictory SER coordinates remain
  authoritative and are reported rather than overwritten.
- Added a package-private HDF5 file and address layer with legal user-block signature discovery,
  superblock versions 0 through 3, 2/4/8/16-byte integers, relocation-aware bigint addresses,
  lookup3 superblock checksum verification, and a bounded source-identity-aware metadata page
  cache. Legacy family, multi-file, and unknown drivers plus modern superblock extensions remain
  explicit unsupported boundaries while the object graph is implemented separately.
- Added the first package-private HDF5 object-graph slice with version 1 and 2 object headers,
  checksummed continuation chunks, compact hard and soft links, link-info storage descriptors,
  bounded legacy symbol-table groups with local heaps and B-tree v1, and configurable
  hostile-metadata limits. A revision- and SHA-256-pinned HDF Group fixture verifies the real legacy
  group path without adding its binary to the repository.
- Continued the package-private HDF5 object graph with checksummed fractal-heap headers, root direct
  and recursive indirect managed blocks, seven-byte managed heap IDs, and type-5 B-tree v2 leaf and
  internal nodes for modern dense groups. Generated hostile fixtures cover hard, soft, ASCII, UTF-8,
  creation-order, bounds, cycles, ordering, and corruption behavior. A second pinned HDF Group file
  verifies a real 40-record dense index and the explicit external-link boundary. Huge and tiny heap
  objects, filtered heaps, and the secondary creation-order index remain explicit deferred
  variants; bounded graph traversal, attributes, dataset layouts, chunk indexes, required filters,
  and exact selected reads are implemented by the later package-private D2-D6 layers. General
  public HDF5 reader claims remain intentionally absent.
- Completed the fixture-proven package-private HDF5 D3-D6 substrate: bounded datatypes,
  dataspaces, attributes, compact/contiguous/chunked layouts, every required classic and modern
  chunk index, raw/Deflate/Shuffle/Fletcher32 filters, exact fill handling, local/HTTP parity, and
  cancellable selected dataset blocks. Contiguous rank-2 strided selections now batch many rows
  under independent input-span, output, and read-operation caps.
- Added public Nanonis SXM, Igor Binary Wave v5, Digital Surf SUR/PRO, and ISO 5436-2 X3P surface
  readers plus a bounded ZIP/ZIP64 container. Committed test-only surface binaries now have a
  machine-readable per-file manifest with exact source revision/path/URL, license, attribution,
  redistribution rationale, SHA-256, and oracle.

### Changed

- Documentation pages keep wide tables, code samples, comparison matrices, and chip navigation
  inside named mobile scroll regions. The homepage comparison now leads with a compact six-dimension
  summary on narrow screens and keeps the full TIFF matrix in an expandable, prerendered section.
- The README now leads with measured whole-slide, scientific explorer, and web codec memory visuals,
  and the generated scientific reader block is a family summary that links to the format reference.
- Hardened scientific probing and metadata semantics after review: HDF5 dialect probes use exact
  eight-byte signature reads and pass the verified user-block offset into dialect opening; shared
  HDF5 loads isolate caller cancellation, preserve late-waiter coalescing, coalesce graph accounting,
  and cannot repopulate after close; Velox enforces its JSON budget across the complete document;
  NIfTI ignores `scl_inter` when `scl_slope` is zero, classifies affine columns relative to their
  own scale, and rejects non-finite header fields explicitly; and DM, TIA SER, Velox, and NIfTI
  omit physical units/evidence when numeric calibration is incomplete while retaining raw values
  and structured warnings.
- Run the codec test library against hostile one-byte buffered image sources by default, preserving
  the strict source-buffer lifetime coverage while removing the duplicate full-suite test pass from
  `npm run check`.
- Coalesced sequential packed-row reads in NPY, NIfTI, and NRRD so a full-plane block issues one
  source request per output block instead of one request per row. In the isolated 9-run scaling
  harness, the 256 MiB NPY and NIfTI full-plane rows fell from 16,387 and 8,195 source reads to 515
  and 259, and from 2,918.8 ms and 2,009.2 ms to 720.2 ms and 766.4 ms. The Node competitor
  scorecard's matching 64 MiB NPY, NIfTI, and NRRD full-plane medians fell from 830.9 ms, 609.8 ms,
  and 540.5 ms to 194.9 ms, 192.1 ms, and 176.4 ms.
- Reduced DigitalMicrograph tag-walk, packed MRC, and tiled TIFF window source reads without
  changing decode hashes. The DigitalMicrograph 2D range row at 100 ms of injected latency went
  from 702 reads / 70,354 ms to 125 reads / 12,534 ms. The competitor-scorecard MRC full-plane
  median fell from 928.8 ms to 383.2 ms, and the selected TIFF window returned 68 KiB instead of
  128 KiB.

## [0.10.0] - 2026-08-13

### Added

- Added the opt-in application-platform foundation: labeled-axis scientific datasets, explicit
  scientific reader libraries, native numeric tiles, JSON-safe operation descriptors and trusted
  extension bundles, bounded quantitative results, reproducible analysis graphs and commands,
  calibrated ROIs, a bounded lazy tile runtime, and eleven strict TypeScript scientific analysis
  operations. The ordinary image pipeline and root/browser entries remain independent.
- Added an explicitly registered Aperio SVS scientific reader that exposes a calibrated RGB
  pyramid and separate associated-image datasets through the generic whole-slide bridge, plus
  deterministic bounded tiled connected components with lazy uint32 labels and calibrated
  per-object measurements. The reader now has explicit whole-slide source, directory, region,
  decoded-byte, and associated-image limits; accepts large lazy sources without weakening ordinary
  TIFF defaults; and records lightweight ICC presence/size metadata without eager profile reads.
- Hardened connected-components planning with checked scan/finalization phase bounds, exact retained
  backing accounting, ROI-consistent physical centroids, tolerance-based floating reproducibility,
  deferred ownership for upstream lazy scientific datasets captured by downstream results, and
  scoped accounting for later lazy-label reconstruction scratch.
- Streamed tiled Aperio region reads through sequential native-tile intersections and added direct
  TIFF display/raster preflight for aggregate decoded segments, the largest encoded segment, output
  blocks, and predictor scratch, plus pre-I/O limits for physical segment counts, segment-table
  construction peaks, and individual encoded payloads.
- Added an installed-tarball application contract gate plus correctness-gated application
  benchmarks covering scientific document detection, first numeric/display tile, HTTP range bytes,
  source/derived cache behavior, ROI statistics, line profiles, thresholding, Gaussian blur, and
  graph/provider overhead.

- Added first-party MRC2014/CCP4 volume reading for modes 0, 1, 2, 6, and 12 with validated
  endianness, logical axis mapping, physical spacing and origin metadata, extended-header skipping,
  and bounded plane and region access.
- Added first-party CBF/imgCIF detector-image reading for common `x-CBF_BYTE_OFFSET` signed and
  unsigned integer arrays with validated MIME and binary framing,
  cumulative-overflow checks, native count preservation, and bounded output memory.
- Added lazy XY, XZ, and YZ volume slices; bounded Z minimum, maximum, and mean projections; and
  reusable scientific statistics with Welford mean and population standard deviation, finite and
  invalid counts, sampled percentiles, and histograms.
- Added a registered first-party JPEG XL codec that validates raw codestream and container
  structure and decodes documented lossless Modular subsets. The pixel path covers codestream and
  frame headers, prefix and ANS entropy, bounded group-aware LZ77, global and local meta-adaptive
  trees, the documented predictors, reversible color transforms, crop requests, and alpha. It
  emits native `gray8` or big-endian `gray16` for independently verified 8/10/12/16-bit grayscale,
  `rgba8` for 8-bit RGB/RGBA, and big-endian `rgba16` with native display ranges for verified 9-bit
  and 12-bit RGBA. Compatible multi-group grayscale validates ordered or permuted table-of-contents
  entries and section dependencies, supports global and per-group local MA trees, decodes only
  crop-intersecting groups, supports crops crossing group boundaries, accounts concurrent group
  planes, and releases each completed group-row band. Pinned `djxl` and official conformance
  outputs validate the documented exact or one-sample tolerances in Node and Chromium. A pinned
  4096x4096 multi-group fixture records isolated full-decode and 64x64 crop memory. Delta
  Palette, Squeeze, shifted group channels, custom color, multi-frame, and VarDCT syntax remain
  explicitly unsupported.
- Added first-party Radiance HDR, QOI, Netpbm PBM/PGM/PPM/PAM/PFM, and TGA codecs
  with Node and browser registration, bounded row or block processing where the formats permit it,
  explicit compact fallbacks for X-major HDR decode and bottom-up PFM encode, strict hostile-input
  checks, deterministic encoders, licensed interoperability fixtures, and reproducible benchmark
  corpus preparation.
- Added first-party Gwyddion Simple Field scientific raster reading and writing with strict
  float32 payload validation, physical metadata preservation, bounded region reads, and portable
  Node/browser inputs.
- Added paired-file ENVI Standard reading for BSQ, BIL, and BIP rasters; seven native integer and
  floating-point sample types; both byte orders; spectral metadata; bounded band/ROI reads; and a
  Node `.hdr` path convenience entry. Omitted header offsets default to zero for compatible
  institutional rasters. Complex and 64-bit integer samples remain explicit unsupported boundaries.
- Added ENVI Classification reading with validated class names and RGB lookup colors plus a
  categorical nearest-neighbor renderer that produces bounded previews without allocating a
  source-sized bitmap, including billion-pixel class maps such as the linked USGS Afghanistan map.
- Added first-party FITS document and image-HDU reading with preserved header cards, 1D through 3D
  axis mapping, big-endian integer and floating-point samples, BSCALE/BZERO and unsigned-integer
  conventions, BLANK handling, multiple-HDU traversal, and bounded plane/ROI reads. Random groups,
  table rasterization, BITPIX 64, and images with more than three axes remain explicit unsupported
  boundaries.
- Added reusable `measureScientificPlane()` range and percentile measurement so callers can cache a
  scientific display measurement and pass its explicit range into later render operations without
  repeating the measurement scan.
- Added generic bounded scientific display mapping for GSF, ENVI, and OME-TIFF datasets with
  explicit, dataset, or bounded-sample percentile ranges; linear, log, square-root, and asinh
  scales; grayscale and four first-party perceptual palettes; scalar-surface relief; wavelength
  selection; false-color composites; spectral integration; and band ratios.
- Added the entirely client-side Scientific Raster Explorer with Web Worker rendering, local GSF
  and paired ENVI file opening, deterministic synthetic fixtures, reproducible provenance and
  hashes, honest read/timing metrics, AFM controls, and hyperspectral wavelength controls.
- Added dedicated ENVI, GSF, and FITS documentation pages, a deterministic FITS explorer fixture,
  and an opt-in script for downloading and checksum-verifying an official NASA FITS compatibility
  sample outside the normal test suite.
- Documented the Bruker Nanoscope `.spm` capability investigation and stopped before implementing
  a parser because the shared extension, acquisition variants, scaling references, and independent
  native-sample corpus require a narrower validated contract.
- Added immutable numeric `window()` and color `lut()` pipeline operations for browser viewers,
  including per-channel display ranges, grayscale-to-RGB/RGBA lookup tables, direct RGBA tables,
  bounded row output, and explicit output pixel formats.
- Added tile-native `WholeSlideLevel.tile(column, row, options?)` reads with validated tile
  coordinates and bounded edge-tile regions.
- Added a constrained first-party AVIF encoder with public `image.avif()` and
  `image.encode('avif')` APIs. It accepts 8-bit grayscale, RGB, and RGBA input,
  composites alpha against white or an explicit solid background, and writes deterministic
  single-tile Main Profile YUV 4:2:0 still images accepted by libavif and libaom. Requested EXIF
  and compatible RGB ICC metadata are preserved; adaptive quality, alpha items, grids, and
  animation remain unfinished.
- Expanded first-party AVIF decode with exact integer and half-integer item-property clean-aperture
  origins, bounded ISO sample-table parsing, exact cross-timescale color/alpha synchronization, and
  explicit independently decodable animation key-sample selection, portable PQ/HLG NCLX tone
  mapping to SDR RGBA, and Rec.2020/PQ matrix-10 constant-luminance conversion. Dependent animation
  frames, nonidentity animation edit lists, track-level clean apertures, non-half-integer item
  aperture coordinates, and HDR pixel output remain explicitly unsupported.
- Added a checksum-pinned AVIF compatibility survey over twelve real Imazen image classes and
  rav1e, SVT-AV1, and ImageMagick/libheif encodings, recording metadata, exact decoder errors,
  independent pixel differences, timing, and sampled memory for every file.

### Changed

- Tightened unreleased namespaced operation and extension IDs to well-formed dotted or hyphenated
  segments and made validation linear-time for adversarial input.
- Made nested tile requests dependency-safe by default so derived operations yield scheduler
  permits before awaiting upstream tiles, and isolated automatically assigned built-in analysis
  cache identities per `TileRuntime` context.
- Added total managed tile-memory limits and metrics, hard provider memory policies, canonical graph
  hash domain v2 ordering, explicit lazy-materialization provenance, and idempotent prepared-provider
  disposal groundwork.
- Grouped line-profile sampling by normal source tiles, added machine-readable command descriptors,
  hid execution output-map mutation, and enforced detectable provider output-storage ownership.
- Promoted AVIF read support from “Limited” to “Yes” for common still-image workflows after the
  existing independently validated broad corpus and cross-encoder survey, while retaining explicit
  unsupported boundaries for dependent animation and uncommon AV1/ISOBMFF syntax. AVIF re-encoding
  now strips metadata by default and preserves EXIF and compatible RGB ICC profiles through
  `keepExif()` and `keepIcc()`.

- Promoted JPEG 2000 / JP2 read support from “Limited” to “Yes” for the documented static Part 1
  subset. The decoder now covers ordered tile-parts, reset-context and vertical-causal code-block
  styles, maxshift ROI, restricted RGB matrix/TRC ICC profiles, palette and channel mapping,
  straight and premultiplied alpha, bounded output rows and tile-region reconstruction, and
  lower-wavelet-resolution downscales. Packed packet headers, progression changes, arithmetic
  bypass and pass-termination styles, signed display components, JPX/JPM, HTJ2K, animation, and
  encode remain explicit unsupported boundaries.

- Expanded the Scientific Raster Explorer with direct Blob-backed local-file range reads, actual
  ENVI band indices and nonuniform wavelength labels, cached display measurements, FITS HDU and
  plane selection, and first-party PNG export of the current rendering. Large local ENVI binaries
  are no longer eagerly copied into a full ArrayBuffer before opening.
- Made the scientific-raster documentation independently discoverable through the sitemap, page
  metadata, an indexable explorer screenshot, Open Graph imagery, homepage WebSite structured data,
  direct verified NASA FITS downloads, and explicit file-type badges while keeping scientific
  formats separate from the normal image-codec registry.
- Aligned the documentation homepage with the project's primary focus on a broad suite of portable,
  first-party strict TypeScript codecs and low-memory raster processing, while keeping scientific
  and instrument imagery as an extensible secondary capability area, including a visual card for
  the whole-slide browser demo, explanatory metric tooltips, and a clearer visual section order.
- Clarified that PureJsImage is free and open source, restored the homepage's direct peak-memory
  comparisons with Jimp and image-js, added a concise whole-slide README bullet, simplified
  technical marketing labels, and thanked Imazen for the image corpus used in codec testing.
- Expanded the documentation for native scientific TIFF and whole-slide imaging,
  clarified that shared TIFF oracle gaps are not decoder failures, published mismatch and PSNR
  quality bands, documented Jimp's utif2-backed TIFF totals, and made the live whole-slide opening
  state informative before its first tile.
- Documented lossless WebP as a graphics and screenshot format, with lossy WebP or a measured PNG
  comparison recommended for photographic input, and gave its production-style size regression
  enough time to complete under parallel test load.
- Migrated the documentation website from hand-authored static HTML to Astro with shared layouts,
  React island support, the same `.html` routes and public assets, and the existing GitHub Pages
  artifact and browser-demo validation flow.
- Threaded `AbortSignal` through image opening, metadata, terminal output, decoder requests, TIFF
  documents and profiles, whole-slide operations, source reads, normalization, and numeric raster
  conversion. HTTP range reads combine source-lifetime and per-read signals so an obsolete viewer
  request cancels its in-flight fetch, and output sinks abort cleanly on cancellation.
- Expanded the first-party lossless WebP encoder with packed palette and cross-color transforms,
  spatial entropy groups, adaptive color-cache and LZ77 search, `effort` controls, and
  `nearLossless` quality. The pinned 1200x480 production-style logo now encodes to 2,188 bytes
  versus 6,850 bytes from PureJsImage PNG and 1,584 bytes from Sharp/libwebp, with exact
  independent pixel reconstruction.


## [0.9.0] - 2026-08-09

### Added

- Expanded TIFF decoding with unsigned 6-, 10-, 12-, and 14-bit grayscale, 2-, 4-, 10-, 12-,
  and 14-bit chunky or planar RGB, native packed horizontal prediction, direct 16-bit output,
  and five-sample CMYK plus associated or unassociated alpha while retaining bounded segment
  memory.
- Added explicit WebP-in-TIFF composition through
  `createTiffCodec({ embeddedCodecs: [webpCodec] })`; the default TIFF codec and root package do
  not import or activate WebP automatically.
- Added a complete development-only TIFF dependency matrix plus isolated raw full-image and region
  benchmark operations with source-read, maximum decoded-block, external-memory, and ArrayBuffer
  measurements.
- Added a generated evidence-backed TIFF library comparison across the README and documentation,
  backed by pinned versions and a 154-file isolated-process conformance run that reports exact
  pixels, mismatches, unsupported cases, errors, timeouts, crashes, native scientific rasters, and
  malformed-input behavior separately.
- Expanded the browser demo from 8 to 38 public examples spanning ECCI scanning electron
  microscopy, OME-TIFF microscopy dimensions, FLIM, SPIM, high-content screening, pathology,
  scientific JPEG 2000, high-bit-depth AVIF, and additional unusual codec layouts.
- Added a published `llms.txt` with a capability-manifest-generated codec map, complete quick API
  reference, runtime and safety boundaries, and migration guidance for Jimp, Sharp, image-js,
  jSquash, GeoTIFF.js, and UTIF.js; every website footer now links the guide and sitemap.
- Added TIFF signed 8-/16-bit and IEEE float16/float32/float64 grayscale and RGB decoding with
  native-precision raw pixel blocks, deterministic display ranges, bounded Predictor 2 and
  floating Predictor 3 reversal, and browser-compatible display conversion.
- Added unsigned 24-/32-/64-bit TIFF grayscale and RGB decoding with canonical `gray32`,
  `rgb32`, `gray64`, and `rgb64` raw blocks, exact values above JavaScript's safe-integer range,
  bounded wide Predictor 2 reversal, and deterministic display conversion without an 8-/16-bit
  raw intermediate or per-pixel BigInt arithmetic.
- Added bounded TIFF SGILog and SGILog24 decompression with native CIE Y/XYZ float32 pixel
  blocks, logarithmic luminance and chroma reconstruction, deterministic CCIR 709 gamma-2
  display conversion, exact segment validation, and browser-compatible strip and tile decoding.
- Added explicit TIFF top-level frame and reduced-resolution SubIFD selection for Classic TIFF
  and BigTIFF, with selected-level metadata, bounded IFD graph traversal, cycle rejection,
  alias-safe shared-directory reuse, global directory limits, and no reads from unselected pixel
  segments.
- Added 16-bit TIFF palette decode with exact full-range ColorMap scaling, plus signed 8-/16-bit
  and float16/float32/float64 CMYK display conversion using declared sample ranges or deterministic
  full-type defaults, bounded segment output, and independent pixel validation.
- Added 8-bit TIFF CIELab conversion from D65-referenced L*a*b* to sRGB, bounded CMYK
  `lut16` A2B0 ICC-profile conversion with profile precedence over numeric display, and
  `FillOrder=2` normalization for non-fax strips and tiles before predictor reversal without
  mutating aliased source buffers.
- Added a public TIFF document layer at `purejsimage/tiff` with stable top-level/SubIFD graphs,
  absolute IFD offsets and lookup, bounded defensive-copy private metadata reads, cached immutable
  typed tags with per-call limits, per-directory display and native raster decoders, deterministic
  third-party profile registration with isolated detector failures and ambiguity rejection, and
  typed explicit `TiffProfile<T>` opening.
- Added native-precision planar or interleaved N-channel `RasterBlock` output plus explicit
  `rasterToPixels()` range mapping, so scientific samples no longer require an implicit RGB
  interpretation.
- Added `purejsimage/scientific` OME-TIFF datasets with validated Z/C/T dimensions, channel and
  physical-pixel metadata, explicit or implicit `TiffData` plane mappings, separate-channel
  assembly, and reduced-resolution SubIFD selection.
- Added a generic `WholeSlideImage` contract and first-party Aperio SVS profile with bounded
  pyramid/associated-image region reads, MPP and objective metadata, reusable JPEG 2000 codestream
  composition, and TIFF compression tags 33003/33005. The pinned irreversible Aperio tile is
  independently validated against OpenSlide within two 8-bit code values.
- Added a separately compiled Leica SCN single-area profile example that imports only published
  package entries, with an automated boundary check suitable for independent vendor packages.
- Added a dedicated TIFF documentation page covering the complete decode matrix, scientific and
  whole-slide APIs, third-party profiles, canonical output, memory model, and unsupported
  boundaries; reduced the README TIFF and Zstandard sections to direct documentation links and
  refreshed the measured bundle and installed-size tables.
- Added a reusable first-party Zstandard decompressor at `purejsimage/compression/zstd` with
  explicit output and window bounds, raw/RLE/compressed blocks, Huffman and FSE entropy decoding,
  repeated tables and offsets, frame checksums, and structured malformed-input failures.
- Added bounded TIFF `Compression=50000` strip and tile decoding through the reusable Zstandard
  backend, preserving existing predictor, sample, and pixel processing.
- Replaced simple uncompressed TIFF output with a canonical Classic little-endian 8-bit RGB/RGBA
  encoder using independently Deflate-compressed, horizontally predicted strips, automatic
  roughly 128 KiB strip planning, strict extensible strategy options, bounded raw strip scratch,
  compatible RGB ICC preservation, and exact ImageMagick/LibTIFF interoperability validation.
- Added bounded first-party TIFF LERC2 and LERC-plus-Deflate segment decoding with mask handling,
  native numeric sample reconstruction, independently validated byte/float pixels, and structured
  rejection of corrupt headers, dimensions, masks, checksums, and codec metadata.
- Added first-party GeoTIFF model, coordinate, bounding-box, GeoKey, GDAL metadata, and nodata
  helpers over the public TIFF document API, with exact affine and tiepoint semantics.
- Added a bounded `HttpRangeSource` with request coalescing, validator-protected reads, byte-capped
  LRU caching, response cancellation, and selective COG-style region access that does not fetch
  unrelated tiles.
- Expanded structured TIFF output with explicit rows per strip, tiled RGB/RGBA segments, automatic
  or explicit BigTIFF selection, multi-page top-level IFD chains, and reduced-resolution SubIFD
  pyramids, independently reopened through GeoTIFF.js.
- Added a development-only TIFF conformance harness that scores PureJsImage, GeoTIFF.js, UTIF.js,
  image-js, and Jimp against independent sharp/ImageMagick RGBA output with isolated memory,
  timeout, crash, exact-pixel, and error reporting.

### Changed

- Moved OME-TIFF and raster helpers, Aperio SVS, and GeoTIFF profiles out of the root and browser
  entries into `purejsimage/scientific`, `purejsimage/pathology`, and `purejsimage/tiff`; moved
  `HttpRangeSource` into `purejsimage/sources/http-range` so the core bundle does not retain
  specialized TIFF workflows or the optional HTTP adapter.
- Relabeled TIFF conformance as an unreleased commit-pinned workspace snapshot and made decoded
  coverage the compact comparison headline, with exact pixels and failure counts reported
  separately.

## [0.8.0] - 2026-08-09

### Added

- Extended the isolated Imazen codec-corpus harness and independent baselines across JPEG, PNG,
  WebP, TIFF, GIF, and BMP, covering complete decode-to-PNG round trips, structured rejection,
  timeouts, crashes, memory failures, upstream categories, and format-specific feature groups.
- Added an explicitly imported first-party Rust/WASM PNG accelerator for common non-interlaced
  8-bit grayscale, RGB, and RGBA scanline decode and encode, retaining native runtime zlib,
  bounded-row memory, scalar fallback, and the TypeScript reference for every ineligible workload.
- Added a separate `purejsimage-wasm` competitor benchmark engine and seven-engine speed, memory,
  and quality reports so the explicitly registered JPEG/PNG accelerators can be compared directly
  with the unchanged default TypeScript package.
- Added an explicit optional first-party Rust/WASM baseline JPEG decoder that fuses entropy decode,
  IDCT, chroma upsampling, and RGB conversion while preserving bounded MCU-row output, exact
  TypeScript parity, lazy warm reuse, and clean fallback for unsupported or unhelpful workloads.
- Added optional first-party scalar and SIMD Rust/WASM baseline JPEG encoders with bounded MCU-row
  input, JavaScript-owned sink backpressure, RGB/RGBA/grayscale and 4:2:0/4:2:2/4:4:4 parity, explicit
  workload selection, plus an ABI-compatible SIMD JPEG decoder artifact with scalar fallback.
  Specialized entropy writes, validated-row input reads, chroma sampling, Huffman lookup, and paired
  decoder upsampling reduce pinned warm encoder time by 61.7%-66.0% versus TypeScript and pinned warm
  decoder time by 58.4%, while retaining the same output contracts and bounded memory.
- Added first-party refinement-based progressive JPEG encoding for grayscale and 4:2:0, 4:2:2,
  and 4:4:4 YCbCr output, with compact coefficient limits, per-scan restart markers, independent
  pixel validation, browser coverage, and isolated runtime/RSS/size benchmarks.
- Added jSquash as an isolated WebAssembly competitor using its pinned JPEG, PNG, WebP, and resize
  packages, with documented Node WASM initialization, explicit unsupported classifications,
  startup/package-footprint measurements, a codec-matched bundle comparison with exact package
  versions, validated workflow results, and regenerated charts.
- Added premultiplied-RGBA PSNR against independent exact-area references to quality-enabled
  competitor workflows, with quality recorded outside timing and peak-RSS sampling, included in
  Markdown and JSON reports, and published as a dedicated comparison chart.
- Added a fully client-side browser conversion demo with content-based format detection, optional
  transforms, honest timing and memory reporting, and an artifact-only GitHub Pages deployment
  that keeps its generated all-codec bundle out of repository history.
- Added restricted opaque 8-bit monochrome AVIF decode with luma-only entropy
  reconstruction, exact Sharp/libaom and FFmpeg luma validation, and real-Chromium
  displayed-RGB coverage above 60 dB PSNR.
- Added opaque 8-bit YUV 4:4:4 AVIF decode with full-resolution chroma prediction,
  transforms, post-filters, and direct RGB conversion; the pinned Fox fixture matches
  dav1d/libaom YUV exactly and exceeds 50 dB displayed-RGB PSNR against Sharp and Chromium.
- Added opaque 8-bit YUV 4:2:2 AVIF decode with axis-specific chroma prediction,
  transforms, restoration, and horizontal RGB upsampling; the pinned Fox fixture
  matches dav1d/libaom YUV exactly and exceeds 50 dB displayed-RGB PSNR against Sharp.
- Added compatible AVIF alpha auxiliary-item decoding for straight and premultiplied
  full-range 8-bit monochrome alpha, plus opaque image-grid composition with cropped
  edge tiles; deterministic libavif fixtures match Sharp exactly for alpha and exceed
  54 dB RGBA PSNR for the pinned 1x5 grid.
- Added AVIF quantizer-context-0 coefficient decoding, coded-lossless 4x4
  Walsh-Hadamard reconstruction, and container-signaled NCLX conversion including
  full-range identity color; deterministic lossy and lossless libavif fixtures
  match Sharp/libavif RGB exactly.
- Added AV1 luma and chroma palette reconstruction for compatible AVIF screen content,
  including cache reuse, non-symmetric index coding, and diagonal color-map contexts;
  the checksum-pinned draw-points fixture matches Sharp/libavif RGBA exactly.
- Added constrained coded-lossless 10-bit and 12-bit AVIF YUV 4:4:4 decode with
  native high-depth prediction and coefficient reconstruction before explicit
  conversion to the 8-bit RGBA contract; pinned fixtures reconstruct source
  planes exactly and differ from Sharp/libavif displayed RGB by at most one.
- Added compatible lossy 10-bit YUV 4:4:4 AVIF decode with native high-depth
  deblocking, CDEF, and Wiener restoration. High-depth CDEF now adjusts its
  scaled primary strength before filtering, and Wiener convolution preserves
  the center sample through its biased intermediate. The pinned full-filter
  fixture matches agreeing dav1d and libaom native YUV byte for byte in Node.js
  and Chromium.
- Expanded filter-free lossy high-depth AVIF decode across 10-bit and 12-bit YUV
  4:2:0, 4:2:2, and 4:4:4 while retaining native `Uint16Array` samples through
  reconstruction. Six checksum-pinned fixtures match agreeing dav1d and libaom
  native YUV byte for byte and pin portable RGBA output in Node.js and Chromium.
  PQ and HLG transfer signaling now remains inspectable as metadata but fails
  explicitly before the SDR pixel-conversion path.
- Added `a1lx`, `a1op`, and `lsel` AVIF property parsing and complete frame-unit
  selection for multi-frame items. A pinned three-frame fixture explicitly selects
  an independently decodable shown-key spatial layer and matches agreeing dav1d and
  libaom native YUV byte for byte in Node.js and Chromium. Dependent enhancement
  layers, frame-dimension overrides, and rendering every intermediate layer remain
  explicitly unsupported; `lsel=0xFFFF` selects the highest eligible output layer.
- Added complete coded-lossless multi-tile AV1 frame reconstruction with
  independent entropy, context, partition, and prediction boundaries. The
  checksum-pinned 10-bit 2x2 YUV 4:4:4 fixture matches its source and agreeing
  dav1d/libaom native YUV byte for byte; compatible lossy multi-tile frames and
  contiguous multi-OBU tile groups are also supported, while multi-tile
  intra-block-copy remains explicitly unsupported.
- Added normative eight-tap AV1 super-resolution for one-tile 8-bit AVIF
  frames, including CDEF-before-upscale and loop-restoration-after-upscale
  ordering. The filter-free denominator-12 YUV 4:2:0 and YUV 4:4:4 fixtures
  and the CDEF-plus-Wiener YUV 4:2:0 fixture match agreeing dav1d/libaom
  native YUV byte for byte. Multi-tile super-resolution remains explicitly
  unsupported, and the supported path retains full coded and upscaled YUV planes.
- Expanded deterministic AVIF corruption fuzzing across checksum-pinned
  super-resolution, high-bit tile, premultiplied-alpha, restoration-unit, and
  cropped-grid inputs; malformed variants must fail only through `ImageError`.
- Added constrained skipped intra-block-copy reconstruction for compatible AVIF
  screen content, including adaptive integer motion vectors and allocation-free
  in-place plane copies; the pinned 320x280 fixture matches agreeing libaom and
  dav1d native YUV exactly.
- Added residual intra-block-copy reconstruction for compatible one-tile AVIF
  frames, including transform partitions, full-block transform contexts and types,
  coefficients, inverse transforms, weighted reference-motion candidate stacks,
  and bilinear chroma prediction for subsampled motion. The pinned monochrome and
  four Microsoft YUV 4:2:0 still-picture fixtures match agreeing libaom and dav1d
  native YUV byte for byte, and checksum-pinned entropy mutations verify that
  superblock-overlapping and plane-escaping motion vectors fail explicitly.
- Added block delta-Q integration coverage for skipped intra-block copy. The
  pinned 512x128 YUV 4:4:4 fixture matches agreeing libaom and dav1d native YUV
  byte for byte; segmentation maps and delta loop-filter combinations remain
  explicitly unsupported.
- Added validated AVIF clean-aperture cropping for integer `clap` rectangles
  without allocating a second full-frame buffer; malformed, out-of-bounds, and
  fractional apertures fail explicitly, and the pinned fixture matches
  Sharp/libavif RGBA exactly in Node.js and Chromium.
- Added AVIF SDR color management for linear and extended-sRGB and linear BT.2020
  NCLX signaling, compatible RGB matrix/TRC ICC profiles, and ISO 21496-1 gain
  maps with `altr` preferred-alternative selection and bounded row composition.
  Pinned outputs match Sharp/libvips exactly for ICC, stay within maximum channel
  error 13 and mean error 0.5 against FFmpeg/zimg for BT.2020, and stay within
  maximum channel error 4 and mean error 1 against libavif for HDR-to-SDR gain
  maps in Node.js and Chromium. PQ/HLG without a compatible SDR alternate,
  broader ICC/NCLX conversion, gain-map grids, resampling, and alpha remain
  explicit errors.

### Changed

- Changed AVIF RGBA conversion, alpha application, clean-aperture output, and
  opaque-grid composition to ordered row blocks instead of retaining a
  source-sized RGBA bitmap. Loop restoration now retains only deblocked stripe
  boundaries and delayed output bands, while CDEF uses reusable source windows
  and delayed 8-row output bands instead of another padded YUV frame.
- Changed compatible opaque filter-free AVIF decode to reuse two-superblock YUV,
  prediction, palette, and coefficient-context rings, copy finalized bands
  before reuse, and box-filter compatible full-aperture 2x, 4x, and 8x resize
  input directly from bounded YUV rows before RGBA conversion. Compatible
  aligned filter-free alpha auxiliaries use a synchronized second reconstruction
  ring. Every AVIF decoder path now rejects coded payload plus conservatively
  estimated working state above 64 MiB; post-filtered, rotated-alpha, and grid
  paths retain their documented full-frame YUV reconstruction fallback.
- Changed compatible multi-tile AVIF decode to allocate entropy, transform, palette,
  CDEF, and skip contexts for one tile rectangle at a time, then merge compact
  frame-wide post-filter metadata. A pinned 3840x2160 8x2-tile deblock-plus-CDEF
  fixture now decodes within the 64 MiB codec working-set limit, matches
  dav1d/libaom native YUV byte for byte, and retains ordered 32-row output in
  Node.js and Chromium; padded full-frame YUV remains the documented fallback.

- Moved HEIF/HEIC decode to the explicit
  `purejsimage/codecs/experimental/heic` entry, removed it from `allCodecs` and
  the default browser demo, and documented that MIT grants no third-party HEVC
  patent rights.
- Documented when native Sharp is the better performance choice and added measured Lambda sizing
  guidance: 256 MiB completed every pinned 12-megapixel workflow, but 1024 MiB cut the JPEG-to-WebP
  warm operation from 10.6 seconds to 2.5 seconds while peak use remained about 120 MiB.

### Fixed

- Corrected AV1 CDEF primary-direction selection for Kodak's remaining luma
  sample; both full-size Kodak and Fox post-filter fixtures now match agreeing
  dav1d and libaom native YUV byte for byte.
- Added lossy 8-bit AVIF multi-tile reconstruction with independent tile
  contexts and one full-frame deblocking, CDEF, and restoration pass; the pinned
  2x2 YUV 4:2:0 fixture matches agreeing dav1d and libaom native YUV byte for
  byte in Node.js and Chromium.
- Added coded-lossless 10-bit and 12-bit AVIF YUV 4:2:0 decode and filter-free
  lossy 10-bit YUV 4:4:4 decode using the normative depth-specific AV1
  dequantization tables; three pinned fixtures match agreeing dav1d and libaom
  native YUV byte for byte in Node.js and Chromium.
- Added compatible non-reduced AV1 shown key-frame headers and complete
  contiguous tile-group OBU assembly for AVIF decode; a pinned 2x2 YUV 4:2:0
  frame split across four groups matches agreeing dav1d and libaom native YUV
  byte for byte in Node.js and Chromium.
- Bounded compatible filter-free AV1 super-resolution decode to reusable
  upscaled luma and chroma bands instead of full upscaled planes; a pinned
  multi-band YUV 4:2:0 fixture preserves the reconstruction-ring chroma halo in
  Node.js and Chromium. Corrected inherited maximum-RSS high-water accounting:
  the 2048x1536 probe reduces median absolute maximum RSS from 139.2 MB to
  118.1 MB and median peak RSS growth from 40.4 MB to 18.4 MB.
  Peak external and ArrayBuffer growth fall by 49.6% and 50.5%, respectively.
  Memory workers now reject stale inherited high-water marks.
- Added compatible `still_picture=0` AV1 sequence headers for static AVIF items
  containing one shown key frame at maximum dimensions. The pinned 1920x1080
  fixture matches agreeing dav1d and libaom native YUV byte for byte and its
  portable RGBA output is pinned in Chromium.
- Animated `avis` pixel decode now fails with `UNSUPPORTED_OPERATION` instead
  of silently presenting the primary item as a supported one-frame image.
- Corrected AV1 coefficient all-zero contexts to use full coded block dimensions
  across bounded reconstruction chunks and retained palette-mode above context
  across 64-pixel row boundaries. Three pinned FFmpeg/libaom and Sharp/libaom
  fixtures now match agreeing dav1d and libaom native YUV byte for byte in
  Node.js, with their portable RGBA output pinned in Chromium.
- Expanded the checksum-recorded 237-file AVIF compatibility survey to 162
  completed decodes: all 100 GB82 common-photo encodings and 62 of 137
  conformance/invalid/edge inputs. All 116 previously completed RGBA checksums
  remain unchanged, and the sole remaining entropy/reconstruction error is an
  intentionally corrupted conformance input.

- Kept the nested packed-declaration smoke test operational during `npm pack --dry-run`, so the
  documented release gate validates package contents instead of inheriting npm's outer dry-run mode.
- JPEG decoding now treats sampling factors as one for single-component non-interleaved scans,
  tolerantly preserves completed progressive coefficients when a partial scan reaches a DHT, SOS,
  or EOI boundary, and decodes AVI1/MJPEG baseline frames that omit standard Huffman tables. Strict
  progressive decoding continues to reject partial entropy.
- Recognized 12-bit and arithmetic-coded JPEG inputs now fail with `UNSUPPORTED_OPERATION`,
  separating deliberate codec boundaries from supported-subset failures in the Imazen conformance
  baseline.
- TIFF decoding now defers BigTIFF offset validation until an inline value actually needs an
  external offset, recognizes legacy LSB-packed LZW streams with late code-width changes, accepts
  legacy tile tables in strip tags, bounds padded final YCbCr LZW strips, reconstructs multi-strip
  old-style JPEGs with omitted legacy fields, and decodes one-dimensional Group 3 fax rows without
  EOL markers. Recognized 64-bit sample layouts remain structured unsupported boundaries. BMP RLE4
  now accepts the single encoded padding pixel used for odd-width scanlines while retaining overrun
  rejection.
- Animated GIF pixel decode now fails with `UNSUPPORTED_OPERATION` instead of silently discarding
  animation; callers can explicitly request the supported first image with `open(input, { frame: 0 })`.
- Baseline JPEG restart recovery now defaults to tolerant decoding for malformed real-world files;
  pass `open(input, { tolerantDecoding: false })` to require strict restart sequencing. Explicit
  Rust/WASM decoding now implements the same bounded recovery instead of being skipped. JPEG and
  PNG decode accelerator setup or midstream failures now resume through their TypeScript decoders
  without duplicate rows. Focused scalar and SIMD PNG regressions keep trailing `IEND` data,
  full-range `cICP`, and ICC v4 RGB `mAB` color conversion at parity without silently falling back.
  The same corpus-driven work completed those compatibility fixes for the TypeScript reference.

- Removed ambient `Buffer` references from the Node entry's published declarations so strict
  TypeScript consumers can compile the zero-dependency package without installing `@types/node`.
- Changed the default resize kernel from bilinear to scale-aware Lanczos 3 so ordinary downscales
  no longer discard most source samples and alias heavily; strong downscales now use bounded
  streaming box pre-shrink before the final Lanczos pass, format-specialized horizontal kernels,
  opaque-RGBA handling, and a fixed retained-row ring instead of a map. Bilinear remains available
  as an explicit faster, lower-quality option, and benchmark reports identify cross-kernel
  comparisons. On the pinned profiles, the 4× PNG resize fell from 1,253 ms to 530 ms and the
  10× 100-megapixel downscale fell from 8,455 ms to 2,408 ms.

- Allowed the browser demo to convert the supported primary image from iPhone-style MPF JPEGs while
  warning that auxiliary images and gain maps are not preserved; true animated inputs remain blocked.
- Reduced progressive JPEG output with two-pass, scan-specific optimized Huffman tables; the pinned
  quality-80 benchmark moved from 3.29% larger than baseline to 7.26% smaller with identical decoded
  PSNR.
- Corrected AV1 quantization-matrix coefficient-axis lookup and adjusted matrix
  dimensions for 64-point transforms, with q30-q90 YUV and displayed-RGB gates
  against independent libaom, dav1d, Sharp, and Chromium decoders.
- Reduced lossless WebP output for screenshot-style pixels with block-adaptive VP8L predictors,
  adaptive color-cache codes, and a deeper bounded match search, while retaining exact independent
  libwebp pixel validation and documenting the fixed match-table memory cost.
- Fixed progressive JPEG AC refinement after a zero-run-length symbol so common Sharp/libjpeg
  output decodes correctly and can be resized and converted to WebP in Node.js and browsers.

## [0.7.0] - 2026-08-08

### Added

- Completed the common static 8-bit Huffman JPEG reference before optional WASM work: incremental
  entropy input, restart-aware region seeking, chroma-aware bilinear upsampling, SOF1 and sequential
  multi-scan decode, 4:4:0 and 4:1:1 fixtures, native grayscale and restart-marker output, hostile
  input limits, and provider-neutral parity vectors.
- Added native 1/2, 1/4, and 1/8 JPEG IDCT output, decoder-driven scale selection for safe
  full-frame downscales, baseline/progressive/restart/subsampling regressions, and an isolated
  runtime, RSS, avoided-pixel, and output-error benchmark against the full-resolution path.
- Added an explicit modern-browser entry with File/Blob, ArrayBuffer, Uint8Array, Blob output,
  custom sinks, browser-safe TypeScript declarations, and a browser bundle gate that rejects Node
  built-ins across the full codec graph.
- Added browser PNG encoding through `CompressionStream` and bounded browser rotation/orientation
  storage through OPFS, a lazy 64 MiB chunked-memory fallback, and IndexedDB for larger transforms.
- Added HEIF/HEIC EXIF and RGB ICC preservation for conversion workflows, including orientation
  normalization, plus structured ICC and nclx color-profile metadata for HEIF and AVIF.
- Refreshed the static GitHub Pages documentation with responsive guides, API and codec references,
  benchmark tables, memory-model explanations, and clearer capability boundaries.
- Documented the progressive JavaScript, optional WASM, and future WebGPU backend roadmap,
  including capability probing, workload-based selection, bounded GPU memory rules, runtime
  fallback policy, correctness gates, and a staged browser-first delivery plan.
- Added a reproducible bundle and deployment-footprint comparison for PureJsImage, Jimp, image-js,
  and Sharp, with a matched common codec set and explicit accounting for Sharp's native payload.
- Added one machine-readable codec capability manifest that generates README, detailed codec,
  website, public JSON, and compatibility-test expectations, with a stale-output CI gate and a
  repository agent skill for rolling capabilities out consistently.

### Changed

- Made bundle and installed-package size reporting part of the mandatory `npm run check` gate.
- Reworked the root README into a shorter human-facing overview with a practical all-codec example,
  bundle sizes, codec support and compatibility links, benchmark charts, and direct routes to the
  API, benchmark, browser, temporary-storage, specification, and contributor details.
- Split Node file, Buffer, zlib, and temporary-file services from the portable codec and pipeline
  core while preserving the existing Node API and measured transform performance.
- Made Node.js and modern-browser portability an explicit project goal and release requirement.
- Reused a single Node file descriptor across detection, metadata, and execution reads, and avoided
  redundant copies when stable sources fill codec regions.
- Surfaced the measured 191.8-211.0 MiB JPEG 2000 decode peak and its 512 MiB Lambda-tier guidance
  in the README and codec documentation.

### Fixed

- Reduced first-party lossless WebP output for graphics by adding predictor and subtract-green
  transforms, LZ77 references, and adaptive Huffman trees, with exact Sharp/libwebp pixel checks
  and an isolated size and peak-memory benchmark for the documented full-frame encoder state.
- Decoded the quantization matrices and block delta-Q syntax used by default Sharp/libaom AVIF
  output in the restricted opaque 8-bit YUV 4:2:0 path, with exact q50 and q80 YUV agreement
  against both dav1d and libaom while delta loop-filter syntax remains explicitly unsupported.
- Restricted SVG recognition to the document's first element so HTML with inline SVG and JSON text
  mentioning `<svg` are no longer misreported as SVG input.

## [0.6.0] - 2026-08-08

### Added

- Added first-party JPEG 2000 / JP2 decoding for common Part 1 grayscale and RGB still images,
  including reversible 5/3 and irreversible 9/7 reconstruction, all five progression orders,
  multiple tiles, 1-16-bit unsigned samples, strict container validation, public pipeline
  conversion, and checksum-pinned fixtures from independent encoders.
- Added public-domain real-photograph JP2 fixtures with exact OpenJPEG oracle hashes, structured
  container and codestream corruption regressions, a deterministic JP2 mutation campaign, decoded
  allocation-limit tests, and isolated cold/warm RSS gates for the documented full-frame fallback.
- Added ordered, composable spatial stages: crop-after-resize, multiple resize stages, clockwise
  `rotate()` with arbitrary-angle bilinear sampling, vertical `flip()`, and horizontal `flop()`.
- Added opt-in `keepExif()` and `keepIcc()` pipeline operations with JPEG, PNG, and WebP metadata
  round trips, TIFF ICC round trips, orientation normalization after pixel reorientation, and
  explicit errors for unsupported preservation combinations.
- Added a transform-to-JPEG benchmark profile covering quarter-turn and arbitrary rotation,
  crop-after-resize with a second resize, and combined flip/flop workflows, with isolated timing,
  peak RSS, dimensions, pinned output-pixel validation, and an equivalent-workflow Jimp comparison.
- Added a cross-codec transform contract that runs the full ordered transform chain from every
  supported decoder through JPEG output, plus focused arbitrary-rotation coverage for grayscale,
  RGB, and RGBA sample formats.
- Added a contributor guide covering tests, benchmarks, modular feature design, documentation,
  changelog entries, AI-assisted changes, MIT licensing, and conflict-free pull requests to `main`.
- Added a repository release skill with explicit authority, validation, packaging, publishing,
  provenance, and post-release consistency gates.
- Added a private vulnerability disclosure policy that defines the dependency-free runtime boundary
  while keeping CI, build, credential, and published-artifact supply-chain risks in scope.
- Added weekly and change-triggered CodeQL analysis for JavaScript and TypeScript using the extended
  security query suite.
- Added runtime validation for custom `ImageSource` reads, normalizing short, oversized, detached,
  and rejected reads into contextual `ImageError` results before codec parsing.
- Added a release-gated deterministic corruption campaign with hundreds of bit flips across a
  committed benchmark seed for every codec, saved raw-exception reproducers, and a checked-in
  regression corpus that automatically turns promoted crashes into permanent tests.

### Changed

- Kept arbitrary-angle rotation memory bounded with a temporary 32x32 tile spool and small
  destination blocks, without per-pixel promises or temporary sample arrays.

## [0.5.0] - 2026-08-08

### Added

- Added first-party ICO decoding with validated multi-image selection,
  zero-copy embedded PNG entries, common 1/4/8/16/24/32-bit DIB layouts,
  one-bit AND masks, partial alpha, and the Windows-compatible legacy
  all-zero-alpha fallback.
- Added a committed, checksum-pinned ICO corpus plus correctness-gated isolated
  benchmarks for metadata, embedded PNG and DIB decoding, masks, alpha, resize,
  PNG output, and JPEG output.
- Expanded first-party TIFF decoding with BigTIFF 64-bit IFDs and offsets,
  padded tiled layouts, 16-bit integer channels, CMYK and subsampled YCbCr
  conversion, CCITT Modified Huffman and Group 3 fax, and old/new JPEG-in-TIFF.

## [0.4.0] - 2026-08-07

### Added

- Added self-contained compound-image regressions proving that Android-style
  Ultra HDR JPEGs decode their SDR MPF primary and that HEIC gain-map and
  portrait auxiliaries cannot displace the declared primary item.
- Added a hostile `ImageSource` harness that invalidates each returned buffer
  when the next read begins, plus a second full test-suite pass that exercises
  in-memory workflows under that weakest supported lifetime.
- Added deterministic corruption coverage across all eight codecs: every 1 KiB
  and final-byte truncation must throw `ImageError`, while seeded bit flips may
  decode or fail but must never leak raw runtime exceptions.
- Added bounded bomb fixtures for oversized virtual PNG inputs, streamed PNG
  expansion, and GIF LZW output beyond its declared pixel count.
- Added auto-orient storage tests that prove temporary directories are removed
  after decoder failures and simulated disk exhaustion.
- Accepted custom `ImageSource` objects as library inputs so source ownership
  and buffer-lifetime contracts can be exercised through normal pipelines.
- Added a public two-phase roadmap for first-party TypeScript reference codecs
  followed by explicitly loaded, API-compatible Rust/WASM accelerators.
- Added a reproducible esbuild, gzip, and Brotli size report for the core API,
  individual codec entries, and the opt-in all-codec graph.

### Changed

- Added first-party CCITT Group 4 TIFF decoding for bilevel fax and scanner
  strips, including independent strip references, `FillOrder=2`, full T.4 run
  tables, and explicit corruption and unsupported-mode errors.
- Lowered the minimum supported Node.js version from 24 to 22 and added CI
  coverage for both Node 22 and Node 24.
- Added HEIF Main 10 reconstruction and bounded-row 10-bit YUV output, with
  BT.2020 PQ/HLG decoding, global SDR tone mapping, and sRGB output validated by
  independently encoded x265 and FFmpeg oracle fixtures.
- Documented that `Buffer`, `Uint8Array`, and `ArrayBuffer` inputs are borrowed
  without copying and must remain unchanged until their pipelines finish.
- Copied bounded PNG `IDAT` chunks at the `DecompressionStream` ownership
  boundary, preventing deferred inflater reads from observing source buffers
  invalidated by a subsequent read.
- Enforced `maxDecodedBytes` against PNG inflater output as it streams and
  canceled the decompressor promptly when the limit or downstream decoder fails.
- Converted auto-orient temporary-file failures into explicit `ImageError`
  results, using `LIMIT_EXCEEDED` for `ENOSPC`, quota, and file-size limits.
- Documented the 32x32 tile spool, approximate disk requirement, Lambda `/tmp`
  impact, cleanup contract, and why 90-degree rotation cannot use only a bounded
  column buffer with the current row-oriented encoder boundary.
- Buffered file, `Blob`, and custom `ImageSource` inputs at the common input
  boundary using four lazy 256 KiB region slots, preventing small codec reads
  from becoming repeated filesystem, blob-slice, or remote range operations.
- Made codec probing start from a stable registration-independent window and
  expand through declared `ftyp` boxes, with shared AVIF/HEIF brand parsing that
  excludes `minor_version` and bytes outside the box.
- Added fallback content signatures that distinguish unknown input, recognized
  codecs omitted from a custom registry, malformed recognizable files, and
  unimplemented SVG, PDF, ICO/CUR, JPEG XL, JPEG 2000, and BigTIFF input.
- Added bounded embedded RGB ICC conversion for PNG `iCCP`, WebP `ICCP`, TIFF
  `InterColorProfile` tag 34675, and AVIF/HEIF `prof` properties, preserving
  alpha while converting decoded row blocks to sRGB.
- Added PNG `gAMA`, `cHRM`, and `sRGB` precedence handling, bounded `iCCP`
  decompression, and explicit rejection of unsupported higher-precedence
  `cICP` signaling instead of silently treating tagged pixels as sRGB.
- Added Display-P3-to-sRGB conversion for AVIF and HEIF `nclx` properties that
  declare P3 primaries with the sRGB transfer function.
- Made RGB JPEG profiles with LUT-only `A2B0` transforms fail explicitly as
  unsupported instead of being mistaken for malformed matrix/TRC profiles.
- Hardened baseline JPEG parsing around byte-stuffed entropy, marker fill bytes,
  trailing data, malformed segment lengths, hostile dimensions, invalid coding
  tables and sampling factors, unknown scan components, and truncated streams.
- Hardened WebP RIFF and VP8X parsing around chunk extents and padding, reserved
  fields, duplicate reconstruction chunks, alpha signaling, canvas limits, and
  canvas-to-bitstream dimension agreement.
- Hardened GIF metadata inspection to validate logical-screen limits, every
  frame's geometry, palette and LZW prerequisites, extension structure, frame
  limits, block markers, and the required trailer.
- Accelerated baseline and progressive JPEG reconstruction with direct typed
  MCU-plane writes, sparse typed IDCT row indices, and a JIT-friendly unrolled
  second transform pass.
- Recycled released JPEG decoder blocks and resize row buffers instead of
  relying on garbage collection to reclaim each temporary allocation.
- Reduced the pinned 4000x3000 JPEG-to-1200px workflow from 1,417.1 ms to
  905.6 ms while keeping output byte-identical and median peak RSS within
  0.8 MiB of the pre-change result.
- Specialized PNG filter and unfilter loops before entering their byte kernels,
  reducing the pinned 4000x3000 PNG resize from 605.3 ms to 495.7 ms.
- Stored TIFF tag values and sample layouts in typed arrays, precomputed row
  geometry, and transferred compatible RGB and grayscale strips directly.
- Reduced the pinned large TIFF resize from 574.4 ms to 109.2 ms and the 1-bit
  LZW resize from 583.8 ms to 499.1 ms.
- Specialized BMP row conversion by bit depth and removed per-pixel palette
  tuple allocations, reducing the pinned 4000x3000 BMP resize from 176.7 ms to
  149.1 ms.
- Removed per-edge arrays and callback-based pixel transforms from VP8 and VP8L
  decoding, and reused inverse-DCT scratch storage across macroblocks.
- Reworked WebP byte writers, coefficient traversal, transforms, quantization,
  and reconstruction around typed tables and reusable fixed-size buffers.
- Reduced the pinned 1600x2000 WebP resize from 1,413.5 ms to 519.4 ms, JPEG to
  lossy WebP from 1,296.6 ms to 965.4 ms, and PNG to lossless WebP from 97.8 ms
  to 50.0 ms. The lossy encoder workflow also reduced median peak RSS from
  153.4 MiB to 112.2 MiB.
- Moved AV1 inverse transforms, quantizer tables, filter-intra neighbors, and
  generated coefficient scans to typed and reusable storage. In the fresh
  five-run AVIF benchmark, Kodak decode fell from 375.3 ms to 294.8 ms and fox
  decode from 1,015.6 ms to 782.9 ms with identical pinned RGBA hashes.

## [0.3.0] - 2026-08-07

### Added

- Configurable JPEG 4:2:0, 4:2:2, and 4:4:4 chroma subsampling, with 4:2:0 as
  the photographic default.
- JPEG decoding for Adobe CMYK, YCCK, and explicitly encoded RGB images.
- Ordered ICC profile assembly and sRGB conversion for RGB matrix/TRC profiles
  and CMYK `lut16` `A2B0` profiles.
- MPF image-count inspection and pinned SDR-primary coverage for an Apple
  gain-map JPEG.
- Pinned JPEG fixtures from libultrahdr and Web Platform Tests, plus dedicated
  compatibility verification and encoder benchmarks.
- Adam7 interlaced PNG decoding across every legal color-type and bit-depth
  combination.

### Changed

- Reworked JPEG entropy, Huffman, transform, color-conversion, and sampling hot
  paths around reusable typed buffers and predictable JIT-friendly kernels.
- Reduced the median 4000x3000 JPEG-to-1200px workflow from 1,829.6 ms to
  1,408.1 ms in the pinned benchmark environment.
- Added full-decode PNG CRC validation and stricter critical-chunk ordering,
  uniqueness, palette, transparency, and trailing-data checks.

[0.3.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.2.0...v0.3.0
[0.4.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.3.0...v0.4.0
[0.5.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.4.0...v0.5.0
[0.6.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.5.0...v0.6.0
[0.7.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.6.0...v0.7.0
[0.8.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.7.0...v0.8.0
[0.9.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.8.0...v0.9.0
[0.10.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.9.0...v0.10.0
[0.11.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.10.0...v0.11.0
[0.12.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.11.0...v0.12.0
[0.13.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.12.0...v0.13.0
[0.14.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.13.0...v0.14.0
[0.15.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.14.0...v0.15.0
[0.16.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.15.0...v0.16.0
[0.17.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.16.0...v0.17.0
[0.18.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.17.0...v0.18.0
[0.19.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.18.0...v0.19.0
[0.20.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.19.0...v0.20.0
[0.21.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.20.0...v0.21.0
[0.22.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.21.0...v0.22.0
[0.23.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.22.0...v0.23.0
[0.24.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.23.0...v0.24.0
[0.25.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.24.0...v0.25.0
[0.26.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.25.0...v0.26.0
[0.27.0]: https://github.com/PureJsImage/PureJsImage/compare/v0.26.0...v0.27.0
[Unreleased]: https://github.com/PureJsImage/PureJsImage/compare/v0.27.0...HEAD
