import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parentPort } from 'node:worker_threads'
import { ImageError } from '../src/errors.ts'

function setting(name: string, fallback: number, min: number, max: number): number {
  const value = Number(process.env[name] ?? fallback)
  assert(Number.isSafeInteger(value) && min <= value && value <= max, `Invalid ${name}`)
  return value
}

export const release = process.env.PUREJSIMAGE_FUZZ_RELEASE === '1'
export const copies = setting('PUREJSIMAGE_FUZZ_CASES', release ? 512 : 8, 1, 10_000)
const seed = setting('PUREJSIMAGE_FUZZ_SEED', 0x5eed_2026, 0, 0xffff_ffff)
let currentCase = ''

export function startCase(label: string): void {
  currentCase = label
  parentPort?.postMessage(label)
}

export async function persistFailure(input: Uint8Array, label: string, failure: unknown) {
  const directory = process.env.PUREJSIMAGE_FUZZ_CRASH_DIR
  if (!directory) return
  await mkdir(directory, { recursive: true })
  const basename = label.replaceAll(/[^a-zA-Z0-9._-]/g, '-').slice(0, 180)
  const detail =
    failure instanceof Error
      ? { message: failure.message, name: failure.name, stack: failure.stack }
      : { value: String(failure) }
  await Promise.all([
    writeFile(join(directory, `${basename}.bin`), input),
    writeFile(join(directory, `${basename}.json`), `${JSON.stringify(detail, null, 2)}\n`),
  ])
}

export async function compareDecoded(
  input: Uint8Array,
  lane: string,
  actual: Uint8Array | string | undefined,
  expected: Uint8Array | string | undefined,
) {
  try {
    assert.deepEqual(actual, expected)
  } catch (error) {
    if (actual !== undefined && expected !== undefined) {
      await persistFailure(input, `${lane}-seed-${seed}-${currentCase}`, error)
    }
    throw error
  }
}

export async function result<T>(run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run()
  } catch (error) {
    if (!(error instanceof ImageError)) throw error
    return undefined
  }
}

function randomFor(id: string): () => number {
  let state = 0x811c_9dc5
  for (const c of id) state = Math.imul(state ^ c.charCodeAt(0), 16_777_619)
  state = (state ^ seed) >>> 0 || 0xa341_316c
  return () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return state >>> 0
  }
}

export function* directoryCopies(id: string, bytes: Uint8Array, end: number) {
  assert(Number.isSafeInteger(end) && end > 0 && end <= bytes.length)
  const next = randomFor(id)
  for (let i = 0; i < copies; i++) {
    const state = next()
    const at = state % end
    const input = new Uint8Array(bytes)
    input[at] = (bytes[at] ?? 0) ^ (1 << (state >>> 29))
    startCase(`${id} directory copy ${i + 1}`)
    yield input
  }
}

export function* damagedCopies(id: string, bytes: Uint8Array, count: number, bodyStart = 0) {
  assert(Number.isSafeInteger(bodyStart) && bodyStart >= 0 && bytes.length - bodyStart >= 8)
  const next = randomFor(id)
  for (let i = 0; i < count; i++) {
    const kind = i % 8
    const length = kind < 4 ? 1 : 2 + (next() % 7)
    // With a separate directory, sample the whole file once per eight draws on average.
    const start = bodyStart > 0 && next() % 8 !== 0 ? bodyStart : 0
    const at = start + (next() % (bytes.length - length + 1 - start))
    let input: Uint8Array
    if (kind === 6) {
      input = new Uint8Array(bytes.length + length)
      input.set(bytes.subarray(0, at))
      for (let j = 0; j < length; j++) input[at + j] = next() & 255
      input.set(bytes.subarray(at), at + length)
    } else if (kind === 7) {
      input = new Uint8Array(bytes.length - length)
      input.set(bytes.subarray(0, at))
      input.set(bytes.subarray(at + length), at)
    } else {
      input = new Uint8Array(bytes)
      for (let j = 0; j < length; j++) {
        const mask = kind < 4 ? 1 << (next() >>> 29) : 1 + (next() % 255)
        input[at + j] = (bytes[at + j] ?? 0) ^ mask
      }
    }
    startCase(`${id} copy ${i + 1}`)
    yield { at, input }
  }
}
