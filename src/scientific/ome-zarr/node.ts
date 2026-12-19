import { type BigIntStats, constants } from 'node:fs'
import {
  type FileHandle,
  link,
  lstat,
  mkdir,
  open,
  opendir,
  realpath,
  rmdir,
  unlink,
} from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { throwIfAborted } from '../../abort.ts'
import { invalidInput, truncatedInput } from '../../errors.ts'
import { FileSource, localFiles } from '../../node-source.ts'
import { groupBytes, groupKey, receiptKey } from './layout.ts'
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

async function stagingLength(handle: FileHandle, group: Uint8Array, info: BigIntStats) {
  if (info.size > BigInt(group.length)) throw invalidInput('Invalid OME-Zarr group staging file')
  const length = Number(info.size)
  if (length) {
    const copy = new Uint8Array(length)
    const { bytesRead } = await handle.read(copy, 0, length, 0)
    if (bytesRead !== length || !copy.every((v, i) => v === group[i]))
      throw invalidInput('Invalid OME-Zarr group staging prefix')
  }
  return length
}

// A stopped publisher can leave a prefix of .zgroup. Check that before
// the first repair and bind the later append to this same file.
async function checkStaging(root: string) {
  const path = join(root, pendingGroup)
  const info = await inspect(path)
  if (!info) return
  regular(info)
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = await handle.stat({ bigint: true })
    regular(opened)
    if (!matches(info, opened)) throw invalidInput('OME-Zarr group staging file changed')
    await stagingLength(handle, groupBytes(), opened)
    return identity(opened)
  } finally {
    await handle.close()
  }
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

function directorySession(
  root: string,
  stamp: Entry,
  fresh: boolean,
  staged: Entry | undefined,
): OmeZarrWriteSession {
  let closed = false
  const tracked = new Map<string, Entry>()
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
        if (tracked.has(path)) throw invalidInput('OME-Zarr subdirectory changed')
        if (!create) return undefined
        await mkdir(path, { mode: 0o700 })
        info = await lstat(path, { bigint: true })
        tracked.set(path, identity(info))
      }
      const previous = tracked.get(path)
      if (!info.isDirectory() || (previous ? !matches(previous, info) : fresh))
        throw invalidInput('OME-Zarr subdirectory changed or is a link')
      if (!previous) tracked.set(path, identity(info))
    }
    return join(root, key)
  }
  const removeOwned = async (path: string, entry: Entry) => {
    try {
      await checkRoot()
      // An ancestor might have been moved or replaced by a link on failure.
      if (path !== root) {
        for (let parent = dirname(path); parent !== root; parent = dirname(parent)) {
          const expected = tracked.get(parent)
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
        if (staged && key === pendingGroup) continue
        yield key
      }
    },
    async resolve(key, signal) {
      throwIfAborted(signal)
      const path = await locate(key, false)
      if (!path) return undefined
      const info = await inspect(path)
      const previous = tracked.get(path)
      if (!info) {
        if (previous) throw invalidInput('OME-Zarr file changed')
        return undefined
      }
      regular(info)
      const source = await FileSource.open(path, signal ? { signal } : {})
      const opened = localFiles.get(source)
      if (
        !opened ||
        info.dev !== opened.dev ||
        info.ino !== opened.ino ||
        (previous && !matches(previous, info))
      )
        throw invalidInput('OME-Zarr file changed while opening')
      if (!previous && !fresh) tracked.set(path, identity(info))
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
      const prior = tracked.get(path)
      if (prefixBytes === undefined && prior) throw invalidInput('OME-Zarr file changed')
      const flags =
        prefixBytes === undefined
          ? 'wx'
          : constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK
      const handle = await open(path, flags, 0o600)
      try {
        const opened = await handle.stat({ bigint: true })
        regular(opened)
        if (prefixBytes === undefined) tracked.set(path, identity(opened))
        else {
          // Never truncate or replace a path. Recheck the prefix on the
          // very handle that will append the missing suffix.
          if (!prior || !matches(prior, opened) || opened.size !== BigInt(prefixBytes))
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
      const flags = staged ? constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK : 'wx+'
      const handle = await open(path, flags, 0o600)
      let pending: Entry
      try {
        const info = await handle.stat({ bigint: true })
        regular(info)
        pending = identity(info)
        if (!staged) tracked.set(path, pending)
        if (staged && !matches(staged, info))
          throw invalidInput('OME-Zarr group staging file changed')
        const length = await stagingLength(handle, group, info)
        if (length < group.length) await handle.write(group, length, group.length - length, length)
        await handle.sync()
        const copy = new Uint8Array(group.length)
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
          for (const [path, entry] of Array.from(tracked).reverse()) await removeOwned(path, entry)
          await removeOwned(root, stamp)
        } else {
          const path = join(root, pendingGroup)
          const pending = tracked.get(path)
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
        const staged = mode === 'resume' ? await checkStaging(root) : undefined
        return directorySession(root, identity(directory), mode === 'create', staged)
      } catch (error) {
        active.delete(root)
        if (hasCode(error, 'EEXIST')) throw invalidInput('OME-Zarr destination already exists')
        throw error
      }
    },
  }
}
