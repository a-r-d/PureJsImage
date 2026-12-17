import { invalidInput, limitExceeded } from '../../errors.ts'
import type { ImageSource, ImageSourceReadOptions } from '../../source.ts'
import type { ScientificAxisDescriptor, ScientificAxisKind } from '../dataset.ts'

export const microscopyLimits = Object.freeze({
  maxRegionBytes: 67108864,
  maxReadOperations: 1048576,
  rowsPerBlock: 32,
})

export const indexAxis = (
  id: string,
  length: number,
  kind: ScientificAxisKind = 'index',
): ScientificAxisDescriptor => ({ id, name: id, length, kind, coordinates: { type: 'index' } })

export const viewOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
export const uint64 = (view: DataView, offset: number) => {
  const n = Number(view.getBigUint64(offset, true))
  if (!Number.isSafeInteger(n)) throw limitExceeded('Microscope file offset exceeds safe integers')
  return n
}

export const checkExtent = (offset: number, length: number, size: number) => {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset > size - length
  )
    throw invalidInput('Microscope data range is outside its container')
}

// ContiguousArrayDataset only reads within the selected XY plane. Resolve
// the corresponding chunk header on demand and cache its validated offset.
export const indexedPlaneSource = (
  source: ImageSource,
  count: number,
  planeBytes: number,
  locate: (index: number, options: ImageSourceReadOptions) => Promise<number>,
): ImageSource => {
  const size = count * planeBytes
  if (!Number.isSafeInteger(size) || planeBytes < 1 || size > source.size)
    throw invalidInput('Invalid microscopy plane sizes')
  const offsets = new Map<number, number>()
  return {
    size,
    async read(offset, length, options = {}) {
      checkExtent(offset, length, size)
      const index = Math.floor(offset / planeBytes)
      const within = offset % planeBytes
      checkExtent(within, length, planeBytes)
      let start = offsets.get(index)
      if (start === undefined) {
        start = await locate(index, options)
        checkExtent(start, planeBytes, source.size)
        offsets.set(index, start)
      }
      return source.read(start + within, length, options)
    },
  }
}
