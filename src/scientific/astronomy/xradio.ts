import type { AstroZarrLimits } from '../formats/astro-zarr.ts'
import { resolveAstroLimits } from '../formats/astro-zarr-limits.ts'
import type { ScientificOpenContext } from '../reader.ts'

export type { XradioImage, XradioPlane } from '../formats/xradio.ts'

import { readXradio } from '../formats/xradio.ts'

/** Explicit XRADIO image schema 0.0.4 (XRADIO 1.4.0). */
export const openXradioImage = (
  context: Readonly<ScientificOpenContext>,
  options: { group?: string; limits?: Partial<AstroZarrLimits> } = {},
) => readXradio(context, options.group ?? 'base', resolveAstroLimits(options))
