import { type BigIntStats, constants } from 'node:fs'
import { link, lstat, mkdir, open, opendir, realpath, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { throwIfAborted } from '../../abort.ts'
import { invalidInput, truncatedInput } from '../../errors.ts'
import { FileSource, localFiles } from '../../node-source.ts'
import { groupKey, receiptKey } from './layout.ts'
import type { OmeZarrSink, OmeZarrWriteSession } from './sink.ts'

const active = new Set<string>()
const pendingGroup = '.purejsimage-pending-group'
const component = /^(0|[1-9]\d{0,9})$/u
const chunk = /^0\/(?:0|[1-9]\d{0,9})\/(?:0|[1-9]\d{0,9})\/(?:0|[1-9]\d{0,9})\/(?:0|[1-9]\d{0,9})$/u

type Entry = Pick<BigIntStats, 'dev' | 'ino' | 'birthtimeNs'>
const identity = ({ dev, ino, birthtimeNs }: BigIntStats): Entry => ({ dev, ino, birthtimeNs })
const matches = (a: Entry, b: Entry) =>
  a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs
const hasCode = (error: unknown, code: string) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === code
const inspect = async (path: string) => {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
  }
}
const regular = (info: BigIntStats) => {
  if (!info.isFile() || info.nlink !== 1n)
    throw invalidInput('Expected an independent regular file in the OME-Zarr directory')
}

async function* entries(
  path: string,
  prefix: string,
  depth: number,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  for await (const item of await opendir(path)) {
    throwIfAborted(signal)
    const key = prefix + item.name
    if (item.isDirectory()) {
      if (depth >= 4 || (depth === 0 ? item.name !== '0' : !component.test(item.name)))
        throw invalidInput('Unexpected OME-Zarr subdirectory')
      yield* entries(join(path, item.name), `${key}/`, depth + 1, signal)
    } else {
      if (!item.isFile())
        throw invalidInput('Unexpected link or special file in OME-Zarr directory')
      yield key
    }
  }
}

function directorySession(root: string, stamp: Entry, fresh: boolean): OmeZarrWriteSession {
  let closed = false
  const owned = new Map<string, Entry>()
  const checkRoot = async () => {
    if (closed || !matches(stamp, await lstat(root, { bigint: true })))
      throw invalidInput('OME-Zarr destination changed or closed')
  }
  const locate = async (key: string, create: boolean) => {
    await checkRoot()
    if (
      key !== receiptKey &&
      key !== '.zattrs' &&
      key !== '0/.zattrs' &&
      key !== '0/.zarray' &&
      !chunk.test(key)
    )
      throw invalidInput('Invalid OME-Zarr destination key')
    const parts = key.split('/')
    let path = root
    for (const name of parts.slice(0, -1)) {
      path = join(path, name)
      let info = await inspect(path)
      if (!info) {
        if (!create) return undefined
        await mkdir(path, { mode: 0o700 })
        info = await lstat(path, { bigint: true })
        owned.set(path, identity(info))
      }
      const previous = owned.get(path)
      if (!info.isDirectory() || (previous ? !matches(previous, info) : fresh))
        throw invalidInput('OME-Zarr subdirectory changed or is a link')
    }
    return join(root, key)
  }
  const removeOwned = async (path: string, entry: Entry) => {
    try {
      await checkRoot()
      // An ancestor might have been moved or replaced by a link on failure.
      if (path !== root) {
        for (let parent = dirname(path); parent !== root; parent = dirname(parent)) {
          const expected = owned.get(parent)
          const current = await inspect(parent)
          if (!expected || !current?.isDirectory() || !matches(expected, current)) return
        }
      }
      const info = await inspect(path)
      if (!info || !matches(info, entry)) return
      if (info.isDirectory()) await rmdir(path)
      else await unlink(path)
    } catch (error) {
      if (!hasCode(error, 'ENOENT') && !hasCode(error, 'ENOTEMPTY') && !hasCode(error, 'EEXIST'))
        throw error
    }
  }
  const close = () => {
    closed = true
    active.delete(root)
  }
  return {
    async *keys(signal) {
      await checkRoot()
      for await (const key of entries(root, '', 0, signal)) {
        // A stopped publisher can leave its private group staging file.
        // Validate it on the open handle before linking it on resume.
        if (!fresh && key === pendingGroup) continue
        yield key
      }
    },
    async resolve(key, signal) {
      throwIfAborted(signal)
      const path = await locate(key, false)
      if (!path) return undefined
      const info = await inspect(path)
      if (!info) return undefined
      regular(info)
      const written = owned.get(path)
      const source = await FileSource.open(path, signal ? { signal } : {})
      const opened = localFiles.get(source)
      if (
        !opened ||
        info.dev !== opened.dev ||
        info.ino !== opened.ino ||
        (written && !matches(written, info))
      )
        throw invalidInput('OME-Zarr file changed while opening')
      return { id: key, source }
    },
    async put(key, bytes, prefixBytes, signal) {
      throwIfAborted(signal)
      const path = await locate(key, true)
      if (!path) throw invalidInput('Missing OME-Zarr destination')
      if (
        prefixBytes !== undefined &&
        (fresh ||
          !Number.isSafeInteger(prefixBytes) ||
          prefixBytes < 0 ||
          prefixBytes >= bytes.length)
      )
        throw invalidInput('Invalid OME-Zarr repair prefix')
      const flags =
        prefixBytes === undefined
          ? 'wx'
          : constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK
      const handle = await open(path, flags, 0o600)
      try {
        const opened = await handle.stat({ bigint: true })
        regular(opened)
        if (prefixBytes === undefined) owned.set(path, identity(opened))
        else {
          // Never truncate or replace a path. Recheck the prefix on the
          // very handle that will append the missing suffix.
          if (opened.size !== BigInt(prefixBytes))
            throw invalidInput('OME-Zarr partial file changed')
          const page = new Uint8Array(Math.min(prefixBytes, 65_536))
          for (let pos = 0; pos < prefixBytes; ) {
            throwIfAborted(signal)
            const { bytesRead } = await handle.read(
              page,
              0,
              Math.min(prefixBytes - pos, page.length),
              pos,
            )
            if (!bytesRead) throw truncatedInput('Incomplete OME-Zarr prefix')
            for (let i = 0; i < bytesRead; i++)
              if (page[i] !== bytes[pos + i]) throw invalidInput('OME-Zarr partial file changed')
            pos += bytesRead
          }
        }
        for (let pos = prefixBytes ?? 0; pos < bytes.length; ) {
          throwIfAborted(signal)
          const { bytesWritten } = await handle.write(
            bytes,
            pos,
            Math.min(bytes.length - pos, 1_048_576),
            pos,
          )
          if (!bytesWritten) throw truncatedInput('Incomplete OME-Zarr write')
          pos += bytesWritten
        }
        await handle.sync()
      } finally {
        await handle.close()
      }
    },
    async publish(group, signal) {
      await checkRoot()
      throwIfAborted(signal)
      const path = join(root, pendingGroup)
      const prior = fresh ? undefined : await inspect(path)
      if (prior) regular(prior)
      const flags = prior ? constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK : 'wx+'
      const handle = await open(path, flags, 0o600)
      let pending: Entry
      try {
        const info = await handle.stat({ bigint: true })
        regular(info)
        pending = identity(info)
        if (!prior) owned.set(path, pending)
        if ((prior && !matches(prior, info)) || info.size > BigInt(group.length))
          throw invalidInput('Invalid OME-Zarr group staging file')
        const copy = new Uint8Array(group.length)
        const length = Number(info.size)
        if (length > 0) {
          const prefix = await handle.read(copy, 0, length, 0)
          if (
            prefix.bytesRead !== length ||
            !copy.subarray(0, length).every((v, i) => v === group[i])
          )
            throw invalidInput('Invalid OME-Zarr group staging prefix')
        }
        if (length < group.length) await handle.write(group, length, group.length - length, length)
        await handle.sync()
        const { bytesRead } = await handle.read(copy, 0, copy.length, 0)
        if (bytesRead !== copy.length || !group.every((v, i) => v === copy[i]))
          throw invalidInput('Failed to verify OME-Zarr group')
      } finally {
        await handle.close()
      }
      await checkRoot()
      if (!matches(pending, await lstat(path, { bigint: true })))
        throw invalidInput('OME-Zarr commit file changed')
      throwIfAborted(signal)
      // link is the exclusive commit point. A rename could replace user data.
      await link(path, join(root, groupKey))
      // A failure to unlink the staging name must never roll back a visible group.
      close()
      await unlink(path)
    },
    async abort(discard) {
      if (closed) return
      try {
        if (discard && fresh) {
          for (const [path, entry] of Array.from(owned).reverse()) await removeOwned(path, entry)
          await removeOwned(root, stamp)
        } else {
          const path = join(root, pendingGroup)
          const pending = owned.get(path)
          if (pending) await removeOwned(path, pending)
        }
      } finally {
        close()
      }
    },
  }
}

/** An explicit local output directory on a filesystem supporting hard links. */
export function createOmeZarrDirectorySink(path: string): OmeZarrSink {
  if (typeof path !== 'string' || !path.trim())
    throw invalidInput('Expected an OME-Zarr directory path')
  const absolute = resolve(path)
  return {
    async begin(mode, signal) {
      throwIfAborted(signal)
      const root = join(await realpath(dirname(absolute)), basename(absolute))
      if (active.has(root)) throw invalidInput('OME-Zarr destination is busy')
      active.add(root)
      try {
        if (mode === 'create') await mkdir(root, { mode: 0o700 })
        const directory = await lstat(root, { bigint: true })
        if (!directory.isDirectory()) throw invalidInput('Expected a directory without links')
        if (mode === 'resume' && (await inspect(join(root, groupKey))))
          throw invalidInput('OME-Zarr group already complete')
        return directorySession(root, identity(directory), mode === 'create')
      } catch (error) {
        active.delete(root)
        if (hasCode(error, 'EEXIST')) throw invalidInput('OME-Zarr destination already exists')
        throw error
      }
    },
  }
}
