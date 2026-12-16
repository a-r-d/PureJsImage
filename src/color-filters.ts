import { rec709Luma } from './luma.ts'
import type { ModulateOptions } from './pipeline.ts'
import {
  filterPixelRows,
  orderedPixelBlocks,
  type PixelBlock,
  type PixelFormat,
  type PixelRowFilter,
  pixelStorage,
} from './pixel.ts'

const redWeight = 0.2126
const blueWeight = 0.0722
const greenWeight = 0.7152

// Modulation gains are bounded by 10 each. Count half steps in a signed
// integer so even the float just below 0.5 stays below the rounding boundary.
const modulatedByte = (value: number): number => {
  const halfSteps = (value * 2) | 0
  return Math.min(255, Math.max(0, (halfSteps + 1) >> 1))
}

export const grayscalePixelBlocks = (
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
  signal?: AbortSignal,
  channel?: number,
): AsyncIterable<PixelBlock> => {
  if (format === 'gray8') return orderedPixelBlocks(blocks, width, height, format, signal)
  const channels = pixelStorage(format).channels
  return filterPixelRows(
    blocks,
    width,
    height,
    format,
    0,
    channel !== undefined
      ? (_taps, { view }, { data }, offset) => {
          for (let x = 0, i = channel; x < width; x++, i += channels)
            data[offset + x] = view.getUint8(i)
        }
      : (_taps, { view }, { data }, offset) => {
          for (let x = 0, i = 0; x < width; x++, i += channels) {
            // Byte luma is in [0, 255] with steps of 0.0002. Uint8Array truncates.
            data[offset + x] =
              rec709Luma(view.getUint8(i), view.getUint8(i + 1), view.getUint8(i + 2)) + 0.5
          }
        },
    signal,
    0,
    height,
    'gray8',
  )
}

export const modulatePixelBlocks = (
  blocks: AsyncIterable<PixelBlock>,
  width: number,
  height: number,
  format: PixelFormat,
  { brightness, saturation, hue, lightness }: Required<ModulateOptions>,
  signal?: AbortSignal,
): AsyncIterable<PixelBlock> => {
  const angle = ((hue % 360) * Math.PI) / 180
  const linear = format === 'gray8' || (angle === 0 && saturation === 1)
  if (brightness === 1 && lightness === 0 && linear) {
    return orderedPixelBlocks(blocks, width, height, format, signal)
  }
  const channels = pixelStorage(format).channels
  const stride = width * channels
  let filter: PixelRowFilter
  if (linear) {
    // A Y'CbCr round trip can tint neutral grays at half steps.
    const curve = new Uint8Array(256)
    for (let i = 0; i < 256; i++) curve[i] = modulatedByte(brightness * i + lightness)
    const scale = (view: DataView, i: number) => Number(curve[view.getUint8(i)])
    filter =
      channels === 4
        ? (_taps, { view }, { data }, offset) => {
            for (let i = 0; i < stride; i += 4) {
              data[offset + i] = scale(view, i)
              data[offset + i + 1] = scale(view, i + 1)
              data[offset + i + 2] = scale(view, i + 2)
              data[offset + i + 3] = view.getUint8(i + 3)
            }
          }
        : (_taps, { view }, { data }, offset) => {
            for (let i = 0; i < stride; i++) data[offset + i] = scale(view, i)
          }
  } else {
    // Rotate (Cb, Cr) in full-range Rec. 709 Y'CbCr. Fold normalization and
    // conversion back to B'-Y' and R'-Y' into three constants for the whole image.
    const gain = brightness * saturation
    const cosine = Math.cos(angle) * gain
    const sine = Math.sin(angle) * gain
    const blueFromRed = (-sine * (1 - blueWeight)) / (1 - redWeight)
    const redFromBlue = (sine * (1 - redWeight)) / (1 - blueWeight)
    filter = (_taps, { view }, { data }, offset) => {
      for (let i = 0; i < stride; i += channels) {
        const red = view.getUint8(i)
        const blue = view.getUint8(i + 2)
        const y = rec709Luma(red, view.getUint8(i + 1), blue)
        const r = (red - y) * cosine + (blue - y) * redFromBlue
        const b = (blue - y) * cosine + (red - y) * blueFromRed
        const base = y * brightness + lightness
        data[offset + i] = modulatedByte(base + r)
        data[offset + i + 1] = modulatedByte(base - (r * redWeight + b * blueWeight) / greenWeight)
        data[offset + i + 2] = modulatedByte(base + b)
        if (channels === 4) data[offset + i + 3] = view.getUint8(i + 3)
      }
    }
  }
  return filterPixelRows(blocks, width, height, format, 0, filter, signal)
}
