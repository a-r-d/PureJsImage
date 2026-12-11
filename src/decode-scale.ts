// Only the executor knows which scale it will request. Decoders that retain
// scan data during open can ask once the frame dimensions are available.
export const plannedDecodeScale = Symbol('purejsimage.plannedDecodeScale')

export interface DecodeScalePlan {
  readonly [plannedDecodeScale]?: (width: number, height: number) => 1 | 2 | 4 | 8
}
