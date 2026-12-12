import { pngAnimationEncoder } from './codecs/png-frames.ts'
import { nodeRuntime } from './node-runtime.ts'

export type { EncodePngAnimationOptions, PngAnimationInputFrame } from './codecs/png-frames.ts'
export const encodePngAnimation = pngAnimationEncoder(nodeRuntime)
