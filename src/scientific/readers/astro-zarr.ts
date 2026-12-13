import { throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { normalizeZarrObjectPath } from '../../zarr/core.ts'
import { type AstroZarrLimits, openAstroZarr } from '../formats/astro-zarr.ts'
import type {
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../reader.ts'

export type { AstroZarrLimits } from '../formats/astro-zarr.ts'

export interface AstroZarrReaderOptions {
  /** One variable relative to the opened group. Defaults to the XRADIO SKY variable. */
  readonly arrayPath?: string
  readonly limits?: Partial<AstroZarrLimits>
}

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

export const astroZarrReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/astro-zarr',
  version: '1.0.0',
  format: 'Astronomy Zarr',
  extensions: Object.freeze(['zarr']),
  mediaTypes: Object.freeze(['application/x-zarr']),
  capabilities: Object.freeze({
    resources: 'directory-like',
    datasets: 'single',
    axes: 'labeled',
    zarr: '2-3',
    explicitSelection: true,
  }),
})

const resolveAstroLimits = (options: Readonly<AstroZarrReaderOptions>) => {
  const limits = Object.freeze({ ...defaults, ...options.limits })
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw invalidInput(`Astronomy Zarr ${name} must be a positive safe integer`)
    }
  }
  return limits
}

export type { XradioImage, XradioPlane } from '../formats/xradio.ts'

import { readXradio } from '../formats/xradio.ts'

/** Explicit XRADIO image schema 0.0.4 (XRADIO 1.4.0). */
export const openXradioImage = (
  context: Readonly<ScientificOpenContext>,
  options: { group?: string; limits?: Partial<AstroZarrLimits> } = {},
) => readXradio(context, options.group ?? 'base', resolveAstroLimits(options))

export const createAstroZarrReader = (
  options: Readonly<AstroZarrReaderOptions> = {},
): ScientificReader => {
  const arrayPath = normalizeZarrObjectPath(options.arrayPath ?? 'SKY')
  const limits = resolveAstroLimits(options)
  return Object.freeze({
    descriptor: astroZarrReaderDescriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      // Zarr group bytes have no unambiguous astronomy signature.
      throwIfAborted(context.signal)
      return { confidence: 0, reason: 'Select the Astronomy Zarr reader explicitly' }
    },
    open(context: Readonly<ScientificOpenContext>) {
      return openAstroZarr(context, astroZarrReaderDescriptor, arrayPath, limits)
    },
  })
}

export const astroZarrReader = createAstroZarrReader()
