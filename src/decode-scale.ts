// Only the executor knows which scale it will request. Decoders that retain
// scan data during open can ask once the frame dimensions are available.
export const plannedDecodeScale = Symbol.for('purejsimage.plannedDecodeScale')

// Reduced IDCT changes the footprint of interpolation across a crop edge.
export const jpegSubsampled = Symbol.for('purejsimage.jpegSubsampled')

export interface DecodeScalePlan {
  readonly [jpegWorkingFrame]?: JpegFrameCheck
  // Only the TypeScript coefficient renderer can reconstruct a full-resolution crop.
  readonly [plannedDecodeScale]?: (
    width: number,
    height: number,
    canCrop?: boolean,
  ) => 1 | 2 | 4 | 8
}

// Internal full-frame path. Each scale emits ordered bands of its own width.
export const decodeScales = Symbol('purejsimage.decodeScales')
export type DecodeScales = (
  scales: readonly (1 | 2 | 4 | 8)[],
) => AsyncIterable<import('./pixel.ts').PixelBlock>

// The budget planner must see sampling and scan storage before coefficient allocation.
export interface JpegWorkingFrame {
  readonly width: number
  readonly height: number
  readonly components: readonly {
    readonly horizontalSampling: number
    readonly verticalSampling: number
  }[]
  readonly storage: 'bands' | 'progressive' | 'sequential'
}
export const jpegWorkingFrame = Symbol('purejsimage.jpegWorkingFrame')
export interface JpegFrameCheck {
  readonly header?: import('./codec.ts').ImageDecoder
  readonly inspectOnly: boolean
  check(frame: JpegWorkingFrame): void
}
export const referenceJpegCodecs = new WeakMap<
  import('./codec.ts').ImageCodec,
  import('./codec.ts').ImageCodec
>()
