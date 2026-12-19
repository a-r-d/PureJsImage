import { type BigIntStats, constants } from 'node:fs'
import { lstat, mkdir, open, opendir, rmdir, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, truncatedInput } from '../../errors.ts'
import {
  bundleNames,
  fileLimit,
  type MeasurementFiles,
  openMeasurementBundle,
  parseMeasurementJson,
  requireFile,
  sameBytes,
} from './bundle.ts'
import { maxJobBytes } from './request.ts'

function sameFile(left: BigIntStats, right: BigIntStats) {
  return left.dev === right.dev && left.ino === right.ino
}

async function readBounded(path: string, limit: number, options: AbortOptions) {
  throwIfAborted(options.signal)
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const handle = await open(path, flags).catch((error: unknown) => {
    if (hasCode(error, 'ELOOP'))
      throw invalidInput('Expected a regular file without symbolic links')
    throw error
  })
  try {
    const opened = await handle.stat({ bigint: true })
    // Check the handle we will read. Also reject links on systems without O_NOFOLLOW.
    const entry = await lstat(path, { bigint: true })
    if (!opened.isFile() || !entry.isFile() || !sameFile(entry, opened))
      throw invalidInput('Measurement file changed while opening')
    if (opened.size > BigInt(limit)) throw limitExceeded('Measurement file exceeds its byte budget')
    const data = new Uint8Array(Number(opened.size))
    for (let p = 0; p < data.length; ) {
      throwIfAborted(options.signal)
      const { bytesRead } = await handle.read(data, p, Math.min(1024 * 1024, data.length - p), p)
      if (!bytesRead) throw truncatedInput('Incomplete measurement file')
      p += bytesRead
    }
    const after = await handle.stat({ bigint: true })
    if (
      after.size !== opened.size ||
      after.mtimeNs !== opened.mtimeNs ||
      !sameFile(after, await lstat(path, { bigint: true }))
    )
      throw invalidInput('Measurement file changed while reading')
    throwIfAborted(options.signal)
    return data
  } finally {
    await handle.close()
  }
}

export async function readJobJson(path: string, options: AbortOptions) {
  return parseMeasurementJson(await readBounded(path, maxJobBytes, options))
}

export async function readMeasurementDirectory(
  path: string,
  options: AbortOptions = {},
): Promise<MeasurementFiles> {
  throwIfAborted(options.signal)
  const directory = await lstat(path, { bigint: true })
  if (!directory.isDirectory()) throw invalidInput('Expected a measurement directory')
  const names = new Set<string>()
  for await (const entry of await opendir(path)) {
    throwIfAborted(options.signal)
    if (!entry.isFile() || !bundleNames.includes(entry.name) || names.has(entry.name))
      throw invalidInput('Unexpected measurement directory entry')
    names.add(entry.name)
  }
  const files = new Map<string, Uint8Array>()
  for (const name of [...bundleNames].reverse()) {
    if ((name === 'samples.npy' || name === 'classes.npy') && !names.has(name)) continue
    if (!names.has(name)) throw invalidInput(`Incomplete measurement. Missing ${name}`)
    files.set(name, await readBounded(join(path, name), fileLimit(name), options))
  }
  if (!sameFile(directory, await lstat(path, { bigint: true })))
    throw invalidInput('Measurement directory changed')
  return files
}

export interface WriteMeasurementOptions extends AbortOptions {
  /** Called after writing each payload, before readback and completion. */
  readonly onFile?: (name: string) => void | Promise<void>
}

function hasCode(error: unknown, code: string) {
  return error !== null && typeof error === 'object' && 'code' in error && error.code === code
}

async function cleanup(path: string, directory: BigIntStats, created: Map<string, BigIntStats>) {
  // Never recurse through a directory supplied by a caller. Preserve unrelated
  // entries, including a replacement of a file this attempt originally wrote.
  for (const [file, written] of Array.from(created).reverse()) {
    try {
      if (!sameFile(directory, await lstat(path, { bigint: true }))) return
      if (sameFile(written, await lstat(file, { bigint: true }))) await unlink(file)
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error
    }
  }
  try {
    if (sameFile(directory, await lstat(path, { bigint: true }))) await rmdir(path)
  } catch (error) {
    if (!hasCode(error, 'ENOENT') && !hasCode(error, 'ENOTEMPTY') && !hasCode(error, 'EEXIST'))
      throw error
  }
}

/** Create a fresh directory exclusively. The marker is written only after
 * verifying every payload on disk. A crash without it leaves an invalid bundle. */
export async function writeMeasurementDirectory(
  path: string,
  input: MeasurementFiles,
  options: WriteMeasurementOptions = {},
): Promise<void> {
  const { files } = await openMeasurementBundle(input, options)
  throwIfAborted(options.signal)
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    if (hasCode(error, 'EEXIST')) throw invalidInput('Measurement destination already exists')
    throw error
  }
  const directory = await lstat(path, { bigint: true })
  const created = new Map<string, BigIntStats>()
  try {
    for (const name of bundleNames) {
      if (!files.has(name)) continue
      throwIfAborted(options.signal)
      if (!directory.isDirectory() || !sameFile(directory, await lstat(path, { bigint: true })))
        throw invalidInput('Measurement destination changed')
      if (name === 'complete.json') {
        for await (const entry of await opendir(path)) {
          if (!entry.isFile() || !created.has(join(path, entry.name)))
            throw invalidInput('Unexpected measurement directory entry')
        }
        for (const [payload, written] of created) {
          const key = basename(payload)
          if (
            !sameFile(written, await lstat(payload, { bigint: true })) ||
            !sameBytes(requireFile(files, key), await readBounded(payload, fileLimit(key), options))
          )
            throw invalidInput('Measurement file readback failed')
        }
        throwIfAborted(options.signal)
      }
      const file = join(path, name)
      const data = requireFile(files, name)
      const handle = await open(file, 'wx', 0o600)
      try {
        created.set(file, await handle.stat({ bigint: true }))
        await handle.writeFile(data, options.signal ? { signal: options.signal } : {})
        await handle.sync()
      } finally {
        await handle.close()
      }
      if (
        name === 'complete.json' &&
        !sameBytes(data, await readBounded(file, fileLimit(name), options))
      )
        throw invalidInput('Measurement file readback failed')
      if (name !== 'complete.json') await options.onFile?.(name)
    }
    throwIfAborted(options.signal)
  } catch (error) {
    await cleanup(path, directory, created)
    throwIfAborted(options.signal)
    throw error
  }
}
