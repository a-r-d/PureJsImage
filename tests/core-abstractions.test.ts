import * as fs from 'node:fs/promises'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  BufferPool,
  BufferSink,
  defaultImageLimits,
  FileSink,
  type ImageSource,
  MemorySource,
} from '../src/index.ts'
import { createImageSource, FileSource } from '../src/node-source.ts'
import { BufferedSource, SourceReader, withSourceSession } from '../src/source.ts'

vi.mock(import('node:fs/promises'), async (original) => {
  const module = await original()
  return { ...module, open: vi.fn(module.open) }
})

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })))
})

describe('core abstractions', () => {
  it('borrows memory inputs without copying, so caller mutations remain visible', async () => {
    const input = Uint8Array.from([1, 2, 3, 4])
    const source = new MemorySource(input)
    const output = await source.read(1, 2)

    expect([...output]).toEqual([2, 3])
    input[1] = 9
    expect(output[0]).toBe(9)
  })

  it('buffers sequential reads across source block boundaries', async () => {
    const reader = new SourceReader(new MemorySource(Uint8Array.from([1, 2, 3, 4, 5])), 0, 2)

    expect(await reader.readByte()).toBe(1)
    expect([...(await reader.read(3))]).toEqual([2, 3, 4])
    expect(await reader.readByte()).toBe(5)
  })

  it('coalesces hundreds of small source reads into bounded backing reads', async () => {
    const data = new Uint8Array(660_000)
    let backingReads = 0
    const backing: ImageSource = {
      size: data.byteLength,
      async read(offset, length) {
        backingReads += 1
        return data.subarray(offset, Math.min(data.byteLength, offset + length))
      },
    }
    const source = new BufferedSource(backing, 65_536)
    let logicalReads = 0

    for (let offset = 0; offset < data.byteLength; offset += 3_072) {
      await source.read(offset, 8)
      logicalReads += 1
    }

    expect(logicalReads).toBeGreaterThan(200)
    expect(backingReads).toBeLessThanOrEqual(11)
  })

  it('retains multiple source regions when callers alternate read cursors', async () => {
    const data = new Uint8Array(3 * 65_536)
    let backingBytes = 0
    let backingReads = 0
    const backing: ImageSource = {
      size: data.byteLength,
      async read(offset, length) {
        backingBytes += length
        backingReads += 1
        return data.subarray(offset, offset + length)
      },
    }
    const source = new BufferedSource(backing, 65_536)

    for (let iteration = 0; iteration < 100; iteration += 1) {
      for (let region = 0; region < 3; region += 1) {
        await source.read(region * 65_536 + iteration, 8)
      }
    }
    expect(await source.read(65_530, 16)).toHaveLength(16)

    expect(backingReads).toBe(3)
    expect(backingBytes).toBe(data.byteLength)
  })

  it('buffers Blob and custom sources at the common input boundary', async () => {
    const data = new Uint8Array(128)
    const custom: ImageSource = {
      size: data.byteLength,
      async read(offset, length) {
        return data.subarray(offset, offset + length)
      },
    }

    await expect(createImageSource(new Blob([data]), defaultImageLimits)).resolves.toBeInstanceOf(
      BufferedSource,
    )
    await expect(createImageSource(custom, defaultImageLimits)).resolves.toBeInstanceOf(
      BufferedSource,
    )
    await expect(createImageSource(data, defaultImageLimits)).resolves.toBeInstanceOf(MemorySource)
  })

  it('routes path inputs through the bounded source buffer', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'purejsimage-source-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'input.bin')
    await writeFile(path, new Uint8Array(128))

    await expect(createImageSource(path, defaultImageLimits)).resolves.toBeInstanceOf(
      BufferedSource,
    )
  })

  it('reuses one open file descriptor for every read in a source session', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'purejsimage-source-session-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'input.bin')
    const moved = join(directory, 'moved.bin')
    await writeFile(path, Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8))
    const source = await FileSource.open(path)

    await withSourceSession(source, async () => {
      await expect(source.read(0, 2)).resolves.toEqual(Uint8Array.of(1, 2))
      await rename(path, moved)
      await expect(source.read(6, 2)).resolves.toEqual(Uint8Array.of(7, 8))
    })
    await rename(moved, path)
    await expect(source.read(2, 2)).resolves.toEqual(Uint8Array.of(3, 4))
  })

  it('shares a single pending open across concurrent file sessions', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'purejsimage-concurrent-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'input.bin')
    await writeFile(path, Uint8Array.of(1, 2, 3))
    const source = await FileSource.open(path)
    const open = vi.mocked(fs.open).mockClear()
    const read = (offset: number) => withSourceSession(source, () => source.read(offset, 1))
    expect(await Promise.all([read(0), read(1), read(2)])).toEqual([
      Uint8Array.of(1),
      Uint8Array.of(2),
      Uint8Array.of(3),
    ])
    expect(open).toHaveBeenCalledTimes(1)
    await read(0)
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('rejects short reads if a file shrinks after opening', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'purejsimage-short-read-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'input.bin')
    await writeFile(path, Uint8Array.of(1, 2, 3, 4))
    const source = await FileSource.open(path)
    await withSourceSession(source, async () => {
      await expect(source.read(2, 8)).resolves.toEqual(Uint8Array.of(3, 4))
      await writeFile(path, Uint8Array.of(1, 2))
      await expect(source.read(1, 3)).rejects.toMatchObject({ code: 'TRUNCATED_INPUT' })
      await expect(source.read(2, 1)).rejects.toMatchObject({ code: 'TRUNCATED_INPUT' })
    })
  })

  it('reuses only configured buffer size classes', () => {
    const pool = new BufferPool({ sizeClasses: [16], maxPerClass: 1 })
    const first = pool.acquire(10)
    pool.release(first)

    expect(pool.acquire(10)).toBe(first)
    expect(pool.acquire(17).byteLength).toBe(17)
  })

  it('collects buffer chunks and prevents writes after close', async () => {
    const sink = new BufferSink()
    await sink.write(Uint8Array.of(1, 2))
    await sink.write(Uint8Array.of(3))
    await sink.close()

    expect([...sink.toBuffer()]).toEqual([1, 2, 3])
    await expect(sink.write(Uint8Array.of(4))).rejects.toThrow('closed sink')
  })

  it('writes file sink chunks and removes aborted output', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'purejsimage-sink-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'output.bin')
    const sink = new FileSink(path)
    await sink.write(Uint8Array.of(1, 2))
    await sink.write(Uint8Array.of(3))
    await sink.close()
    expect([...(await readFile(path))]).toEqual([1, 2, 3])

    const aborted = new FileSink(path)
    await aborted.write(Uint8Array.of(4))
    await aborted.abort()
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })

    const removed = new FileSink(path)
    await removed.write(Uint8Array.of(5))
    await rm(path)
    await removed.abort()
  })

  it('leaves a replacement file in place when an older write is aborted', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'purejsimage-replacement-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'output.bin')
    const replacement = join(directory, 'new.bin')
    const sink = new FileSink(path)
    await sink.write(Uint8Array.of(1))
    await writeFile(replacement, 'new output')
    await rename(replacement, path)
    await sink.abort()
    expect(await readFile(path, 'utf8')).toBe('new output')
  })
})
