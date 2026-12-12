import { browserRuntime } from './browser-runtime.ts'
import { pngAnimationEncoder } from './codecs/png-frames.ts'

export type { EncodePngAnimationOptions, PngAnimationInputFrame } from './codecs/png-frames.ts'
export const encodePngAnimation = pngAnimationEncoder(browserRuntime)
