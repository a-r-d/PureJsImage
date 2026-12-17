import type {
  ScientificPlaneReadRequest,
  ScientificReader,
  SpectralReductionOptions,
} from '../../../src/scientific/index.ts'
import type { RasterSampleType } from '../../../src/raster.ts'

/** One independently measured result from a public file. The primary input comes first. */
export interface Reference {
  readonly folder: string
  readonly files: readonly {
    readonly name: string
    readonly url: string
    readonly sha256: string
  }[]
  readonly reader: ScientificReader
  readonly dataset: string
  readonly oracle: string
  readonly selection: ScientificPlaneReadRequest
  readonly reduction?: SpectralReductionOptions
  readonly sampleType: RasterSampleType
  /** Values in row-major, interleaved order, or the SHA-256 of those samples in big-endian bytes. */
  readonly expected: readonly number[] | string
  readonly tolerance?: number
}
