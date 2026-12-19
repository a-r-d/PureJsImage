import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { type ImageSource, MemorySource, readExactly } from '../../source.ts'
import { hashImageSource } from '../../source-identity.ts'
import { groupKey, receiptKey, stackChunks } from './layout.ts'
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

export const checkPrefix = async (
  source: ImageSource,
  expected: Uint8Array,
  key: string,
  options: AbortOptions,
) => {
  if (!Number.isSafeInteger(source.size) || source.size < 0 || source.size > expected.length)
    throw invalidInput(`Invalid OME-Zarr size for ${key}`)
  for (let offset = 0; offset < source.size; offset += 65_536) {
    throwIfAborted(options.signal)
    const bytes = await readExactly(source, offset, Math.min(source.size - offset, 65_536), options)
    throwIfAborted(options.signal)
    if (!bytes.every((value, index) => value === expected[offset + index]))
      throw invalidInput(`OME-Zarr content mismatch for ${key}`)
  }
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
  await checkPrefix(file.source, expected, key, options)
}

/** Check all completed chunks before allowing a resume to change any file. */
export async function resumeChunks(
  store: OmeZarrWriteSession,
  plan: OmeZarrStackPlan,
  table: Uint8Array,
  options: AbortOptions,
) {
  // Zero means absent. A short file is eligible only for verified suffix repair.
  const state = new Uint8Array(plan.chunkCount)
  for (const { key, index } of stackChunks(plan)) {
    throwIfAborted(options.signal)
    const file = await store.resolve(key, options.signal)
    if (!file) continue
    if (file.source.size > plan.chunkBytes)
      throw invalidInput(`Invalid OME-Zarr chunk size for ${key}`)
    if (file.source.size === plan.chunkBytes) {
      await checkDigest(file.source, table, index, key, options)
      state[index] = 1
    } else state[index] = 2
  }
  return state
}
