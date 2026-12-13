import { invalidInput } from '../../errors.ts'
import type { AstroZarrLimits } from './astro-zarr.ts'

const defaults: AstroZarrLimits = Object.freeze({
  maxMetadataBytes: 1_048_576,
  maxDimensions: 8,
  maxChunkBytes: 67_108_864,
  maxDecodedChunkBytes: 67_108_864,
  maxOpenSources: 256,
  maxCachedChunkBytes: 16_777_216,
  maxStoreResolutions: 256,
  maxCoordinateValues: 65_536,
  maxCoordinateChunks: 1_024,
  maxRegionBytes: 8_388_608,
  rowsPerBlock: 32,
})

export const resolveAstroLimits = (options: { readonly limits?: Partial<AstroZarrLimits> }) => {
  const limits = Object.freeze({ ...defaults, ...options.limits })
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw invalidInput(`Astronomy Zarr ${name} must be a positive safe integer`)
    }
  }
  return limits
}
