import type { ScientificPalette } from '../../../src/scientific/palettes.ts'

// Zero-based FITS coordinates in the bundled 696 × 472 M51 sample.
export const spiralArm = { x: 259, y: 243, width: 288, height: 196 }

export interface SkyImage {
  id: string
  name: string
  width: number
  height: number
  layers: number
  unit: string
  sampleType: string
  rgb: boolean
}

export interface Display {
  type: 'render'
  dataset: string
  arm: boolean
  /** -1 maps the first three planes to RGB. */
  layer: number
  black: number
  white: number
  stretch: 'linear' | 'asinh' | 'log'
  strength: number
  palette: ScientificPalette
}

export type SkyRequest =
  | File
  | Display
  | { type: 'probe'; x: number; y: number }
  | { type: 'save'; format: 'fits' | 'png' }

export type SkyReply =
  | { type: 'catalog'; images: SkyImage[]; format: string }
  | { type: 'rendered'; pixels: Uint8ClampedArray<ArrayBuffer>; histogram: Uint32Array[] }
  | {
      type: 'sample'
      x: number
      y: number
      values: number[]
      sky: { ra: number; dec: number } | undefined
    }
  | { type: 'download'; blob: Blob; format: 'fits' | 'png' }
  | { type: 'error'; message: string }
