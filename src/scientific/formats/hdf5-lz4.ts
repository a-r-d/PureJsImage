import { throwIfAborted } from '../../abort.ts'
import { bitUnshuffle } from '../../compression/bitshuffle.ts'
import { decodeLz4Block } from '../../compression/lz4/block.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { Hdf5Filter } from './hdf5-filter-message.ts'

// Both HDF5 plugins frame raw LZ4 blocks with big-endian lengths. Bitshuffle
// additionally stores the last zero to seven untransposed elements verbatim.
export const decodeHdf5Lz4 = (
  encoded: Uint8Array,
  filter: Hdf5Filter,
  expectedBytes: number,
  elementBytes: number,
  label: string,
  signal?: AbortSignal,
): Uint8Array<ArrayBuffer> => {
  const shuffled = filter.id === 32008
  const params = filter.clientData
  if (shuffled) {
    if (params[4] !== 2 || params.length !== 5)
      throw unsupportedOperation(`${label} requires bitshuffle with LZ4 compression`)
    if (params[2] !== elementBytes || elementBytes < 1 || expectedBytes % elementBytes !== 0)
      throw invalidInput(`${label} element size disagrees with the dataset`)
  } else if (params.length > 1) throw invalidInput(`${label} has invalid block parameters`)
  if (encoded.length < 12) throw invalidInput(`${label} header is truncated`)
  const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength)
  if (view.getBigUint64(0) !== BigInt(expectedBytes))
    throw invalidInput(`${label} output length disagrees with the chunk`)
  const blockBytes = view.getUint32(8)
  const groupBytes = shuffled ? 8 * elementBytes : 1
  const bodyBytes = expectedBytes - (expectedBytes % groupBytes)
  if (blockBytes === 0 || blockBytes % groupBytes !== 0)
    throw invalidInput(`${label} block size is invalid`)
  if (shuffled && params[3] !== 0 && params[3] !== blockBytes / elementBytes)
    throw invalidInput(`${label} block size disagrees with the filter parameters`)
  if (Math.ceil(bodyBytes / blockBytes) > 65_536)
    throw limitExceeded(`${label} exceeds 65536 blocks per chunk`)

  const output = new Uint8Array(expectedBytes)
  let cursor = 12
  for (let offset = 0; offset < bodyBytes; offset += blockBytes) {
    throwIfAborted(signal)
    const bytes = Math.min(bodyBytes - offset, blockBytes)
    if (cursor + 4 > encoded.length) throw invalidInput(`${label} block length is truncated`)
    const length = view.getUint32(cursor)
    cursor += 4
    if (!length || length > encoded.length - cursor)
      throw invalidInput(`${label} block extends outside the chunk`)
    const payload = encoded.subarray(cursor, cursor + length)
    cursor += length
    if (!shuffled && length === bytes) {
      output.set(payload, offset)
      continue
    }
    const raw = decodeLz4Block(payload, { expectedOutputBytes: bytes, maxOutputBytes: bytes })
    if (shuffled) bitUnshuffle(raw, elementBytes, output, offset, label)
    else output.set(raw, offset)
  }
  if (encoded.length - cursor !== expectedBytes - bodyBytes)
    throw invalidInput(`${label} has an invalid tail length`)
  output.set(encoded.subarray(cursor), bodyBytes)
  return output
}
