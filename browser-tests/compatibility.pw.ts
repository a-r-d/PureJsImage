import { readFile } from 'node:fs/promises'
import { expect, type Page, test } from '@playwright/test'
import { heifSequence } from '../tests/fixtures/heif-sequence.ts'

const harness = async (page: Page): Promise<void> => {
  await page.goto('/')
  await page.waitForFunction(() => typeof window.pureJsImageBrowserTests === 'object')
}

test('uses File, Blob, ArrayBuffer, Uint8Array, toBlob, and toUint8Array', async ({ page }) => {
  await harness(page)
  const results = await page.evaluate(() => window.pureJsImageBrowserTests.inputTypes())
  expect(results).toHaveLength(5)
  expect(results.every(({ outputBytes }) => outputBytes > 0)).toBe(true)
})
test('keeps optional TIFF workflows and HTTP sources behind explicit browser entries', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.optionalApiEntries())
  expect(result.detail).toContain('entries are explicit')
})
test('sharpens and composites streamed rows in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.sharpenComposite())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('sharpen and composite matched expected pixels')
})
test('uses Lanczos3 as the default resize kernel in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.resizeDefaultKernel())
  expect(result.outputBytes).toBeGreaterThan(50)
  expect(result.detail).toContain('matched explicit Lanczos3')
})

test('opens a DICOM Part 10 File in Chromium and returns stored samples', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.dicomReaderFileSmoke())
  expect(result.outputBytes).toBe(16)
  expect(result.detail).toContain('in-memory File')
  const implicit = await page.evaluate(() =>
    window.pureJsImageBrowserTests.dicomReaderFileSmoke('implicit-vr-le'),
  )
  expect(implicit).toEqual(result)
})

test('decodes JPEG Lossless SV1 DICOM fragments in Chromium', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() =>
    window.pureJsImageBrowserTests.dicomJpegLosslessFileSmoke(),
  )
  expect(result.outputBytes).toBe(8)
  expect(result.detail).toContain('JPEG Lossless SV1')
})

test('decodes JPEG Baseline DICOM fragments in Chromium', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() =>
    window.pureJsImageBrowserTests.dicomJpegBaselineFileSmoke(),
  )
  expect(result.outputBytes).toBe(8)
  expect(result.detail).toContain('JPEG Baseline')
})

test('decodes encapsulated uncompressed DICOM fragments in Chromium', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() =>
    window.pureJsImageBrowserTests.dicomEncapsulatedFileSmoke(),
  )
  expect(result.outputBytes).toBe(4)
  expect(result.detail).toContain('encapsulated uncompressed')
})

test('parses a DICOM Part 10 File in Chromium without reading Pixel Data', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.dicomParserFileSmoke())
  expect(result.outputBytes).toBeGreaterThan(0)
  expect(result.detail).toContain('in-memory File')
  expect(result.detail).toContain('without Pixel Data')
})

test('decodes the required HDF5 filters in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.hdf5Filters())
  expect(result.outputBytes).toBe(84)
  expect(result.detail).toContain('decoded in reverse order')
})

test('decodes NetCDF-4 CF dimension scales and masks packed samples in a browser File', async ({
  page,
}) => {
  await harness(page)
  const bytes = await readFile('tests/fixtures/scientific-containers/packed.nc')
  const result = await page.evaluate(
    (input) => window.pureJsImageBrowserTests.netcdf4CF(input),
    Array.from(bytes),
  )
  expect(result).toEqual({ detail: '277.65,NaN,278.65', outputBytes: 24 })
})

test('reads exact HDF5 dataset blocks in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.hdf5DatasetBlocks())
  expect(result.outputBytes).toBe(8)
  expect(result.detail).toContain('exact compact selection blocks')
})

test('shares one selection across strided HDF5 detector samples from a Blob', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.hdf5StridedPlane())
  expect(result).toEqual({ detail: '6,1,10,1,18,1,22,1', outputBytes: 8 })
})

test('reads an NCEM EMD scientific dataset in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.hdf5NcemEmd())
  expect(result.outputBytes).toBe(4)
  expect(result.detail).toContain('NCEM EMD 0.2 scientific dataset')
  expect(result.detail).toContain('calibration')
  expect(result.detail).toContain('acquisition metadata')
})

test('reads a Velox EMD FFT dataset in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.hdf5VeloxEmd())
  expect(result.outputBytes).toBe(8)
  expect(result.detail).toContain('Velox EMD complex FFT dataset')
})

test('reads a bounded Velox EMD point spectrum in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.hdf5VeloxSpectrum())
  expect(result.outputBytes).toBe(12)
  expect(result.detail).toContain('sparse point spectrum stayed bounded')
})

test('decodes JPEG metadata and runs crop, resize, rotation, and JPEG encoding', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.jpegPipeline())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('100x120')
})
test('decodes lossless JPEG XL local-tree ANS pixels in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.jpegXlLossless())
  expect(result.outputBytes).toBeGreaterThan(50)
  expect(result.detail).toContain('matched djxl RGB pixels')
})
test('encodes declared high-bit JPEG XL samples in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.jpegXlLosslessEncode())
  expect(result.outputBytes).toBeGreaterThan(50)
  expect(result.detail).toContain('effort-7 browser encode')
})
test('preserves native high-bit JPEG XL samples in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.jpegXlHighBit())
  expect(result.outputBytes).toBeGreaterThan(50)
  expect(result.detail).toContain('native 12-bit RGBA samples')
})
test('decodes multi-group JPEG XL crops in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.jpegXlMultiGroup())
  expect(result.outputBytes).toBe(4_096)
  expect(result.detail).toContain('four permuted Modular group boundaries')
})
test('decodes progressive multi-group VarDCT in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() =>
    window.pureJsImageBrowserTests.jpegXlMultiGroupProgressive(),
  )
  expect(result.outputBytes).toBe(592_515)
  expect(result.detail).toContain('six groups and three progressive passes')
})
test('decodes lossless JPEG 2000 pixels in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.jpeg2000Decode())
  expect(result.outputBytes).toBeGreaterThan(50)
  expect(result.detail).toContain('matched the pinned portable RGBA output')
})
test('handles supported and unsupported JPEG coding boundaries', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() =>
    window.pureJsImageBrowserTests.unsupportedJpegBoundaries(),
  )
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('UNSUPPORTED_OPERATION')
  expect(result.detail).toContain('AVI1/MJPEG')
})

test('recovers malformed JPEG restarts through Rust/WASM by default with strict opt-out', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() =>
    window.pureJsImageBrowserTests.tolerantJpegRestartRecovery(),
  )
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('tolerant Rust/WASM JPEG restart recovery matched TypeScript')
})

test('runs the opt-in Rust/WASM JPEG accelerator in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.wasmJpeg())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('matched the TypeScript reference')
})
test('selects SIMD and preserves scalar JPEG encoding fallback in a real browser', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.wasmJpegEncode())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('SIMD selection and scalar JPEG encoder fallback passed')
})
test('selects SIMD and preserves scalar PNG decode and encode fallback in a real browser', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.wasmPng())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('matched exact public output')
})
test('runs scalar and SIMD resize WASM at TypeScript parity in a real browser', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.wasmResize())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('matched TypeScript in 60 resizes')
})
test('selects SIMD and preserves scalar WebP decode and encode fallback in a real browser', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.wasmWebp())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('Scalar and SIMD WebP')
})

test('encodes and decodes a refinement-based progressive JPEG', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.progressiveJpeg())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('matched baseline pixels')
})

test('requires explicit first-frame selection for animated GIF decode', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() =>
    window.pureJsImageBrowserTests.animatedGifFrameSelection(),
  )
  expect(result.outputBytes).toBeGreaterThan(50)
  expect(result.detail).toContain('required explicit frame 0 selection')
})

test('decodes legacy TIFF and odd-width BMP compatibility cases', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.legacyTiffAndBmp())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('legacy TIFF LZW')
  expect(result.detail).toContain('first-party Zstandard')
  expect(result.detail).toContain('first-party Zstandard and LERC')
  expect(result.detail).toContain('odd-width BMP RLE4')
  expect(result.detail).toContain('wide unsigned, and SGILog TIFF')
  expect(result.detail).toContain('numeric and ICC-managed CMYK')
  expect(result.detail).toContain('CIELab')
  expect(result.detail).toContain('FillOrder 2')
  expect(result.detail).toContain('TIFF SubIFD pyramids')
})

test('uses public scientific TIFF APIs in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.scientificTiffDocument())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('bounded TIFF extension APIs')
  expect(result.detail).toContain('COG structural inspection')
  expect(result.detail).toContain('native-precision ordinary TIFF opening')
  expect(result.detail).toContain('typed GeoTIFF spatial reference')
  expect(result.detail).toContain('specialized OME-TIFF precedence')
  expect(result.detail).toContain('labeled OME-TIFF document opening')
  expect(result.detail).toContain('explicit display conversion')
  expect(result.detail).toContain('native-tile Aperio stripe streaming')
})

test('opens a DM3 selected region through the public scientific reader in a real browser', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() =>
    window.pureJsImageBrowserTests.scientificDigitalMicrograph(),
  )
  expect(result.outputBytes).toBe(4)
  expect(result.detail).toContain('direct selected-region reads')
})

test('opens AFM and surface formats through their public readers in a real browser', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() =>
    window.pureJsImageBrowserTests.scientificSurfaceFormats(),
  )
  expect(result.outputBytes).toBe(24)
  expect(result.detail).toContain('bounded ZIP-backed X3P')
})

test('opens Milestone H interchange and detector formats in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() =>
    window.pureJsImageBrowserTests.scientificInterchangeFormats(),
  )
  expect(result.outputBytes).toBe(113)
  expect(result.detail).toContain('nine portable Milestone H readers')
  expect(result.detail).toContain('browser gzip')
})

test('reads a calibrated TIA SER spectrum image in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.scientificTiaSer())
  expect(result.outputBytes).toBe(6)
  expect(result.detail).toContain('native series reads')
})

test('opens an OME-Zarr 0.5 store from browser Files', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.scientificOmeZarr())
  expect(result.outputBytes).toBe(24)
  expect(result.detail).toContain('nested ZIP, and bioformats2raw')
})

test('opens a bounded GeoZarr viewport from browser Files', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.geoZarrRaster())
  expect(result.outputBytes).toBe(4)
  expect(result.detail).toContain('rotated-grid viewport')
})

test('opens a bounded CF grid from a classic NetCDF browser File', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.geoNetCdfRaster())
  expect(result.outputBytes).toBe(8)
  expect(result.detail).toContain('classic NetCDF')
})

test('opens a world-file PNG from browser Files', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.worldFileRaster())
  expect(result.outputBytes).toBeGreaterThan(0)
  expect(result.detail).toContain('world-file Geo raster')
})

test('opens TIA EMI with its SER companion in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.scientificTiaEmi())
  expect(result.outputBytes).toBe(16)
  expect(result.detail).toContain('File companion')
})

test('reads a one-dimensional scientific series without a synthetic display axis', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() =>
    window.pureJsImageBrowserTests.scientificOneDimensionalSeries(),
  )
  expect(result.outputBytes).toBe(6)
  expect(result.detail).toContain('one true axis')
})

test('opens ordinary WebP, BMP, and JP2 scientific fallbacks in a real browser', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() =>
    window.pureJsImageBrowserTests.scientificOrdinaryCodecFallbacks(),
  )
  expect(result.outputBytes).toBeGreaterThan(0)
  expect(result.detail).toContain('WebP, BMP, and JP2')
})

test('selects APNG frames and converts the animation to APNG, GIF and WebP', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.apngPipeline())
  expect(result.outputBytes).toBeGreaterThan(0)
})

test('decodes and encodes PNG while preserving alpha', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.pngAlphaPipeline())
  expect(result.outputBytes).toBeGreaterThan(50)
  expect(result.detail).toContain('preserved alpha')
})

test('writes indexed PNG output for few-color images in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.pngPaletteOutput())
  expect(result.outputBytes).toBeGreaterThan(50)
  expect(result.detail).toContain('indexed PNG output matched')
})

test('writes GIF, animated GIF and ICO output in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.gifAndIcoOutput())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('GIF, animated GIF and ICO output matched')
})

test('reads and writes animated WebP in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.animatedWebpOutput())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('animated WebP frames matched')
})

test('preserves native 16-bit PNG precision in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.nativePngPrecision())
  expect(result.outputBytes).toBeGreaterThan(60)
  expect(result.detail).toContain('preserved low sample bytes')
})

test('encodes tiled BigTIFF and a structured TIFF document in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.tiffEncodePipeline())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('tiled BigTIFF')
  expect(result.detail).toContain('multi-page and SubIFD-pyramid')
  expect(result.detail).toContain('exact browser pixels')
})

test('losslessly encodes WebP with exact browser pixels', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.webpLossless())
  expect(result.outputBytes).toBeGreaterThan(20)
  expect(result.detail).toContain('effort and near-lossless controls passed')
})

test('decodes lossy WebP macroblock rows in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.webpLossyDecode())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('macroblock rows decoded')
})

test('encodes constrained AVIF output in a real browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifEncode())
  expect(result.outputBytes).toBeGreaterThan(300)
  expect(result.detail).toContain('portable and browser-native decoders')
})

test('decodes and composes straight-alpha AVIF items', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifAlphaStraight())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes and unpremultiplies premultiplied-alpha AVIF items', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifAlphaPremultiplied())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})
test('decodes lossless quantizer-context-0 identity-color AVIF', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifQ0Lossless())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes rav1e spatial-segmentation AVIF', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifSegmentation())
  expect(result.outputBytes).toBeGreaterThan(1_000)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes palette-coded AVIF screen content', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifPalette())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes coded-lossless 10-bit AVIF', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifHighBit10())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes coded-lossless 12-bit AVIF', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifHighBit12())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes expanded high-bit AVIF subsets', async ({ browserName, page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifExpandedHighBit())
  expect(result.outputBytes).toBeGreaterThan(300)
  expect(result.detail).toContain('pinned portable RGBA output')
  expect(result.detail).toContain('Wiener restoration')
  if (browserName === 'chromium') expect(result.detail).toContain('pinned Chromium RGBA output')
  expect(result.detail).toContain('self-guided restoration')
  expect(result.detail).toContain('lossy 10-bit YUV 4:2:0')
  expect(result.detail).toContain('lossy 12-bit YUV 4:2:0')
  expect(result.detail).toContain('lossy 12-bit YUV 4:2:2')
  expect(result.detail).toContain('lossy 12-bit YUV 4:4:4')
})
test('decodes expanded AVIF alpha and grid subsets', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifExpandedAlpha())
  expect(result.outputBytes).toBeGreaterThan(300)
  expect(result.detail).toContain('Limited-range 8-bit alpha')
  expect(result.detail).toContain('Full-range 10-bit alpha')
  expect(result.detail).toContain('Full-range 12-bit alpha')
  expect(result.detail).toContain('per-tile alpha auxiliaries')
  expect(result.detail).toContain('independently signaled alpha transform')
})

test('tone-maps HDR AVIF NCLX pixels to SDR', async ({ page }) => {
  test.setTimeout(60_000)
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifHdrToneMap())
  expect(result.outputBytes).toBeGreaterThan(1_000)
  expect(result.detail).toContain('Display-P3 PQ')
  expect(result.detail).toContain('Rec.2020 HLG')
  expect(result.detail).toContain('Rec.2020 identity PQ')
  expect(result.detail).toContain('Chroma-derived Display-P3 PQ')
  expect(result.detail).toContain('constant-luminance matrix 10')
})

test('selects key and dependent AVIF color and alpha frames', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifAnimationKeySamples())
  expect(result.outputBytes).toBeGreaterThan(500)
  expect(result.detail).toContain('dependent color and alpha frames')
})
test('converts linear BT.2020 AVIF pixels to sRGB', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifRec2020())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('applies an AVIF HDR gain map for SDR output', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifHdrGainMap())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('applies an AVIF RGB ICC profile', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifIcc())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
  expect(result.detail).toContain('EXIF and ICC preserved through browser re-encode')
})

test('decodes coded-lossless 10-bit AVIF tiles', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifHighBitTiles())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes lossy AVIF tile and tile-group layouts', async ({ page }) => {
  test.setTimeout(60_000)
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifLossyMultitile())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
  expect(result.detail).toContain('four tile-group OBUs')
  expect(result.detail).toContain('8x2-tile 4K AVIF')
})
test('applies resampled single and grid AVIF gain maps', async ({ page }) => {
  test.setTimeout(60_000)
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifGainMapGrid())
  expect(result.outputBytes).toBeGreaterThan(1_000)
  expect(result.detail).toContain('Independently tiled and resampled AVIF gain-map grid')
  expect(result.detail).toContain('pinned portable RGBA output')
})
test('composes AVIF imir transforms with crop, rotation, grids, and alpha', async ({
  browserName,
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifImir())
  expect(result.outputBytes).toBeGreaterThan(1_000)
  expect(result.detail).toContain('clap+irot grid alpha composition')
  if (browserName === 'chromium') expect(result.detail).toContain('Chromium native outputs')
})
test('synthesizes AV1 film grain', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifFilmGrain())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('Normative AV1 film-grain synthesis')
  expect(result.detail).toContain('pinned portable RGBA output')
})
test('decodes a static AVIF with a non-still AV1 sequence header', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifNonstillSequence())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})
test('selects a complete layer from a multi-frame AVIF item', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifLayeredSelection())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('lsel spatial layer 0')
  expect(result.detail).toContain('pinned portable RGBA output')
})
test('decodes a selected AVIF base layer below the sequence maximum dimensions', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifSelectedBaseLayer())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('304x208 AVIF base layer')
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes common-photo AV1 coefficient and palette contexts', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifCommonPhotoSyntax())
  expect(result.outputBytes).toBeGreaterThan(300)
  expect(result.detail).toContain('pinned portable RGBA output')
})
test('decodes still-picture intra-block-copy AVIF state', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifStillPictureEntropy())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes skipped intra transform selection from SVT-AV1', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifSvtSkippedTransform())
  expect(result.outputBytes).toBeGreaterThan(1_000)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes filter-free AV1 super-resolution', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifSuperres())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes filtered AV1 super-resolution', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifFilteredSuperres())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes AVIF through bounded reconstruction rings', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifBoundedRows())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('resizes AVIF directly from bounded YUV rows', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifBoundedResize())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes AVIF alpha through synchronized bounded rings', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifBoundedAlphaRows())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('applies integer and half-integer-origin AVIF clean apertures', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifCleanAperture())
  expect(result.outputBytes).toBeGreaterThan(50)
  expect(result.detail).toContain('Integer-origin clean-aperture')
  expect(result.detail).toContain('Half-integer-origin clean-aperture')
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes and crops skipped intra-block-copy AVIF content', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifIntrabc())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes residual intra-block-copy AVIF content', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifResidualIntrabc())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

test('decodes and composes a cropped-edge AVIF image grid', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifGrid())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned portable RGBA output')
})

for (const variant of ['default', 'without Uint8Array.fromBase64']) {
  test(`decodes a Sharp/libaom quantization-matrix AVIF (${variant})`, async ({ page }) => {
    if (variant === 'without Uint8Array.fromBase64') {
      await page.addInitScript(() => {
        Object.defineProperty(Uint8Array, 'fromBase64', { value: undefined })
      })
    }
    await harness(page)
    const result = await page.evaluate(() =>
      window.pureJsImageBrowserTests.avifQuantizationMatrix(),
    )
    expect(result.outputBytes).toBeGreaterThan(100)
    expect(result.detail).toContain('matched Chromium')
  })
}

test('decodes an 8-bit monochrome AVIF', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifMonochrome())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('matched Chromium at')
})

test('decodes an 8-bit YUV 4:2:2 AVIF', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifYuv422())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('pinned browser RGBA output')
})

test('decodes an 8-bit YUV 4:4:4 AVIF', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifYuv444())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('matched Chromium at')
})

test('selects an embedded HEIC preview from a File before orientation and resize', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.heifPreview())
  expect(result.detail).toBe('120x160 png')
  expect(result.outputBytes).toBeGreaterThan(100)
})

test('selects a HEIC frame and transcodes the sequence to resized APNG', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.heifSequence())
  expect(result.detail).toBe('16x16 2 frames')
  expect(result.outputBytes).toBeGreaterThan(100)
})

test('rejects an external HEIC burst reference in the browser', async ({ page }) => {
  const body = heifSequence({ prediction: 'burst' })
  body.writeUInt16BE(1, body.indexOf('iloc') + 14)
  await page.route('**/fixtures/sequence.heic', (route) => route.fulfill({ body }))
  await harness(page)
  await expect(page.evaluate(() => window.pureJsImageBrowserTests.heifSequence())).rejects.toThrow(
    /external item data references/,
  )
})

test('decodes Main 10/PQ HEIF through explicit experimental registration', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.heifPqDisplay())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('32x32 PNG')
})

test('applies JPEG EXIF orientation in the browser', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.orientation())
  expect(result.detail).toContain('orientation 6')
})

test('cancels an in-flight HTTP range read', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.httpRangeCancellation())
  expect(result.detail).toContain('cancelled an in-flight browser HTTP range read')
})

test('aborts failed output and permits a clean subsequent operation', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.failureCleanup())
  expect(result.detail).toContain('aborted their sinks')
})

test('loads the optional AVIF kernel and resumes restoration after a band failure', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.wasmAvif())
  expect(result.outputBytes).toBeGreaterThan(100)
  expect(result.detail).toContain('mid-image fallback matched TypeScript')
})
test('rotates and crops JPEG coefficients and normalizes retained EXIF', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() =>
    window.pureJsImageBrowserTests.jpegCoefficientOrientation(),
  )
  expect(result.detail).toContain('Restored all source pixels')
})

test('draws TrueType and quarter-positioned WOFF/CFF glyphs on transparent pixels', async ({
  page,
}) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.drawText())
  expect(result.detail).toContain('matched expected RGBA pixels')
})

test('round-trips quality-controlled AVIF through the native decoder', async ({ page }) => {
  await harness(page)
  const result = await page.evaluate(() => window.pureJsImageBrowserTests.avifLossyEncode())
  expect(result.detail).toContain('neutral pixels matched')
})
