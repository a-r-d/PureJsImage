import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { indexAxis, viewOf } from './microscopy-shared.ts'

export const semperReaderDescriptor = instrument('semper', 'SEMPER UNF', ['unf'])
const types = ['int8', 'int16', 'float32', 'float32', 'int32'] as const
const signature = (b: Uint8Array) =>
  b.length >= 20 && viewOf(b).getUint32(0, true) === 12 && viewOf(b).getUint32(16, true) === 12
export const semperReader = arrayReader(semperReaderDescriptor, signature, (bytes) => {
  const view = viewOf(bytes)
  const word = (offset: number) => view.getUint16(offset, true)
  const width = word(4),
    height = word(6),
    depth = word(8),
    form = word(12),
    flags = word(14)
  const type = types[form]
  const pixelBytes = [1, 2, 4, 8, 4][form]
  if (!type || !pixelBytes || flags < 20000 || flags >= 22000)
    throw unsupportedOperation('Unsupported SEMPER form or header')
  const pixels = sampleCount(width, height, depth)
  let offset = 20
  function record(length: number) {
    const start = offset + 4
    if (
      start + length + 4 > bytes.length ||
      view.getUint32(offset, true) !== length ||
      view.getUint32(start + length, true) !== length
    )
      throw invalidInput('Inconsistent SEMPER record length')
    offset = start + length + 4
    return bytes.subarray(start, start + length)
  }
  if (flags % 1000) record(flags % 1000)
  if (flags >= 21000) {
    const label = record(512)
    if (new TextDecoder('utf-16le').decode(label.subarray(0, 12)) !== 'Semper')
      throw invalidInput('Invalid SEMPER label')
  }
  const row = width * pixelBytes
  if (bytes.length - offset !== (row + 8) * height * depth)
    throw invalidInput('SEMPER payload size mismatch')
  const data = new Uint8Array(pixels * pixelBytes)
  for (let i = 0; i < height * depth; i++) data.set(record(row), i * row)
  // Use the RosettaSciIO logical labels for the squeezed array. It
  // labels the outermost dimension X, including layers in a volume.
  const axes =
    depth > 1
      ? [
          indexAxis('z', width, 'space'),
          indexAxis('y', height, 'space'),
          indexAxis('x', depth, 'space'),
        ]
      : height === 1
        ? [indexAxis('x', width)]
        : [indexAxis('y', width, 'space'), indexAxis('x', height, 'space')]
  return {
    axes,
    data,
    type,
    littleEndian: true,
    ...(form === 3
      ? {
          components: [
            { id: 'real', kind: 'scalar' },
            { id: 'imaginary', kind: 'scalar' },
          ],
        }
      : {}),
  }
})
