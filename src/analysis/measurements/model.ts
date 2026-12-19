import type { AbortOptions } from '../../abort.ts'
import type { ScientificAxisDescriptor, ScientificDataset } from '../../scientific/dataset.ts'
import type { ScientificDocumentReaderInfo } from '../../scientific/reader.ts'
import type { SpectralWindowOutput } from '../../scientific/spectral-window-plan.ts'
import type { SpectralWindowPlan } from '../../scientific/spectral-windows.ts'
import type { MeasurementRequest } from './request.ts'
import type { MeasurementLimits, MeasurementReads } from './source.ts'

export interface MeasurementAxis {
  readonly id: string
  readonly kind: ScientificAxisDescriptor['kind']
  readonly length: number
  readonly unit: string | null
  readonly calibration: ScientificAxisDescriptor['calibration'] | null
  readonly coordinates:
    | { readonly type: 'index' | 'labels' }
    | { readonly type: 'linear'; readonly origin: number; readonly step: number }
    | {
        readonly type: 'lookup'
        readonly first: number
        readonly last: number
        readonly minimum: number
        readonly maximum: number
        readonly head?: readonly number[]
      }
}

export interface MeasurementDataset {
  readonly id: string
  readonly axes: readonly MeasurementAxis[]
  readonly sampleType: string
  readonly sampleUnit: string | null
  readonly rawReads: readonly ('plane' | 'series')[]
}

export interface MeasurementInspection {
  readonly schemaVersion: 1
  readonly reader: ScientificDocumentReaderInfo
  readonly datasets: readonly MeasurementDataset[]
  readonly operations: readonly {
    readonly operation: MeasurementRequest['operation']
    readonly datasetId: string
    readonly available: boolean
    readonly reason: string | null
  }[]
  readonly missingCompanions: readonly string[]
  readonly skipped: readonly { readonly datasetId: string; readonly reason: string }[]
  /** Independently tallied map events and stored channel counts for a complete BCF grid. */
  readonly bcfCounts?: {
    readonly spectrum: 'SpectrumData0'
    readonly spatialCounts: number
    readonly summedCounts: number
  }
  readonly observedMetadata: MeasurementReads
  readonly limits: Required<MeasurementLimits>
  readonly sourceBytes: number
  readonly warnings: readonly string[]
}

export interface SpectralMeasurementSelection {
  readonly kind: 'spectral'
  readonly axis: MeasurementAxis
  readonly selectedIndices: readonly number[]
  readonly centers: readonly number[]
  readonly sampleType: 'float32' | 'uint32'
  readonly sampleUnit: string | null
  readonly missingSamples: readonly number[]
  readonly inclusion: 'inclusive-centers'
  readonly invalid: 'propagate-nodata-nonfinite-zero-divisor'
  readonly outputs: readonly SpectralWindowOutput[]
}

export interface MeasurementDefinition {
  readonly reader: ScientificDocumentReaderInfo
  readonly request: MeasurementRequest
  /** Original x and y axes. The ROI uses zero-based indices on this grid. */
  readonly spatialAxes: readonly [ScientificAxisDescriptor, ScientificAxisDescriptor]
  readonly selection: SpectralMeasurementSelection
}

export interface MeasurementAccess {
  readonly strategy: SpectralWindowPlan['access']
  readonly maxTileWidth: number
  readonly maxTileHeight: number
  readonly maxReadBytes: number
  readonly maxKernelBytes: number
  readonly maxInFlight: 1
}

export interface MeasurementPlan extends MeasurementDefinition {
  readonly schemaVersion: 1
  readonly graphHash: string
  readonly roiHash: string
  readonly output: {
    readonly axes: readonly ['product', 'y', 'x']
    readonly shape: readonly [number, number, number]
    readonly sampleType: 'float64'
    readonly mask: 'uint8'
    readonly absoluteTolerance: 0
    readonly relativeTolerance: 0
  }
  readonly access: MeasurementAccess
  readonly withSubset:
    | (MeasurementAccess & {
        readonly estimatedExecutionBytes: number | null
        readonly estimatedExecutionReads: number | null
      })
    | null
  readonly costs: {
    readonly identityBytesPerPass: number
    readonly identityPasses: 2
    readonly selectedSampleBytes: number
    readonly outputBytesWithMask: number
    readonly estimatedExecutionBytes: number | null
    readonly estimatedExecutionReads: number | null
    readonly estimatedMilliseconds: null
    readonly readerWorkingBytes: null
  }
  readonly limits: Required<MeasurementLimits> & {
    readonly maxPixels: number
    readonly maxSelectedChannels: number
    readonly maxSubsetBytes: number
  }
  readonly warnings: readonly string[]
}

export interface MeasurementArrays {
  readonly values: Float64Array
  readonly mask: Uint8Array
  readonly samples?: Float32Array | Uint32Array
}

export interface PreparedMeasurement {
  readonly dataset: ScientificDataset
  readonly specification: Omit<MeasurementPlan, 'schemaVersion' | 'graphHash' | 'roiHash'>
  readonly execute: (embedSubset: boolean, options: AbortOptions) => Promise<MeasurementArrays>
}
