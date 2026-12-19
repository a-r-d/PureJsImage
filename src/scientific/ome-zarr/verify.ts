import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { type ImageSource, MemorySource, readExactly } from '../../source.ts'
import { hashImageSource } from '../../source-identity.ts'
import { groupKey, receiptKey } from './layout.ts'
import type { OmeZarrStackPlan } from './plan.ts'
import type { OmeZarrWriteSession } from './sink.ts'

export const digest = async (bytes: Uint8Array, options: AbortOptions) =>
  (await hashImageSource(new MemorySource(bytes), options)).digest

export const digestBytes = (hex: string, target: Uint8Array): void => {
  for (let i = 0; i < 32; i++) target[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
}

export const checkDigest = async (
  source: ImageSource,
  table: Uint8Array,
  index: number,
  key: string,
  options: AbortOptions,
) => {
  const { digest } = await hashImageSource(source, options)
  const current = new Uint8Array(32)
  digestBytes(digest, current)
  for (let i = 0; i < 32; i++) {
    if (current[i] !== table[index * 32 + i])
      throw invalidInput(`OME-Zarr digest mismatch for ${key}`)
  }
}

const chunkName = /^0\/(0|[1-9]\d*)\/(0|[1-9]\d*)\/(0|[1-9]\d*)\/(0|[1-9]\d*)$/u

export const checkNames = async (
  store: OmeZarrWriteSession,
  plan: OmeZarrStackPlan,
  stage: 'create' | 'resume' | 'complete',
  signal?: AbortSignal,
) => {
  const [channels, depth, height, width] = plan.shape
  const [, , rows, cols] = plan.chunks
  let count = 0
  const total = plan.chunkCount + 4
  for await (const key of store.keys(signal)) {
    throwIfAborted(signal)
    if (stage === 'create') throw invalidInput('OME-Zarr destination is not empty')
    if (++count > total) throw invalidInput('Unexpected extra OME-Zarr objects')
    if (key === groupKey) throw invalidInput('OME-Zarr group already complete')
    if (key === receiptKey || key === '.zattrs' || key === '0/.zarray' || key === '0/.zattrs')
      continue
    const parts = key.length <= 64 && chunkName.exec(key)
    if (
      !parts ||
      Number(parts[1]) >= channels ||
      Number(parts[2]) >= depth ||
      Number(parts[3]) * rows >= height ||
      Number(parts[4]) * cols >= width
    )
      throw invalidInput('Unexpected OME-Zarr object')
  }
  if (stage === 'complete' && count !== total) throw invalidInput('Incomplete OME-Zarr output')
}

export async function matchesPrefix(
  source: ImageSource,
  expected: Uint8Array,
  options: AbortOptions,
) {
  const length = source.size
  if (!Number.isSafeInteger(length) || length < 0 || length > expected.length) return false
  const page = 1_048_576
  for (let offset = 0; offset < length; offset += page) {
    throwIfAborted(options.signal)
    const bytes = await readExactly(source, offset, Math.min(length - offset, page), options)
    throwIfAborted(options.signal)
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] !== expected[offset + i]) return false
    }
  }
  return source.size === length
}

export async function verifyObject(
  store: OmeZarrWriteSession,
  key: string,
  expected: Uint8Array,
  options: AbortOptions,
) {
  const file = await store.resolve(key, options.signal)
  if (!file || file.source.size !== expected.length)
    throw invalidInput(`Missing or incorrect OME-Zarr object ${key}`)
  if (!(await matchesPrefix(file.source, expected, options)))
    throw invalidInput(`OME-Zarr content mismatch for ${key}`)
}
