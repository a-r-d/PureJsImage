export interface BundleSizeBudget {
  /** Recorded minified byte count when this gate was introduced. */
  readonly baselineMinifiedBytes?: number
  /** Fails the size gate when the minified entry exceeds this byte count. */
  readonly maxMinifiedBytes?: number
}

/**
 * Size budgets are keyed by stable target IDs only. The target inventory itself
 * is built from capabilities/manifest.json and package.json exports.
 */
export const bundleSizeBudgets: Readonly<Record<string, BundleSizeBudget>> = {
  core: { maxMinifiedBytes: 64 * 1024 },
  // 2026-11-24: raised from 73 KiB to 74 KiB, owner approved, for the opaque RGBA resize path
  // that filters RGB only when the decoder reports every pixel is opaque.
  // 2026-11-24: raised from 74 KiB to 76 KiB, owner approved. A single-file bundle inlines the
  // parallel PNG deflate encoder that Node loads only when `threads` is above 1.
  // 2026-11-25: raised from 76 KiB to 78 KiB, owner approved, for the transparent-span and
  // row-reuse paths in the RGBA resize, with headroom for the next small core change.
  // 2026-11-25: raised from 78 KiB to 80 KiB, owner approved, for the bounded-window rotation
  // sampler and the four-tap RGBA resize path.
  // 2026-11-26: raised from 80 KiB to 84 KiB, owner approved, for the animated GIF pipeline path
  // in the executor and the GIF and ICO encode operations.
  // 2026-11-27: raised from 86,016 to 87,000 bytes, owner approved, for the still-image stage
  // loop kept separate from the animation helper in the executor.
  // 2026-12-01: raised from 87,000 to 94,000 bytes, owner approved, for the streaming `sharpen()`
  // and `composite()` pipeline operations.
  // 2026-12-01: raised from 94,000 to 95,000 bytes, owner approved, for `blur()`, `grayscale()`,
  // `modulate()`, the `preserveCoefficients` JPEG output check and the AVIF accelerator hook.
  // 2026-12-11: owner approved the direct raw pixel input and output methods.
  // 2026-12-16: owner approved 1,000 more bytes for AVIF sample depth and animation handling.
  // 2026-12-16: owner approved another 1,000 bytes for the AVIF grid worker adapter.
  // 2026-12-16: owner approved the shared AVIF grid decode and alpha worker adapters.
  // 2026-12-18: allow 1,000 more bytes for bounded local HDF5 pages in the Node file adapter.
  'core-execution': { maxMinifiedBytes: 103_000 },
  // 2026-12-02: raised from 680,000 to 682,000 bytes, owner approved. HDR Surgery bundles the AVIF
  // codec, whose encoder now writes lossy AVIF (about 44 KB), and the `text()` hook in core.
  // 2026-12-16: owner approved 2,000 more bytes for the shared AV1 prediction and filtering code.
  // 2026-12-16: owner approved 7,000 more bytes for AV1 motion, hidden frames and grid reads.
  // 2026-12-16: owner approved the Rec. 2020 PQ and HLG writer, compound prediction
  // and dependent AVIF layers in this entry.
  hdr: { baselineMinifiedBytes: 580_322, maxMinifiedBytes: 720_000 },
  // Owner approved campaign ceiling increases on 2026-10-10. Report sizes; they are not promotion gates.
  // 2026-11-20: raised to fit the libjxl-derived effort-7 encoder (about 25.5 KB), owner approved.
  // 2026-11-22: raised by 3,000 bytes for untagged, kept-ICC, float and oriented encoder input
  // and the ICC profile recognizer that lossy keepIcc() output uses.
  // 2026-11-23: raised by 2,000 bytes so lossless keepIcc() output writes the profile in the
  // Modular image header instead of the native writer's unpredicted samples, and for Lab gray
  // ICC curves and the real-primaries check on structured ICC color.
  // 2026-11-23: raised by 2,000 bytes again for the lint cleanup that replaced non-null
  // assertions with `?? 0` sample reads and checked plane reads.
  // 2026-11-24: raised by 6,000 bytes, owner approved. The codec loads its VarDCT, sequence,
  // native-sample and encoder modules on first use, and a single-file bundle wraps each lazily
  // loaded module in an init function.
  // 2026-11-24: raised by 1,000 bytes, owner approved, for the same opaque RGBA resize path in
  // the core execution code this entry bundles.
  // 2026-11-24: raised by 3,000 bytes, owner approved, for the same inlined parallel PNG encoder.
  // 2026-11-25: raised to 660,000 bytes, owner approved, for the same RGBA resize paths.
  // 2026-11-25: raised to 662,000 bytes, owner approved, for the same rotation and resize paths.
  // 2026-11-26: raised to 667,000 bytes, owner approved, for the same animated GIF pipeline path.
  // 2026-11-26: raised to 668,000 bytes, owner approved, for the Node zlib PNG inflate path.
  // 2026-11-27: raised to 669,000 bytes, owner approved, for the still-image executor stage loop.
  // 2026-12-01: raised to 677,000 bytes, owner approved, for the same `sharpen()` and `composite()`
  // operations in the core execution code this entry bundles.
  // 2026-12-01: raised to 678,000 bytes, owner approved, for the same row filters and JPEG output
  // check in the core execution code this entry bundles.
  // 2026-12-06: raised to 679,000 bytes, owner approved, for the opt-in optimized JPEG encoder and
  // the batched PNG output this entry bundles.
  // 2026-12-11: owner approved the direct raw pixel input and output methods.
  // 2026-12-14: owner approved 1,000 more bytes for bounded to8Bit() in the shared pipeline.
  // 2026-12-16: owner approved 200 more bytes for the shared resize loops and source reader.
  // 2026-12-16: owner approved 1,000 more bytes for AVIF options and animation planning in core.
  // 2026-12-16: owner approved 2,000 more bytes for shared AVIF and JPEG XL XMP preservation.
  // 2026-12-16: owner approved the shared AVIF grid decode and alpha worker adapters.
  // Include gain map edits, parallel Modular and VarDCT groups and the fast color model.
  'codec-jpegxl': { baselineMinifiedBytes: 233_093, maxMinifiedBytes: 718_000 },
  // The specialized entry includes the same effort-9 searches and the same encoder input handling.
  // 2026-11-23: raised by 1,000 bytes for the GRAY ICC profile on grayscale JPEG input in
  // lossless keepIcc() output and the effort-7 search conditions, owner approved.
  // 2026-11-24: raised by 7,000 bytes for the same lazy-load wrappers, owner approved.
  // 2026-11-24: raised by 2,000 bytes, owner approved. The entry bundles the JPEG decoder and
  // encoder for JPEG transcoding, which gained batched progressive AC scans, an 8-bit Huffman
  // prefix lookup, a 4:2:0 color fast path and a factored forward DCT.
  // 2026-11-26: raised from 730,000 to 731,000 bytes, owner approved. The JPEG decoder it bundles
  // now offers progressive input to a registered WASM accelerator and resumes rows in TypeScript.
  // The gain map API includes ISO metadata, linear rendering and bilinear resizing.
  'jpegxl-specialized': { baselineMinifiedBytes: 255_489, maxMinifiedBytes: 784_000 },
  // 2026-11-24: raised by 3,000 bytes, owner approved, for the same inlined parallel PNG encoder.
  // 2026-11-25: raised to 210,000 bytes, owner approved, for the same RGBA resize paths.
  // 2026-11-26: raised to 212,000 bytes, owner approved, for the shared-read RGBA Lanczos resize.
  // 2026-11-26: raised to 216,000 bytes, owner approved, for the same animated GIF pipeline path.
  // 2026-11-26: raised to 217,000 bytes, owner approved, for the Node zlib PNG inflate path.
  // 2026-11-27: raised to 218,000 bytes, owner approved, for the still-image executor stage loop.
  // 2026-12-01: raised to 226,000 bytes, owner approved, for the `sharpen()` and `composite()`
  // pipeline operations.
  // 2026-12-01: raised to 227,000 bytes, owner approved, for the same row filters and JPEG output
  // check.
  // 2026-12-02: raised to 228,000 bytes, owner approved, for the `text()` hook and the AVIF
  // `quality`, `lossless` and `alpha` option checks in the core execution code this entry bundles.
  // 2026-12-11: owner approved the direct raw pixel input and output methods.
  // 2026-12-14: the same shared pipeline conversion, owner approved.
  // 2026-12-16: owner approved 1,000 more bytes for AVIF validation in the shared pipeline.
  // 2026-12-16: owner approved 1,000 more bytes for the shared XMP pipeline operation.
  // 2026-12-16: allow 100 more bytes for the shared reader after merging main with AVIF.
  // 2026-12-16: owner approved the shared AVIF grid decode and alpha worker adapters.
  // The shared pipeline can pass a compatible gain map to the selected encoder.
  scientific: { baselineMinifiedBytes: 143_546, maxMinifiedBytes: 300_000 },
  'scientific-writer-ome-zarr': { baselineMinifiedBytes: 47_449, maxMinifiedBytes: 52_000 },
  geo: { baselineMinifiedBytes: 138_715, maxMinifiedBytes: 181_000 },
  // 2026-12-17: owner approved growth for new formats. The NetCDF-4 geo
  // adapter adds the shared HDF5 and dimension-scale readers to this entry.
  // Owner approved reader growth for RMF tiles and embedded JPEG coefficients.
  // 2026-12-18: owner approved reader growth for new formats including ER Mapper.
  // Owner approved further geo reader growth for PCRaster, landscape, Northwood and USGS DEM grids.
  // The approved NetCDF-4 subgroup support includes bounded HDF5 dimension references.
  // Owner approved further format support including IRIS CAPPI radar grids.
  // Legacy NetCDF-4 arrays add record and dimension validation to the geo reader.
  // Explicit pixel-space reads for unregistered Zarr arrays share the existing chunk reader.
  // The NITF 2DH profile shares the CCITT decoder with TIFF.
  // Satellite product metadata and selective JPEG 2000 tile reads.
  // Additional TM and ETM+ metadata and spectral role validation.
  // Selected GeoZarr group pyramids and CF latitude/longitude coordinate validation.
  'geo-readers-all': { baselineMinifiedBytes: 626_956, maxMinifiedBytes: 985_000 },
  'scientific-reader-gsf': { baselineMinifiedBytes: 37_864, maxMinifiedBytes: 50_000 },
  'scientific-reader-envi': { baselineMinifiedBytes: 56_958, maxMinifiedBytes: 75_000 },
  // 2026-12-12: owner approved the single FITS reader with compressed images and tables.
  'scientific-reader-fits': { baselineMinifiedBytes: 44_278, maxMinifiedBytes: 80_000 },
  'scientific-reader-asdf': { maxMinifiedBytes: 60_000 },
  'scientific-reader-xisf': { maxMinifiedBytes: 80_000 },
  'scientific-reader-astro-zarr': { maxMinifiedBytes: 120_000 },
  'scientific-reader-mrc': { baselineMinifiedBytes: 38_787, maxMinifiedBytes: 51_000 },
  'scientific-reader-cbf': { baselineMinifiedBytes: 41_686, maxMinifiedBytes: 55_000 },
  'scientific-reader-digital-micrograph': { maxMinifiedBytes: 100_000 },
  'scientific-reader-nanonis-sxm': { maxMinifiedBytes: 100_000 },
  'scientific-reader-igor-binary-wave': { maxMinifiedBytes: 110_000 },
  'scientific-reader-digital-surf': { maxMinifiedBytes: 110_000 },
  'scientific-reader-x3p': { maxMinifiedBytes: 120_000 },
  'scientific-reader-tia-ser': { maxMinifiedBytes: 100_000 },
  'scientific-reader-tia-emi': { maxMinifiedBytes: 150_000 },
  'scientific-reader-ncem-emd': { maxMinifiedBytes: 195_000 },
  // 2026-12-17: owner approved 10,000 bytes for bounded ZIP extraction and EMD stream planes.
  // The shared HDF5 dense attribute reader adds a further 2,000 bytes of headroom under the owner-approved format budget policy.
  // 2026-12-18: allow 1,000 more bytes for strided HDF5 session reuse and cleanup.
  'scientific-reader-velox-emd': { maxMinifiedBytes: 213_000 },
  'scientific-reader-tiff': { baselineMinifiedBytes: 262_942, maxMinifiedBytes: 341_825 },
  'scientific-reader-ome-tiff': { baselineMinifiedBytes: 267_489, maxMinifiedBytes: 350_000 },
  'scientific-reader-ome-zarr': { maxMinifiedBytes: 220_000 },
  'scientific-reader-aperio-svs': { baselineMinifiedBytes: 259_477, maxMinifiedBytes: 338_000 },
  // 2026-11-26: raised from 87,601 to 91,000 bytes, owner approved. The reader bundles the PNG
  // codec, whose encoder now also builds an indexed file for output with 256 or fewer colors.
  // 2026-11-26: raised from 91,000 to 92,000 bytes, owner approved, for the PNG CRC that switches
  // to an eight-byte table after 256 KiB.
  // 2026-11-27: raised from 92,000 to 93,000 bytes, owner approved, for the PNG encoder passing
  // its filtered block size to deflate.
  'scientific-reader-png': { baselineMinifiedBytes: 67_385, maxMinifiedBytes: 93_000 },
  'scientific-reader-jpeg': { baselineMinifiedBytes: 104_815, maxMinifiedBytes: 136_260 },
  // 2026-11-26: raised from 138,213 to 145,000 bytes, owner approved, for VP8 intra mode
  // selection in the lossy encoder and bilinear chroma upsampling in the decoder.
  // 2026-11-27: raised from 145,000 to 152,000 bytes, owner approved, for the lossy encoder's loop
  // filter, segments, learned coefficient probabilities, and skip flags.
  // 2026-11-30: raised from 152,000 to 154,000 bytes, owner approved, for filling hidden color
  // under transparent pixels, thin-line prediction, and compact skip records in the encoder.
  'scientific-reader-webp': { baselineMinifiedBytes: 106_317, maxMinifiedBytes: 154_000 },
  'scientific-reader-bmp': { baselineMinifiedBytes: 44_120, maxMinifiedBytes: 57_356 },
  'scientific-reader-jp2': { baselineMinifiedBytes: 93_696, maxMinifiedBytes: 121_805 },
  'scientific-reader-rpl': { baselineMinifiedBytes: 41_135, maxMinifiedBytes: 53_500 },
  'scientific-reader-emsa': { baselineMinifiedBytes: 39_050, maxMinifiedBytes: 50_800 },
  'scientific-reader-nrrd': { baselineMinifiedBytes: 43_686, maxMinifiedBytes: 56_800 },
  'scientific-reader-meta-image': { baselineMinifiedBytes: 40_913, maxMinifiedBytes: 53_200 },
  'scientific-reader-dicom': { maxMinifiedBytes: 500_000 },
  'scientific-reader-nifti': { baselineMinifiedBytes: 42_422, maxMinifiedBytes: 55_200 },
  'scientific-reader-npy': { baselineMinifiedBytes: 38_965, maxMinifiedBytes: 50_700 },
  'scientific-reader-blockfile': { baselineMinifiedBytes: 39_615, maxMinifiedBytes: 51_500 },
  'scientific-reader-mib': { baselineMinifiedBytes: 32_612, maxMinifiedBytes: 42_400 },
  'scientific-reader-ebsd-text': { baselineMinifiedBytes: 41_681, maxMinifiedBytes: 54_200 },
  'scientific-reader-minc1': { maxMinifiedBytes: 74000 },
  'scientific-reader-arina': { maxMinifiedBytes: 200000 },
  'scientific-reader-grib1': { maxMinifiedBytes: 52000 },
  'scientific-reader-datx': { maxMinifiedBytes: 200000 },
  'scientific-reader-lext': { maxMinifiedBytes: 293_000 },
  'scientific-reader-opdx': { maxMinifiedBytes: 55000 },
  'scientific-reader-jobin-yvon': { maxMinifiedBytes: 60000 },
  'scientific-reader-trivista': { maxMinifiedBytes: 60000 },
  'scientific-reader-spx': { maxMinifiedBytes: 60000 },
  'scientific-reader-elid': { maxMinifiedBytes: 60000 },
  'scientific-reader-semper': { maxMinifiedBytes: 60000 },
  'scientific-reader-tvips': { maxMinifiedBytes: 60000 },
  'scientific-reader-hamamatsu-img': { maxMinifiedBytes: 60000 },
  'scientific-reader-kcd': { maxMinifiedBytes: 60000 },
  'scientific-reader-ge-detector': { maxMinifiedBytes: 60000 },
  'scientific-reader-fit2d': { maxMinifiedBytes: 60000 },
  'scientific-reader-fit2d-mask': { maxMinifiedBytes: 60000 },
  'scientific-reader-mpa': { maxMinifiedBytes: 60000 },
  'scientific-reader-panta-rhei': { maxMinifiedBytes: 80000 },
  'scientific-reader-al3d': { maxMinifiedBytes: 60000 },
  'scientific-reader-bcrf': { maxMinifiedBytes: 60000 },
  'scientific-reader-frt': { maxMinifiedBytes: 60000 },
  'scientific-reader-mdt': { maxMinifiedBytes: 60000 },
  'scientific-reader-mi': { maxMinifiedBytes: 60000 },
  'scientific-reader-opd': { maxMinifiedBytes: 60000 },
  'scientific-reader-plu': { maxMinifiedBytes: 60000 },
  'scientific-reader-plux': { maxMinifiedBytes: 78000 },
  'scientific-reader-vk': { maxMinifiedBytes: 78000 },
  'scientific-reader-sdf': { maxMinifiedBytes: 60000 },
  'scientific-readers-all': { baselineMinifiedBytes: 844_813, maxMinifiedBytes: 2_300_000 },
  operations: { baselineMinifiedBytes: 44_252, maxMinifiedBytes: 58_000 },
  analysis: { baselineMinifiedBytes: 270_789, maxMinifiedBytes: 353_000 },
  // The single-file measurement build includes the lazy ENVI reader, pair
  // resolution and replay. Measured 477,562 bytes with this fourth reader.
  'analysis-measurements': { baselineMinifiedBytes: 433_580, maxMinifiedBytes: 480_000 },
  'analysis-results': { baselineMinifiedBytes: 55_713, maxMinifiedBytes: 72_427 },
  'analysis-roi': { baselineMinifiedBytes: 32_622, maxMinifiedBytes: 42_409 },
  'analysis-runtime': { baselineMinifiedBytes: 57_784, maxMinifiedBytes: 75_120 },
  'analysis-project': { baselineMinifiedBytes: 51_214, maxMinifiedBytes: 66_578 },
  extensions: { baselineMinifiedBytes: 46_564, maxMinifiedBytes: 61_000 },
}
