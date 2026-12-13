import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { deflateBlock } from '../formats/deflate-block.ts'
import { arraySampleType, type NumericArray, nativeLittleEndian } from '../numeric-tile.ts'

export interface AsdfWriteArray {
  /** Simple top-level YAML key. */
  readonly name: string
  /** C order, fastest axis last. */
  readonly shape: readonly number[]
  /** Native dense samples in shape order. */
  readonly values: NumericArray
}

export interface AsdfWriteOptions extends AbortOptions {
  readonly arrays: readonly AsdfWriteArray[]
  readonly compression?: 'raw' | 'zlib'
  /** Cap the serialized file and individual raw blocks. Defaults to 128 MiB. */
  readonly maxOutputBytes?: number
}

/** ASDF 1.6 numeric tree, one internal binary block per array. No YAML extension tags or block index. */
export const encodeAsdf = async (options: AsdfWriteOptions): Promise<Uint8Array<ArrayBuffer>> => {
  if (!options || !Array.isArray(options.arrays) || options.arrays.length < 1)
    throw invalidInput('ASDF requires at least one array')
  const { arrays, signal, compression = 'raw', maxOutputBytes = 134217728 } = options
  throwIfAborted(signal)
  if (compression !== 'raw' && compression !== 'zlib')
    throw unsupportedOperation('ASDF writer supports raw or zlib')
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0)
    throw invalidInput('Invalid ASDF maxOutputBytes')
  if (arrays.length > 256) throw limitExceeded('ASDF writer supports at most 256 arrays')
  const limit = Math.min(0xffff_ffff, maxOutputBytes)
  const lines = [
    '#ASDF 1.0.0',
    '#ASDF_STANDARD 1.6.0',
    '%YAML 1.1',
    '%TAG ! tag:stsci.edu:asdf/',
    '--- !core/asdf-1.1.0',
  ]
  const names = new Set<string>()
  const inputs: Uint8Array[] = []
  for (const entry of arrays) {
    if (
      !entry ||
      typeof entry.name !== 'string' ||
      !/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/u.test(entry.name) ||
      /^(?:asdf_library|history|y|n|yes|no|true|false|on|off|null)$/iu.test(entry.name) ||
      names.has(entry.name)
    )
      throw invalidInput('Invalid, reserved or duplicate ASDF array name')
    names.add(entry.name)
    const { shape, values } = entry
    if (!Array.isArray(shape) || shape.length < 1 || shape.length > 8)
      throw invalidInput('ASDF requires 1 to 8 dimensions')
    let count = 1
    for (const length of shape) {
      if (!Number.isSafeInteger(length) || length < 1) throw invalidInput('Invalid ASDF dimension')
      count *= length
      if (count > 1_000_000_000) throw limitExceeded('ASDF writer exceeds one billion samples')
    }
    const datatype = arraySampleType(values)
    if ((datatype === 'float64' && !(values instanceof Float64Array)) || values.length !== count)
      throw invalidInput('ASDF requires a numeric typed array matching its shape')
    if (values.byteLength > limit) throw limitExceeded('ASDF raw block exceeds maxOutputBytes')
    lines.push(
      `${entry.name}: !core/ndarray-1.1.0`,
      `  source: ${inputs.length}`,
      `  datatype: ${datatype}`,
      `  byteorder: ${nativeLittleEndian ? 'little' : 'big'}`,
      `  shape: [${shape.join(', ')}]`,
    )
    inputs.push(new Uint8Array(values.buffer, values.byteOffset, values.byteLength))
  }
  const tree = new TextEncoder().encode(lines.concat('...', '').join('\n'))
  const headerSize = 54
  let size = tree.length + inputs.length * headerSize
  if (size > limit) throw limitExceeded('ASDF headers exceed maxOutputBytes')
  const output: { raw: number; payload: Uint8Array }[] = []
  for (const input of inputs) {
    throwIfAborted(signal)
    const raw = input.byteLength
    if (!raw) throw invalidInput('ASDF typed array was detached')
    const payload = compression === 'raw' ? input : await deflateBlock(input, limit - size, signal)
    size += payload.length
    if (size > limit) throw limitExceeded('ASDF file exceeds maxOutputBytes')
    output.push({ raw, payload })
  }
  throwIfAborted(signal)
  const file = new Uint8Array(size)
  file.set(tree)
  let start = tree.length
  for (const { raw, payload } of output) {
    const header = new DataView(file.buffer, start, headerSize)
    header.setUint32(0, 0xd3424c4b)
    header.setUint16(4, headerSize - 6)
    // Optional MD5 field stays zero to indicate no checksum.
    if (compression === 'zlib') header.setUint32(10, 0x7a6c6962)
    header.setBigUint64(14, BigInt(payload.length))
    header.setBigUint64(22, BigInt(payload.length))
    header.setBigUint64(30, BigInt(raw))
    file.set(payload, start + headerSize)
    start += headerSize + payload.length
  }
  return file
}
