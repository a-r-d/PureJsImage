import { decodeBzip2Into } from '../../compression/bzip2.ts'
import { invalidInput } from '../../errors.ts'

export const decodeAsdfBzip2 = (
  data: Uint8Array,
  output: Uint8Array,
  signal?: AbortSignal,
): void => {
  if (decodeBzip2Into(data, output, signal) !== output.length)
    throw invalidInput('Inconsistent ASDF bzip2 decoded length')
}
