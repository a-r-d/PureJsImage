import type { RasterSampleType } from '../../../src/raster.ts'
import {
  normalizeScientificPlaneReadRequest,
  rasterSampleBytes,
  type ScientificDataset,
} from '../../../src/scientific/index.ts'
import type { Reference } from './reference.ts'

const check = (condition: boolean, message = 'Invalid reference crop layout') => {
  if (!condition) throw new Error(message)
}

const sample = (data: DataView, offset: number, type: RasterSampleType) => {
  switch (type) {
    case 'uint8':
      return data.getUint8(offset)
    case 'int8':
      return data.getInt8(offset)
    case 'uint16':
      return data.getUint16(offset)
    case 'int16':
      return data.getInt16(offset)
    case 'uint32':
      return data.getUint32(offset)
    case 'int32':
      return data.getInt32(offset)
    case 'float32':
      return data.getFloat32(offset)
    case 'float64':
      return data.getFloat64(offset)
    default:
      throw new Error(`Supply an exact digest for ${type} samples`)
  }
}

// Assemble just the requested crop so a reference is independent of tile and strip order.
export const compareReference = async (
  dataset: ScientificDataset,
  reference: Pick<Reference, 'selection' | 'expected' | 'sampleType' | 'tolerance'>,
) => {
  const { selection, expected, sampleType, tolerance = 0 } = reference
  const { descriptor } = dataset
  check(descriptor.sampleType === sampleType, 'Dataset sample type differs from reference')
  const plane = normalizeScientificPlaneReadRequest(descriptor, selection)
  const channels = descriptor.components.length
  const bytes = rasterSampleBytes(sampleType)
  const stride = channels * bytes
  const count = plane.width * plane.height
  check(
    Number.isSafeInteger(count) && count * stride <= 128 * 1024 * 1024,
    'Choose a reference crop within 128 MiB',
  )
  const values = new Uint8Array(count * stride)
  const seen = new Uint8Array(count)
  for await (const block of dataset.readPlane(selection)) {
    try {
      check(block.format.channels === channels)
      check(block.format.sampleType === sampleType)
      const left = block.x - plane.x
      const top = block.y - plane.y
      check(
        left >= 0 &&
          top >= 0 &&
          left + block.width <= plane.width &&
          top + block.height <= plane.height,
        'Reader returned samples outside crop',
      )
      const span = block.width * (block.format.planar ? bytes : stride)
      const planeStride = block.planeStride ?? block.height * block.stride
      check(block.stride >= span)
      for (let y = 0; y < block.height; y++) {
        const row = (top + y) * plane.width + left
        const start = y * block.stride
        check(!seen.subarray(row, row + block.width).includes(1), 'Duplicate reader samples')
        seen.fill(1, row, row + block.width)
        if (!block.format.planar || channels === 1) {
          check(start + span <= block.data.length)
          values.set(block.data.subarray(start, start + span), row * stride)
        } else {
          for (let c = 0; c < channels; c++) {
            const source = start + c * planeStride
            check(source + span <= block.data.length)
            for (let x = 0; x < block.width; x++) {
              const pos = source + x * bytes
              values.set(block.data.subarray(pos, pos + bytes), (row + x) * stride + c * bytes)
            }
          }
        }
      }
    } finally {
      block.release?.()
    }
  }
  check(!seen.includes(0), 'Reader omitted samples')
  if (typeof expected === 'string') {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', values))
    const hex = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
    check(hex === expected, `Digest ${hex} differs from ${expected}`)
  } else {
    check(expected.length === count * channels, 'Reference sample count differs')
    const data = new DataView(values.buffer)
    for (const [i, want] of expected.entries()) {
      const actual = sample(data, i * bytes, sampleType)
      check(
        Object.is(actual, want) || Math.abs(actual - want) <= tolerance,
        `Sample ${i} was ${actual}, expected ${want} ± ${tolerance}`,
      )
    }
  }
  return count * channels
}
