import {
  createGeneratedContiguousLayoutMessage,
  createGeneratedDataspaceMessage,
  createGeneratedIntegerDatatypeMessage,
} from '../../benchmark/hdf5/generated-dataset-fixture.ts'
import { createGeneratedHdf5Fixture } from '../../benchmark/hdf5/generated-fixture.ts'
import { createGeneratedVersion2ObjectHeader } from '../../benchmark/hdf5/generated-object-fixture.ts'

// A detector plane with four interleaved channels, as in a contiguous NCEM EMD array.
export const stridedPlane = { start: [0, 1, 2], shape: [2, 2, 1] }

export function stridedHdf5Bytes(channels = 4) {
  const storageBytes = 2 * 3 * channels * 2
  const { bytes, rootObjectOffset } = createGeneratedHdf5Fixture({
    version: 2,
    fileBytes: Math.max(8192, 4096 + storageBytes),
  })
  if (rootObjectOffset === undefined) throw new Error('Missing HDF5 root')
  bytes.set(
    createGeneratedVersion2ObjectHeader([
      {
        type: 1,
        data: createGeneratedDataspaceMessage({
          version: 2,
          lengthSize: 8,
          dimensions: [2n, 3n, BigInt(channels)],
        }),
      },
      { type: 3, data: createGeneratedIntegerDatatypeMessage({ byteLength: 2 }) },
      {
        type: 8,
        data: createGeneratedContiguousLayoutMessage({
          version: 4,
          offsetSize: 8,
          lengthSize: 8,
          dimensions: [],
          address: 4096n,
          storageBytes: BigInt(storageBytes),
        }),
      },
    ]),
    rootObjectOffset,
  )
  const data = new DataView(bytes.buffer, 4096, storageBytes)
  for (let i = 0; i < storageBytes / 2; i++) data.setUint16(i * 2, 256 + i, true)
  return bytes
}
