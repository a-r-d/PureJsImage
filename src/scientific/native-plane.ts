import { throwIfAborted } from '../abort.ts'
import { invalidInput } from '../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../raster.ts'
import type { NormalizedScientificPlaneReadRequest, ScientificDataset } from './dataset.ts'
import { validateRasterBlock } from './samples.ts'

// Dataset blocks are already in canonical big-endian order. Keep their exact bit
// patterns, including NaN payloads, signed zero and integers wider than 53 bits.
export const numpyDtypes: Readonly<Record<RasterSampleType, string>> = {
  uint8: '|u1',
  int8: '|i1',
  uint16: '>u2',
  int16: '>i2',
  uint32: '>u4',
  int32: '>i4',
  uint64: '>u8',
  int64: '>i8',
  float16: '>f2',
  float32: '>f4',
  float64: '>f8',
}

/** Copy canonical samples into a packed or edge-padded array without an intermediate plane. */
export const copyNativePlane = async (
  dataset: ScientificDataset,
  selection: NormalizedScientificPlaneReadRequest,
  output: Uint8Array,
  rowPixels: number,
): Promise<void> => {
  const { descriptor } = dataset
  const { x, y, width, height, signal } = selection
  const channels = descriptor.components.length
  const sampleBytes = rasterSampleBytes(descriptor.sampleType)
  const pixelBytes = channels * sampleBytes
  if (rowPixels < width || output.byteLength < rowPixels * height * pixelBytes)
    throw invalidInput('Invalid destination for scientific crop')
  // Validate tiled and padded input without retaining borrowed blocks.
  const next = new Uint32Array(height)
  for await (const block of dataset.readPlane(selection)) {
    try {
      throwIfAborted(signal)
      const { planeStride } = validateRasterBlock(block)
      const left = block.x - x
      const top = block.y - y
      if (
        block.format.sampleType !== descriptor.sampleType ||
        block.format.channels !== channels ||
        !Number.isSafeInteger(left) ||
        !Number.isSafeInteger(top) ||
        left < 0 ||
        top < 0 ||
        left + block.width > width ||
        top + block.height > height
      )
        throw invalidInput('Incompatible scientific crop block')
      for (let row = 0; row < block.height; row++) {
        if (next[top + row] !== left)
          throw invalidInput('scientific crop rows have gaps or overlapping blocks')
        next[top + row] = left + block.width
        const src = row * block.stride
        const dest = ((top + row) * rowPixels + left) * pixelBytes
        if (!block.format.planar || channels === 1) {
          output.set(block.data.subarray(src, src + block.width * pixelBytes), dest)
        } else {
          for (let c = 0; c < channels; c++) {
            let from = src + c * planeStride
            let to = dest + c * sampleBytes
            for (let col = 0; col < block.width; col++, to += pixelBytes) {
              for (let b = 0; b < sampleBytes; b++) output[to + b] = block.data[from++] ?? 0
            }
          }
        }
      }
    } finally {
      block.release?.()
    }
  }
  throwIfAborted(signal)
  if (next.some((end) => end !== width)) throw invalidInput('Incomplete scientific crop')
}
