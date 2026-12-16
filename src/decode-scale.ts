// Only the executor knows which scale it will request. Decoders that retain
// scan data during open can ask once the frame dimensions are available.
export const plannedDecodeScale = Symbol.for('purejsimage.plannedDecodeScale')

export const jpegSubsampling = Symbol.for('purejsimage.jpegSubsampling')

export interface JpegSubsampling {
  readonly x: number
  readonly y: number
}

export interface JpegSamplingInfo {
  readonly [jpegSubsampling]?: JpegSubsampling | undefined
}

// The reduced IDCT shrinks every plane by the same factor. The coarsest
// plane determines how much detail survives along each axis.
export const subsampling = (
  components: JpegWorkingFrame['components'],
): JpegSubsampling | undefined => {
  const x = components.map((c) => c.horizontalSampling)
  const y = components.map((c) => c.verticalSampling)
  const horizontal = Math.max(...x) / Math.min(...x)
  const vertical = Math.max(...y) / Math.min(...y)
  return horizontal === 1 && vertical === 1 ? undefined : { x: horizontal, y: vertical }
}

export interface DecodeScalePlan {
  readonly [jpegWorkingFrame]?: JpegFrameCheck
  // Only the TypeScript coefficient renderer can reconstruct a full-resolution crop.
  readonly [plannedDecodeScale]?: (
    width: number,
    height: number,
    canCrop?: boolean,
    sampling?: JpegSubsampling,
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
