import type { ViewerBenchmarkHarness } from '../benchmark/viewers/types.ts'

export interface BrowserWorkflowResult {
  readonly detail: string
  readonly outputBytes: number
}

export interface BrowserCompatibilityHarness {
  animatedGifFrameSelection(): Promise<BrowserWorkflowResult>
  avifAlphaPremultiplied(): Promise<BrowserWorkflowResult>
  avifAnimationKeySamples(): Promise<BrowserWorkflowResult>
  avifAlphaStraight(): Promise<BrowserWorkflowResult>
  avifLossyEncode(): Promise<BrowserWorkflowResult>
  avifEncode(): Promise<BrowserWorkflowResult>
  avifBoundedAlphaRows(): Promise<BrowserWorkflowResult>
  avifBoundedRows(): Promise<BrowserWorkflowResult>
  avifBoundedResize(): Promise<BrowserWorkflowResult>
  avifCleanAperture(): Promise<BrowserWorkflowResult>
  avifCommonPhotoSyntax(): Promise<BrowserWorkflowResult>
  avifFilteredSuperres(): Promise<BrowserWorkflowResult>
  avifFilmGrain(): Promise<BrowserWorkflowResult>
  avifGainMapGrid(): Promise<BrowserWorkflowResult>
  avifGrid(): Promise<BrowserWorkflowResult>
  avifHighBit10(): Promise<BrowserWorkflowResult>
  avifHighBit12(): Promise<BrowserWorkflowResult>
  avifHighBitTiles(): Promise<BrowserWorkflowResult>
  avifExpandedHighBit(): Promise<BrowserWorkflowResult>
  avifExpandedAlpha(): Promise<BrowserWorkflowResult>
  avifHdrToneMap(): Promise<BrowserWorkflowResult>
  avifHdrGainMap(): Promise<BrowserWorkflowResult>
  avifIcc(): Promise<BrowserWorkflowResult>
  avifImir(): Promise<BrowserWorkflowResult>
  avifLossyMultitile(): Promise<BrowserWorkflowResult>
  avifLayeredSelection(): Promise<BrowserWorkflowResult>
  avifSelectedBaseLayer(): Promise<BrowserWorkflowResult>
  avifIntrabc(): Promise<BrowserWorkflowResult>
  avifResidualIntrabc(): Promise<BrowserWorkflowResult>
  avifStillPictureEntropy(): Promise<BrowserWorkflowResult>
  avifSvtSkippedTransform(): Promise<BrowserWorkflowResult>
  avifMonochrome(): Promise<BrowserWorkflowResult>
  avifQuantizationMatrix(): Promise<BrowserWorkflowResult>
  avifRec2020(): Promise<BrowserWorkflowResult>
  avifNonstillSequence(): Promise<BrowserWorkflowResult>
  avifPalette(): Promise<BrowserWorkflowResult>
  avifSuperres(): Promise<BrowserWorkflowResult>
  avifSegmentation(): Promise<BrowserWorkflowResult>
  avifQ0Lossless(): Promise<BrowserWorkflowResult>
  avifYuv422(): Promise<BrowserWorkflowResult>
  avifYuv444(): Promise<BrowserWorkflowResult>
  failureCleanup(): Promise<BrowserWorkflowResult>
  geoZarrRaster(): Promise<BrowserWorkflowResult>
  geoNetCdfRaster(): Promise<BrowserWorkflowResult>
  worldFileRaster(): Promise<BrowserWorkflowResult>
  heifPreview(): Promise<BrowserWorkflowResult>
  heifPqDisplay(): Promise<BrowserWorkflowResult>
  heifSequence(): Promise<BrowserWorkflowResult>
  netcdf4CF(bytes: readonly number[]): Promise<BrowserWorkflowResult>
  hdf5DatasetBlocks(): Promise<BrowserWorkflowResult>
  hdf5StridedPlane(): Promise<BrowserWorkflowResult>
  hdf5Filters(): Promise<BrowserWorkflowResult>
  dicomParserFileSmoke(): Promise<BrowserWorkflowResult>
  dicomReaderFileSmoke(
    transferSyntax?: 'explicit-vr-le' | 'implicit-vr-le',
  ): Promise<BrowserWorkflowResult>
  dicomEncapsulatedFileSmoke(): Promise<BrowserWorkflowResult>
  dicomJpegBaselineFileSmoke(): Promise<BrowserWorkflowResult>
  dicomJpegLosslessFileSmoke(): Promise<BrowserWorkflowResult>
  hdf5NcemEmd(): Promise<BrowserWorkflowResult>
  hdf5VeloxEmd(): Promise<BrowserWorkflowResult>
  hdf5VeloxSpectrum(): Promise<BrowserWorkflowResult>
  httpRangeCancellation(): Promise<BrowserWorkflowResult>
  inputTypes(): Promise<readonly BrowserWorkflowResult[]>
  optionalApiEntries(): Promise<BrowserWorkflowResult>
  jpegPipeline(): Promise<BrowserWorkflowResult>
  jpeg2000Decode(): Promise<BrowserWorkflowResult>
  jpegXlLossless(): Promise<BrowserWorkflowResult>
  jpegXlLosslessEncode(): Promise<BrowserWorkflowResult>
  jpegXlHighBit(): Promise<BrowserWorkflowResult>
  jpegXlMultiGroup(): Promise<BrowserWorkflowResult>
  jpegXlMultiGroupProgressive(): Promise<BrowserWorkflowResult>
  legacyTiffAndBmp(): Promise<BrowserWorkflowResult>
  unsupportedJpegBoundaries(): Promise<BrowserWorkflowResult>
  tolerantJpegRestartRecovery(): Promise<BrowserWorkflowResult>
  wasmJpeg(): Promise<BrowserWorkflowResult>
  wasmJpegEncode(): Promise<BrowserWorkflowResult>
  wasmPng(): Promise<BrowserWorkflowResult>
  wasmResize(): Promise<BrowserWorkflowResult>
  wasmAvif(): Promise<BrowserWorkflowResult>
  wasmWebp(): Promise<BrowserWorkflowResult>
  progressiveJpeg(): Promise<BrowserWorkflowResult>
  jpegCoefficientOrientation(): Promise<BrowserWorkflowResult>
  orientation(): Promise<BrowserWorkflowResult>
  apngPipeline(): Promise<BrowserWorkflowResult>
  pngAlphaPipeline(): Promise<BrowserWorkflowResult>
  pngPaletteOutput(): Promise<BrowserWorkflowResult>
  drawText(): Promise<BrowserWorkflowResult>
  sharpenComposite(): Promise<BrowserWorkflowResult>
  gifAndIcoOutput(): Promise<BrowserWorkflowResult>
  animatedWebpOutput(): Promise<BrowserWorkflowResult>
  nativePngPrecision(): Promise<BrowserWorkflowResult>
  resizeDefaultKernel(): Promise<BrowserWorkflowResult>
  scientificTiffDocument(): Promise<BrowserWorkflowResult>
  scientificDigitalMicrograph(): Promise<BrowserWorkflowResult>
  scientificInterchangeFormats(): Promise<BrowserWorkflowResult>
  scientificOmeZarr(): Promise<BrowserWorkflowResult>
  scientificSurfaceFormats(): Promise<BrowserWorkflowResult>
  scientificTiaEmi(): Promise<BrowserWorkflowResult>
  scientificTiaSer(): Promise<BrowserWorkflowResult>
  scientificOneDimensionalSeries(): Promise<BrowserWorkflowResult>
  scientificOrdinaryCodecFallbacks(): Promise<BrowserWorkflowResult>
  tiffEncodePipeline(): Promise<BrowserWorkflowResult>
  webpLossless(): Promise<BrowserWorkflowResult>
  webpLossyDecode(): Promise<BrowserWorkflowResult>
}

export interface BrowserBenchmarkMeasurement {
  readonly correctness: string
  readonly firstOperationMilliseconds: number
  readonly javascriptBytesLoaded: number
  readonly label: string
  readonly moduleInitializationMilliseconds: number
  readonly outputBytes: number
  readonly scope: 'codec-only' | 'complete-pipeline' | 'native-complete-pipeline'
  readonly warmMedianMilliseconds: number
  readonly wasmBytesLoaded: number
}

export interface BrowserBenchmarkReport {
  readonly browser: string
  readonly generatedAt: string
  readonly measurements: readonly BrowserBenchmarkMeasurement[]
  readonly note: string
  readonly warmRuns: number
}

export interface BrowserBenchmarkHarness {
  run(): Promise<BrowserBenchmarkReport>
}

export interface BrowserBenchmarkModule {
  prepare(input: ArrayBuffer): Promise<void>
  run(): Promise<number>
  verify(): Promise<string>
}

export interface ScientificCompetitorBrowserRow {
  readonly engine: string
  readonly workload: string
  readonly status: 'supported' | 'unsupported' | 'invalid-output' | 'error'
  readonly statusReason: string | null
  readonly moduleInitializationMilliseconds: number
  readonly wasmInitializationMilliseconds: number
  readonly inputBridgeMilliseconds: number
  readonly imageReadMilliseconds: number
  readonly outputTransferMilliseconds: number
  readonly cleanupMilliseconds: number
  readonly firstUsableDataMilliseconds: number | null
  readonly totalWallMilliseconds: number
  readonly sourceBytes: number
  readonly requiredInputCopyBytes: number
  readonly outputBytes: number
  readonly sampleSha256: string | null
  readonly shape: readonly number[] | null
  readonly nativeSampleType: string | null
}

export interface ScientificCompetitorBrowserReport {
  readonly browser: string
  readonly generatedAt: string
  readonly note: string
  readonly rows: readonly ScientificCompetitorBrowserRow[]
}

export interface ScientificCompetitorBrowserHarness {
  run(): Promise<ScientificCompetitorBrowserReport>
}

declare global {
  interface Window {
    pureJsImageBrowserBenchmark: BrowserBenchmarkHarness
    pureJsImageBrowserTests: BrowserCompatibilityHarness
    pureJsImageScientificCompetitors: ScientificCompetitorBrowserHarness
    pureJsImageViewerBenchmark: ViewerBenchmarkHarness
  }
}
