import type { AbortOptions } from '../../abort.ts'
import { throwIfAborted } from '../../abort.ts'
import { inflateWebPng } from '../../codecs/png-inflate.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { type ImageSource, MemorySource, readExactly } from '../../source.ts'
import { viewOf } from '../readers/microscopy-shared.ts'

const matrix = 14
const compressed = 15
const memberLimit = 64 * 1024 * 1024
const prefixLimit = 8192

export const isMat5 = (prefix: Uint8Array) =>
  new TextDecoder().decode(prefix.subarray(0, 19)) === 'MATLAB 5.0 MAT-file'

export const mat5Order = async (source: ImageSource, options: AbortOptions) => {
  throwIfAborted(options.signal)
  if (source.size < 128) return undefined
  const data = await readExactly(source, 0, 128, options)
  if (!isMat5(data)) return undefined
  const little = data[126] === 73 && data[127] === 77
  if (!little && !(data[126] === 77 && data[127] === 73)) return undefined
  return viewOf(data).getUint16(124, little) === 0x100 ? little : undefined
}

interface Element {
  readonly type: number
  readonly offset: number
  readonly length: number
  readonly next: number
}

const element = async (
  source: ImageSource,
  pos: number,
  end: number,
  little: boolean,
  options: AbortOptions,
): Promise<Element> => {
  if (pos + 8 > end) throw invalidInput('Truncated MAT element tag')
  const tag = viewOf(await readExactly(source, pos, 8, options))
  const word = tag.getUint32(0, little)
  const type = word & 65535
  const small = word >>> 16
  if (small > 4) throw invalidInput('Invalid MAT small element length')
  const offset = pos + (small ? 4 : 8)
  const length = small || tag.getUint32(4, little)
  // zlib members are consecutive and lack the usual 64-bit padding.
  const next = small ? pos + 8 : offset + (type === compressed ? length : Math.ceil(length / 8) * 8)
  if (next > end) throw invalidInput('MAT element exceeds its container')
  return { type, offset, length, next }
}

// Each miCOMPRESSED contains one miMATRIX. A bounded prefix is enough to
// read its flags, dimensions, name and data tag. Inflate just the selected
// member in full when a user requests its samples.
const inflate = async (
  source: ImageSource,
  item: Element,
  options: AbortOptions,
  exact?: number,
) => {
  if (typeof DecompressionStream !== 'function')
    throw unsupportedOperation('Compressed MAT arrays require DecompressionStream')
  if (item.length > memberLimit || (exact !== undefined && exact > memberLimit))
    throw limitExceeded('MAT zlib member exceeds 64 MiB')
  async function* chunks() {
    for (let pos = 0; pos < item.length; pos += 8192) {
      throwIfAborted(options.signal)
      const bytes = await readExactly(
        source,
        item.offset + pos,
        Math.min(8192, item.length - pos),
        options,
      )
      yield Uint8Array.from(bytes)
    }
  }
  const output = new Uint8Array(exact ?? prefixLimit)
  let written = 0
  try {
    for await (const chunk of inflateWebPng(chunks(), exact ?? memberLimit)) {
      throwIfAborted(options.signal)
      const n = Math.min(chunk.length, output.length - written)
      output.set(chunk.subarray(0, n), written)
      written += n
      if (exact === undefined && written === prefixLimit) break
    }
  } catch (error) {
    throwIfAborted(options.signal)
    if (error instanceof ImageError && error.code === 'LIMIT_EXCEEDED')
      throw limitExceeded('MAT zlib output exceeds its matrix size')
    throw invalidInput('Invalid MAT zlib member')
  }
  throwIfAborted(options.signal)
  if (exact !== undefined && written !== exact) throw invalidInput('Truncated MAT zlib output')
  return new MemorySource(output.subarray(0, written))
}

const classes: readonly RasterSampleType[] = [
  'float64',
  'float32',
  'int8',
  'uint8',
  'int16',
  'uint16',
  'int32',
  'uint32',
  'int64',
  'uint64',
]
const storageTypes = new Map<number, RasterSampleType>([
  [1, 'int8'],
  [2, 'uint8'],
  [3, 'int16'],
  [4, 'uint16'],
  [5, 'int32'],
  [6, 'uint32'],
  [7, 'float32'],
  [9, 'float64'],
  [12, 'int64'],
  [13, 'uint64'],
])

const readMatrix = async (
  source: ImageSource,
  item: Element,
  little: boolean,
  options: AbortOptions,
) => {
  const end = item.offset + item.length
  const tag = (pos: number) => element(source, pos, end, little, options)
  const bytes = (part: Element) => readExactly(source, part.offset, part.length, options)
  const flags = await tag(item.offset)
  if (flags.type !== 6 || flags.length !== 8) throw invalidInput('Invalid MAT array flags')
  const word = viewOf(await bytes(flags)).getUint32(0, little)
  const sampleType = classes[(word & 255) - 6]
  // Sparse, structured, character, cell, logical and complex variables are
  // not dense real numeric arrays. Skip their payloads at the matrix boundary.
  if (!sampleType || (word & 0xa00) !== 0) return
  const shape = await tag(flags.next)
  if (shape.type !== 5 || shape.length < 8 || shape.length % 4 !== 0)
    throw invalidInput('Invalid MAT array dimensions')
  if (shape.length > 128) throw limitExceeded('MAT arrays support up to 32 dimensions')
  const dims = viewOf(await bytes(shape))
  const lengths: number[] = []
  let count = 1
  for (let i = 0; i < shape.length; i += 4) {
    const size = dims.getInt32(i, little)
    if (size < 0) throw invalidInput('Negative MAT dimension')
    lengths.push(size)
    count *= size
  }
  if (!count) return
  if (!Number.isSafeInteger(count)) throw limitExceeded('MAT element count exceeds safe integers')
  const label = await tag(shape.next)
  if (label.type !== 1 || !label.length || label.length > 4096)
    throw invalidInput('Invalid MAT variable name')
  const name = new TextDecoder().decode(await bytes(label))
  if (!name.trim() || name.includes('\0') || name.includes('\ufffd'))
    throw invalidInput('Invalid MAT variable name')
  const real = await tag(label.next)
  const storage = storageTypes.get(real.type)
  if (!storage) throw unsupportedOperation('Unsupported MAT numeric storage')
  if (real.next !== end || real.length !== count * rasterSampleBytes(storage))
    throw invalidInput('MAT real data does not match the matrix dimensions')
  // MATLAB often stores integral double arrays in a smaller integer type.
  if (storage !== sampleType && !(sampleType === 'float64' && rasterSampleBytes(storage) <= 4))
    throw unsupportedOperation('Unsupported MAT storage and array class combination')
  return { name, lengths, sampleType, storage, offset: real.offset }
}

export interface Mat5Variable {
  readonly name: string
  readonly lengths: readonly number[]
  readonly sampleType: RasterSampleType
  readonly storage: RasterSampleType
  readonly offset: number
  readonly compressed: boolean
  pixels(options: AbortOptions): Promise<ImageSource>
}

export const mat5Variables = async function* (
  source: ImageSource,
  little: boolean,
  options: AbortOptions,
): AsyncGenerator<Mat5Variable> {
  let pos = 128
  let count = 0
  while (pos < source.size) {
    throwIfAborted(options.signal)
    if (++count > 16384) throw limitExceeded('Too many MAT elements')
    const item = await element(source, pos, source.size, little, options)
    pos = item.next
    if (item.type === matrix) {
      const variable = await readMatrix(source, item, little, options)
      if (variable) yield { ...variable, compressed: false, pixels: async () => source }
    } else if (item.type === compressed) {
      const prefix = await inflate(source, item, options)
      const inner = await element(prefix, 0, Number.MAX_SAFE_INTEGER, little, options)
      if (inner.next > memberLimit) throw limitExceeded('MAT zlib member exceeds 64 MiB')
      if (inner.type !== matrix || inner.offset !== 8)
        throw invalidInput('Expected a matrix in MAT zlib member')
      if (prefix.size !== Math.min(prefixLimit, inner.next))
        throw invalidInput('MAT zlib matrix size mismatch')
      const variable = await readMatrix(prefix, inner, little, options)
      if (variable)
        yield {
          ...variable,
          compressed: true,
          pixels: (readOptions: AbortOptions) => inflate(source, item, readOptions, inner.next),
        }
    } else throw unsupportedOperation('Expected a MAT matrix or compressed element')
  }
}
