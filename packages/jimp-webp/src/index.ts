import { createJimp } from '@jimp/core'
import { defaultFormats, defaultPlugins } from 'jimp'
import webp from './format.js'

export { createWebpFormat, default, type WebpLimits, type WebpOptions } from './format.js'

// Jimp 2.3 PNG's decodeFrames returns loop?: undefined, incompatible with its
// own Format under exactOptionalPropertyTypes. Only the MIME and option types
// feed createJimp's return type. Leave the runtime factories intact.
type HostFormat<T> = T extends () => infer Format ? () => Omit<Format, 'decodeFrames'> : never
const formats: (HostFormat<(typeof defaultFormats)[number]> | typeof webp)[] = [
  ...defaultFormats,
  webp,
]

// Derive the class from the installed host instead of emitting one version's plugin types.
export const Jimp: ReturnType<typeof createJimp<typeof defaultPlugins, typeof formats>> =
  createJimp({
    formats,
    plugins: defaultPlugins,
  })
