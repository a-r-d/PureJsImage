// The HDR entry opens only still gain maps. Keep its lazy import narrow so
// bundlers can drop the animation and general display decoders.
export { createAvifGainMapDecoderComponents } from './avif-decode.ts'
