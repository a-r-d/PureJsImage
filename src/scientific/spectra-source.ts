import type { EvidenceContext } from '../evidence.ts'
import type { ImageSource } from '../source.ts'
import type { NormalizedScientificDatasetDescriptor, ScientificDataset } from './dataset.ts'
import type { MultidimensionalRasterDataset } from './legacy-dataset.ts'

/** Reader-owned buffering expires with one spatial tile. */
export interface SpectralReadAhead {
  source?: ImageSource
}

/**
 * Byte spans in validated XY maps. The reader chooses their physical offset.
 * Spectra vary channel first. Band lines and band planes vary X first.
 * The returned span belongs to the source until the next read.
 */
export interface SpectralBytes {
  readonly axisId: string
  readonly bands: number
  readonly littleEndian: boolean
  readonly maxDecodedBytes?: number
  /** May be a binary companion, distinct from the document's primary header. */
  readonly resource?: ImageSource
  readonly evidence?: EvidenceContext
  read(
    x: number,
    y: number,
    k: number,
    bytes: number,
    signal?: AbortSignal,
    nearby?: SpectralReadAhead,
  ): Promise<Uint8Array>
}

type SpectralStorage = SpectralBytes &
  (
    | { readonly fastAxis: 'x' | 'y' }
    | { readonly order: 'bil' | 'bsq'; readonly width: number; readonly height: number }
  )

// A descriptor alone cannot authorize a storage read. Only forward across
// adapters that keep the native XY index space and sample values unchanged.
type Dataset = ScientificDataset | MultidimensionalRasterDataset
export const spectralStorage = new WeakMap<Dataset, SpectralStorage>()

// One indexed event record covers all channels at an XY position. The
// caller owns the contiguous count buffer and reuses it across pixels.
export interface PackedSpectra {
  readonly axisId: string
  readCounts(x: number, y: number, first: number, bins: Uint32Array): void
  readonly recordBlock?: () => void
}
export const packedSpectra = new WeakMap<ScientificDataset, PackedSpectra>()

// A tiling hint only. Selections still use the public plane reader and its limits.
export const spectralChunkGrids = new WeakMap<
  NormalizedScientificDatasetDescriptor,
  { readonly lengths: ReadonlyMap<string, number>; readonly capacity: number }
>()

export function inheritSpectralStorage(source: Dataset, target: ScientificDataset): void {
  const layout = spectralStorage.get(source)
  if (layout) spectralStorage.set(target, layout)
}
