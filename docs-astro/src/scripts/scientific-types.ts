import type {
  RegionSpectrum,
  ScientificDisplayScale,
  ScientificPalette,
  SpectralReductionOptions,
  VirtualDetectorOptions,
} from '../../../src/scientific/index.ts'

export type ScientificDemoMode = 'generic' | 'surface' | 'hyperspectral' | 'fits' | 'mrc' | 'cbf'
export type ScientificDemoRangeMode = 'dataset' | 'percentile' | 'explicit'
export type ScientificDemoDisplayMode = 'band' | 'composite'

export interface ScientificDemoRenderSettings {
  readonly displayMode: ScientificDemoDisplayMode
  readonly palette: ScientificPalette
  readonly rangeMode: ScientificDemoRangeMode
  readonly rangeMin: number
  readonly rangeMax: number
  readonly percentileLow: number
  readonly percentileHigh: number
  readonly scale: ScientificDisplayScale
  readonly relief: boolean
  readonly reliefAzimuth: number
  readonly reliefElevation: number
  readonly reliefStrength: number
  readonly channel: number
  readonly red: number
  readonly green: number
  readonly blue: number
  readonly z: number
  readonly sliceAxis: 'xy' | 'xz' | 'yz'
  readonly projection: 'none' | 'max' | 'min' | 'mean'
  readonly sliceIndex: number
  readonly genericDisplayAxes: readonly [string, string]
  readonly viewport?: ScientificCrop
  readonly detectorMap?: VirtualDetectorOptions
  readonly spectralMap?: SpectralReductionOptions
  readonly genericFixedIndices: readonly { readonly axisId: string; readonly index: number }[]
}

export interface ScientificFitsHduOption {
  readonly index: number
  readonly label: string
  readonly canOpenRaster: boolean
}

export interface SpectrumRegion {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface ScientificCrop extends SpectrumRegion {
  readonly resolutionLevel: number
}

export type ScientificWorkerRequest =
  | {
      readonly type: 'open-generic'
      readonly primaryIndex: number
      readonly files: readonly File[]
      readonly paths?: readonly string[]
      readonly readerId?: string
    }
  | { readonly type: 'open-gsf'; readonly name: string; readonly data: ArrayBuffer | File }
  | {
      readonly type: 'open-envi'
      readonly headerName: string
      readonly dataName: string
      readonly header: ArrayBuffer | File
      readonly data: ArrayBuffer | File
    }
  | { readonly type: 'open-fits'; readonly name: string; readonly data: ArrayBuffer | File }
  | { readonly type: 'open-mrc'; readonly name: string; readonly data: ArrayBuffer | File }
  | { readonly type: 'open-cbf'; readonly name: string; readonly data: ArrayBuffer | File }
  | { readonly type: 'select-fits-hdu'; readonly index: number }
  | { readonly type: 'select-dataset'; readonly id: string }
  | { readonly type: 'download-png' }
  | {
      readonly type: 'select-events'
      readonly fromUs: number
      readonly toUs: number
      readonly datasetId: string
    }
  | { readonly type: 'cancel-crop' }
  | {
      readonly type: 'export-crop'
      readonly token: number
      readonly region: ScientificCrop
      readonly settings: ScientificDemoRenderSettings
    }
  | {
      readonly type: 'region-spectrum'
      readonly token: number
      readonly region: SpectrumRegion
      readonly spectralAxis: string
      readonly settings: ScientificDemoRenderSettings
    }
  | { readonly type: 'cancel-spectrum' }
  | {
      readonly type: 'render'
      readonly sequence: number
      readonly settings: ScientificDemoRenderSettings
    }

export interface ScientificOpenedMetadata {
  readonly mode: ScientificDemoMode
  readonly name: string
  readonly width: number
  readonly height: number
  readonly bands: number
  readonly sampleType: string
  readonly title?: string
  readonly valueUnit?: string
  readonly physicalWidth?: number
  readonly physicalHeight?: number
  readonly physicalUnit?: string
  readonly pixelSizeX?: number
  readonly pixelSizeY?: number
  readonly wavelengthMin?: number
  readonly wavelengthMax?: number
  readonly wavelengthUnit?: string
  readonly channelCenters?: readonly (number | null)[]
  readonly enviFileType?: 'ENVI Standard' | 'ENVI Classification'
  readonly classificationClasses?: number
  readonly dataMin?: number
  readonly dataMax?: number
  readonly sourceBytes: number
  readonly readerId: string
  readonly readerFormat: string
  readonly events?: {
    readonly firstUs: number
    readonly lastUs: number
    readonly fromUs: number
    readonly toUs: number
  }
  readonly datasetId: string
  readonly datasets: readonly {
    readonly id: string
    readonly name: string
    readonly canOpenRaster: boolean
  }[]
  readonly axes: readonly {
    readonly id: string
    readonly name: string
    readonly kind: string
    readonly length: number
    readonly unit?: string
    readonly spectralWindow?: readonly [number, number]
  }[]
  /** The first pair is the preferred image plane for this dataset. */
  readonly displayAxisPairs: readonly (readonly [string, string])[]
  readonly levels: readonly {
    readonly level: number
    readonly axisLengths: readonly { readonly axisId: string; readonly length: number }[]
  }[]
  readonly previewPixelLimit: number
  readonly sizeZ?: number
  readonly sliceAxes: readonly ('xy' | 'xz' | 'yz')[]
  readonly fitsHdus?: readonly ScientificFitsHduOption[]
  readonly fitsHdu?: number
  readonly fitsPrimary?: boolean
  readonly bitpix?: number
  readonly bscale?: string
  readonly bzero?: string
  readonly blank?: string
  readonly byteOrder?: string
  readonly mrcMode?: number
  readonly detectorName?: string
  readonly exposureTimeSeconds?: number
  readonly wavelengthAngstroms?: number
}

export type ScientificWorkerResponse =
  | {
      readonly type: 'crop'
      readonly token: number
      readonly npy: Uint8Array<ArrayBuffer>
      readonly sidecar: string
    }
  | { readonly type: 'crop-error'; readonly token: number; readonly message: string }
  | { readonly type: 'hide-comparison'; readonly sequence: number }
  | {
      readonly type: 'comparison'
      readonly caption: string
      /** Radar projections depend on the render settings. Camera images do not. */
      readonly sequence?: number
      readonly label: string
      readonly width: number
      readonly height: number
      readonly pixels: Uint8ClampedArray<ArrayBuffer>
    }
  | { readonly type: 'spectrum'; readonly token: number; readonly spectrum: RegionSpectrum }
  | { readonly type: 'spectrum-error'; readonly token: number; readonly message: string }
  | { readonly type: 'opening'; readonly message: string }
  | { readonly type: 'opened'; readonly metadata: ScientificOpenedMetadata }
  | {
      readonly type: 'rendered'
      readonly sequence: number
      readonly width: number
      readonly height: number
      readonly pixels: Uint8ClampedArray<ArrayBuffer>
      readonly renderMilliseconds: number
      readonly fileReads?: { readonly bytes: number; readonly count: number }
      readonly rangeLabel: string
      readonly selectionLabel?: string
      readonly nativeRangeLabel?: string
    }
  | { readonly type: 'png'; readonly sequence: number; readonly data: Uint8Array<ArrayBuffer> }
  | { readonly type: 'error'; readonly sequence?: number; readonly message: string }
