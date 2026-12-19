import { existsSync } from 'node:fs'
import {
  link,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../src/scientific/dataset.ts'
import { createScientificPathContext } from '../src/scientific/node.ts'
import {
  type OmeZarrSink,
  type OmeZarrWriteOptions,
  writeOmeZarrStack,
} from '../src/scientific/ome-zarr/index.ts'
import { createOmeZarrDirectorySink } from '../src/scientific/ome-zarr/node.ts'
import { omeZarrReader } from '../src/scientific/readers/ome-zarr.ts'
import { nativeStack } from './helpers/ome-zarr-native.ts'

let root: string
let target: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'pji-ome-stack-'))
  target = join(root, 'stack')
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
const conversion = { tileWidth: 2, tileHeight: 2 }
const pathOf = (key: string) => join(target, key)
const firstKey = '0/0/0/0/0'
const secondKey = '0/0/0/0/1'
const finalKey = '0/1/1/1/1'

function source() {
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    sampleType: 'uint16',
    axes: [
      {
        id: 'x',
        kind: 'space',
        unit: 'nm',
        length: 3,
        coordinates: { type: 'linear', origin: 5, step: 2 },
      },
      {
        id: 'z',
        kind: 'space',
        unit: 'nm',
        length: 2,
        coordinates: { type: 'linear', origin: 6, step: -4 },
      },
      {
        id: 'channel',
        kind: 'channel',
        length: 2,
        coordinates: { type: 'index' },
        entries: [
          { name: 'A', color: 0 },
          { name: 'B', color: 0xabcdef },
        ],
      },
      {
        id: 'y',
        kind: 'space',
        unit: 'nm',
        length: 3,
        coordinates: { type: 'linear', origin: -7, step: 3 },
      },
    ],
    components: [{ id: 'value', kind: 'scalar' }],
    capabilities: {
      regionReads: true,
      planeReads: { kind: 'any-axis-pair' },
      resolutionLevels: false,
    },
  })
  const state = { offset: 0, reads: 0, releases: 0, writing: false, largest: 0 }
  const dataset: ScientificDataset = {
    descriptor,
    async *readPlane(request) {
      if (state.writing) throw Error('Overlapping consumption')
      const { x, y, width, height, fixedIndices } = normalizeScientificPlaneReadRequest(
        descriptor,
        request,
      )
      const z = fixedIndices.find((f) => f.axisId === 'z')?.index
      const c = fixedIndices.find((f) => f.axisId === 'channel')?.index
      if (z === undefined || c === undefined) throw Error('Missing indices')
      const stride = 2 * width + 4
      const data = new Uint8Array(height * stride).fill(255)
      const view = new DataView(data.buffer)
      state.reads++
      state.largest = Math.max(state.largest, width * height)
      for (let j = 0; j < height; j++)
        for (let i = 0; i < width; i++)
          view.setUint16(
            j * stride + i * 2,
            state.offset + c * 1000 + z * 100 + (y + j) * 10 + x + i,
          )
      yield {
        x,
        y,
        width,
        height,
        stride,
        data,
        format: { sampleType: 'uint16', channels: 1, planar: false },
        release() {
          state.releases++
          data.fill(0)
        },
      }
    },
  }
  return { dataset, state }
}
function write(dataset: ScientificDataset, options: OmeZarrWriteOptions = {}) {
  return writeOmeZarrStack(dataset, createOmeZarrDirectorySink(target), { conversion, ...options })
}
async function interrupt(dataset: ScientificDataset, count = 2) {
  const controller = new AbortController()
  await expect(
    write(dataset, {
      mode: 'checkpoint',
      signal: controller.signal,
      onProgress(progress) {
        if (progress.phase === 'write' && progress.completed === count)
          controller.abort(Error('interrupted'))
      },
    }),
  ).rejects.toThrow('interrupted')
  expect(existsSync(pathOf('.zgroup'))).toBe(false)
}
async function snapshot(dir: string) {
  const result = new Map<string, Uint8Array>()
  for (const file of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) {
      const path = join(file.parentPath, file.name)
      result.set(path.slice(dir.length + 1), await readFile(path))
    }
  }
  return result
}

describe('calibrated stack writer', () => {
  it('awaits each borrowed tile, pads only edges and reopens all channel/depth pairs across seams', async () => {
    const { dataset, state } = source()
    const directory = createOmeZarrDirectorySink(target)
    const buffers = new Set<Uint8Array>()
    const sink: OmeZarrSink = {
      async begin(mode, signal) {
        const session = await directory.begin(mode, signal)
        return {
          ...session,
          async put(key, bytes, prefix, signal) {
            if (state.writing) throw Error('Overlapping writes')
            state.writing = true
            expect(state.reads).toBe(state.releases)
            if (/^0\/\d/.test(key)) buffers.add(bytes)
            await Promise.resolve()
            await session.put(key, bytes, prefix, signal)
            state.writing = false
          },
        }
      },
    }
    const result = await writeOmeZarrStack(dataset, sink, {
      conversion,
      onProgress() {
        expect(existsSync(pathOf('.zgroup'))).toBe(false)
      },
    })
    expect(result).toMatchObject({
      writtenChunks: 16,
      verifiedChunks: 16,
      reusedChunks: 0,
      sourceChunkReads: 32,
      plan: { shape: [2, 2, 3, 3], dtype: '>u2', paddedBytes: 128 },
    })
    expect(state).toMatchObject({ reads: 32, releases: 32, largest: 4 })
    expect(buffers.size).toBe(1)
    expect([...(await readFile(pathOf(firstKey)))]).toEqual([0, 100, 0, 101, 0, 110, 0, 111])
    expect([...(await readFile(pathOf(finalKey)))]).toEqual([3, 254, 0, 0, 0, 0, 0, 0])
    const all = await snapshot(target)
    expect(all.size).toBe(21)
    expect(result.outputBytes).toBe([...all.values()].reduce((sum, file) => sum + file.length, 0))
    const doc = await omeZarrReader.open(
      await createScientificPathContext(pathOf('.zgroup'), { id: 'primary' }),
    )
    try {
      const reopened = await doc.openDataset('image')
      expect(reopened.descriptor.axes.map((a) => a.id)).toEqual(['c', 'z', 'y', 'x'])
      expect(reopened.descriptor.axes[0]?.entries).toMatchObject([
        { name: 'A', color: 0 },
        { name: 'B', color: 0xabcdef },
      ])
      expect(reopened.descriptor.axes[1]).toMatchObject({
        unit: 'nanometer',
        coordinates: { type: 'linear', origin: 2, step: 4 },
      })
      expect(reopened.descriptor.noDataValue).toBeUndefined()
      for (let c = 0; c < 2; c++)
        for (let z = 0; z < 2; z++) {
          const values: number[] = []
          for await (const block of reopened.readPlane({
            displayAxes: ['x', 'y'],
            fixedIndices: [
              { axisId: 'c', index: c },
              { axisId: 'z', index: z },
            ],
          })) {
            const view = new DataView(
              block.data.buffer,
              block.data.byteOffset,
              block.data.byteLength,
            )
            for (let y = 0; y < block.height; y++)
              for (let x = 0; x < block.width; x++)
                values[(block.y + y) * 3 + block.x + x] = view.getUint16(y * block.stride + 2 * x)
            block.release?.()
          }
          expect(values).toEqual(
            [0, 1, 2, 10, 11, 12, 20, 21, 22].map((n) => n + 1000 * c + 100 * (1 - z)),
          )
        }
    } finally {
      await doc.close?.()
    }
  })
  it.each(['uint16', 'float32'] as const)(
    'reopens native %s words, colors and markers after reversing Z',
    async (type) => {
      const { dataset, planes } = nativeStack(type)
      await write(dataset, { conversion: { tileWidth: 3, tileHeight: 2, fidelity: 'report' } })
      const doc = await omeZarrReader.open(
        await createScientificPathContext(pathOf('.zgroup'), { id: 'primary' }),
      )
      try {
        const reopened = await doc.openDataset('image')
        expect(reopened.descriptor.noDataValue).toBeUndefined()
        expect(reopened.descriptor.axes[0]?.entries).toMatchObject([
          { name: 'A', color: 0xffffff },
          { name: 'B', color: 255 },
          { name: 'C', color: 0xffffff },
        ])
        for (let c = 0; c < 3; c++)
          for (let z = 0; z < 2; z++) {
            const words: number[] = []
            for await (const block of reopened.readPlane({
              displayAxes: ['x', 'y'],
              fixedIndices: [
                { axisId: 'c', index: c },
                { axisId: 'z', index: z },
              ],
            })) {
              try {
                const data = new DataView(
                  block.data.buffer,
                  block.data.byteOffset,
                  block.data.byteLength,
                )
                expect(block.format.sampleType).toBe(type)
                for (let row = 0; row < block.height; row++)
                  for (let col = 0; col < block.width; col++) {
                    const start = row * block.stride
                    words[(block.y + row) * 4 + block.x + col] =
                      type === 'float32'
                        ? data.getUint32(start + col * 4)
                        : data.getUint16(start + col * 2)
                  }
              } finally {
                block.release?.()
              }
            }
            expect(words).toEqual(planes[2 * c + 1 - z])
          }
      } finally {
        await doc.close?.()
      }
      const receipt: unknown = JSON.parse(await readFile(pathOf('purejsimage.json'), 'utf8'))
      expect(receipt).toMatchObject({
        plan: {
          source: {
            noDataValue: type === 'float32' ? '-0' : 65535,
            axes: dataset.descriptor.axes,
          },
        },
      })
    },
  )
  it('cleans a cancelled fresh attempt but leaves a foreign file and a replaced chunk intact', async () => {
    const { dataset } = source()
    const control = new AbortController()
    await expect(
      write(dataset, {
        signal: control.signal,
        async onProgress({ phase, completed }) {
          if (phase !== 'write' || completed !== 2) return
          await writeFile(pathOf('user.txt'), 'unrelated')
          await rename(pathOf(firstKey), join(root, 'original'))
          await writeFile(pathOf(firstKey), 'replacement')
          control.abort(Error('cancel job'))
        },
      }),
    ).rejects.toThrow('cancel job')
    expect(await readFile(pathOf('user.txt'), 'utf8')).toBe('unrelated')
    expect(await readFile(pathOf(firstKey), 'utf8')).toBe('replacement')
    expect(existsSync(pathOf(secondKey))).toBe(false)
    expect(existsSync(pathOf('.zgroup'))).toBe(false)
  })
  it('removes a failed attempt and stops when source samples change after identification', async () => {
    const { dataset, state } = source()
    await expect(
      write(dataset, {
        onProgress({ phase, completed, total }) {
          if (phase === 'identify' && completed === total) state.offset++
        },
      }),
    ).rejects.toThrow(/digest mismatch for source/)
    expect(existsSync(target)).toBe(false)
    expect(state.releases).toBe(17)
  })
  it('keeps the preflight source when the caller reuses a dataset object during open', async () => {
    const original = source()
    const alternate = source()
    alternate.state.offset = 1000
    const shared = { ...original.dataset }
    const pending = write(shared)
    shared.descriptor = normalizeScientificDatasetDescriptor({
      ...alternate.dataset.descriptor,
      sampleType: 'int16',
    })
    shared.readPlane = async function* (request) {
      for await (const block of alternate.dataset.readPlane(request)) {
        yield { ...block, format: { ...block.format, sampleType: 'int16' } }
      }
    }
    const output = await pending
    expect(output.plan.sampleType).toBe('uint16')
    expect((await readFile(pathOf(firstKey))).readUInt16BE(0)).toBe(100)
    expect(original.state.reads).toBe(32)
    expect(alternate.state.reads).toBe(0)
  })
  it.each(['purejsimage.json', '.zattrs', '0/.zattrs', '0/.zarray'])(
    'keeps an independent verification copy if a sink damages %s before storing it',
    async (name) => {
      const directory = createOmeZarrDirectorySink(target)
      const sink: OmeZarrSink = {
        async begin(mode, signal) {
          const session = await directory.begin(mode, signal)
          return {
            ...session,
            async put(key, bytes, prefix, signal) {
              if (key === name) bytes[0] = 0
              await session.put(key, bytes, prefix, signal)
            },
          }
        },
      }
      await expect(writeOmeZarrStack(source().dataset, sink, { conversion })).rejects.toThrow(
        /mismatch/,
      )
      expect(existsSync(target)).toBe(false)
    },
  )
  it('catches corruption after a put and before final publication', async () => {
    const { dataset } = source()
    await expect(
      write(dataset, {
        async onProgress({ phase, completed, total }) {
          if (phase === 'write' && completed === total)
            await writeFile(pathOf(firstKey), new Uint8Array(8))
        },
      }),
    ).rejects.toThrow(/digest mismatch/)
    expect(existsSync(target)).toBe(false)
  })
  it('rejects unrepresentable input and pre-abort without opening a session or reading pixels', async () => {
    const { dataset, state } = source()
    const invalid = { ...dataset, descriptor: { ...dataset.descriptor, noDataValue: 0 } }
    await expect(write(invalid)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    await expect(write(dataset, { signal: AbortSignal.abort(Error('early')) })).rejects.toThrow(
      'early',
    )
    expect(state.reads).toBe(0)
    expect(existsSync(target)).toBe(false)
  })
  it('rebinds a fresh reader, repairs an interrupted chunk and matches every byte of a clean run', async () => {
    await interrupt(source().dataset, 5)
    await truncate(pathOf(secondKey), 3)
    const { dataset, state } = source()
    const result = await write(dataset, { mode: 'resume' })
    expect(result).toMatchObject({
      reusedChunks: 4,
      writtenChunks: 12,
      repairedChunks: 1,
      verifiedChunks: 16,
      sourceChunkReads: 28,
    })
    expect(state.reads).toBe(28)
    const clean = join(root, 'clean')
    const cleanResult = await writeOmeZarrStack(
      source().dataset,
      createOmeZarrDirectorySink(clean),
      { conversion },
    )
    expect(result.chunkTableSha256).toBe(cleanResult.chunkTableSha256)
    expect(await snapshot(target)).toEqual(await snapshot(clean))
    await expect(write(dataset, { mode: 'resume' })).rejects.toThrow(/already complete/)
    await expect(write(dataset)).rejects.toThrow(/already exists/)
  })
  it('resumes a stopped publication without rewriting the verified data', async () => {
    const { dataset } = source()
    const directory = createOmeZarrDirectorySink(target)
    const staging = pathOf('.purejsimage-pending-group')
    const sink: OmeZarrSink = {
      async begin(mode, signal) {
        const session = await directory.begin(mode, signal)
        return {
          ...session,
          async publish(group) {
            await writeFile(staging, group.subarray(0, 4))
            throw Error('lost power before publication')
          },
        }
      },
    }
    await expect(
      writeOmeZarrStack(dataset, sink, { conversion, mode: 'checkpoint' }),
    ).rejects.toThrow(/lost power/)
    expect(existsSync(pathOf('.zgroup'))).toBe(false)
    const prefix = await readFile(staging)
    await writeFile(staging, 'user')
    await expect(write(dataset, { mode: 'resume' })).rejects.toThrow(/staging prefix/)
    expect(await readFile(staging, 'utf8')).toBe('user')
    await writeFile(staging, prefix)
    const result = await write(dataset, { mode: 'resume' })
    expect(result).toMatchObject({
      verifiedChunks: 16,
      reusedChunks: 16,
      writtenChunks: 0,
      sourceChunkReads: 16,
    })
    expect(existsSync(staging)).toBe(false)
    expect(await readFile(pathOf('.zgroup'), 'utf8')).toBe('{"zarr_format":2}')
  })
  it('recovers a torn put and refuses simultaneous access to the same output', async () => {
    const { dataset } = source()
    const directory = createOmeZarrDirectorySink(target)
    const sink: OmeZarrSink = {
      async begin(mode, signal) {
        const session = await directory.begin(mode, signal)
        await expect(directory.begin('resume')).rejects.toThrow(/busy/)
        return {
          ...session,
          async put(key, bytes, prefix, signal) {
            if (key !== secondKey) return session.put(key, bytes, prefix, signal)
            await session.put(key, bytes.subarray(0, 1), prefix, signal)
            throw Error('disk full')
          },
        }
      },
    }
    await expect(
      writeOmeZarrStack(dataset, sink, { conversion, mode: 'checkpoint' }),
    ).rejects.toThrow(/disk full/)
    expect(existsSync(pathOf('.zgroup'))).toBe(false)
    expect((await readFile(pathOf(secondKey))).length).toBe(1)
    expect(await write(dataset, { mode: 'resume' })).toMatchObject({
      verifiedChunks: 16,
      reusedChunks: 1,
      repairedChunks: 1,
      writtenChunks: 15,
    })
  })
  it('checks the source, tile plan, calibration and writer schema before changing a checkpoint', async () => {
    const { dataset, state } = source()
    await interrupt(dataset)
    const before = await snapshot(target)
    state.offset++
    await expect(write(dataset, { mode: 'resume' })).rejects.toThrow(/purejsimage.json/)
    state.offset = 0
    await expect(write(dataset, { mode: 'resume', conversion: { tileWidth: 1 } })).rejects.toThrow(
      /purejsimage.json/,
    )
    const axes = dataset.descriptor.axes.map((a) => (a.id === 'x' ? { ...a, unit: 'm' } : a))
    const descriptor = normalizeScientificDatasetDescriptor({ ...dataset.descriptor, axes })
    await expect(write({ ...dataset, descriptor }, { mode: 'resume' })).rejects.toThrow(
      /purejsimage.json/,
    )
    expect(await snapshot(target)).toEqual(before)
    const receipt = pathOf('purejsimage.json')
    const original = await readFile(receipt, 'utf8')
    for (const changed of [
      original.replace('"schemaVersion":1', '"schemaVersion":2'),
      original.replace('czyx-v1', 'czyx-v2'),
    ]) {
      expect(changed).not.toBe(original)
      await writeFile(receipt, changed)
      await expect(write(dataset, { mode: 'resume' })).rejects.toThrow(/purejsimage.json/)
    }
    expect(existsSync(pathOf('.zgroup'))).toBe(false)
  })
  it.each([secondKey, '.zattrs', '0/.zattrs', '0/.zarray', '.purejsimage-pending-group'])(
    'refuses a conflicting %s before filling an earlier gap',
    async (key) => {
      const { dataset } = source()
      await interrupt(dataset)
      await rename(pathOf(firstKey), join(root, 'old'))
      await writeFile(pathOf(key), new Uint8Array([0xff]))
      const before = await snapshot(target)
      await expect(write(dataset, { mode: 'resume' })).rejects.toThrow(/mismatch|staging prefix/)
      expect(await snapshot(target)).toEqual(before)
    },
  )
  it.each(['before rechecking', 'before appending'])(
    'preserves a replacement file with a matching prefix %s',
    async (when) => {
      const { dataset } = source()
      await interrupt(dataset)
      await truncate(pathOf(secondKey), 3)
      const prefix = await readFile(pathOf(secondKey))
      const replace = async () => {
        await rename(pathOf(secondKey), join(root, 'original'))
        await writeFile(pathOf(secondKey), prefix)
      }
      const directory = createOmeZarrDirectorySink(target)
      const sink: OmeZarrSink = {
        async begin(mode, signal) {
          const session = await directory.begin(mode, signal)
          return {
            ...session,
            async put(key, bytes, count, signal) {
              if (key === secondKey && when === 'before appending') await replace()
              await session.put(key, bytes, count, signal)
            },
          }
        },
      }
      await expect(
        writeOmeZarrStack(dataset, sink, {
          conversion,
          mode: 'resume',
          async onProgress({ phase, completed }) {
            if (phase === 'write' && completed === 1 && when === 'before rechecking')
              await replace()
          },
        }),
      ).rejects.toThrow(/changed/)
      expect(await readFile(pathOf(secondKey))).toEqual(prefix)
      expect(await readFile(join(root, 'original'))).toEqual(prefix)
      expect(existsSync(pathOf('.zgroup'))).toBe(false)
    },
  )
  it('leaves matching metadata that arrived after the scan untouched', async () => {
    const { dataset } = source()
    await interrupt(dataset)
    const path = pathOf('0/.zarray')
    await expect(
      write(dataset, {
        mode: 'resume',
        async onProgress({ phase, completed }) {
          if (phase === 'write' && completed === 1) await writeFile(path, '{')
        },
      }),
    ).rejects.toThrow(/EEXIST|changed/)
    expect(await readFile(path, 'utf8')).toBe('{')
    expect(existsSync(pathOf('.zgroup'))).toBe(false)
  })
  it('rejects a replacement for a previously checked group prefix', async () => {
    const { dataset } = source()
    await interrupt(dataset)
    const path = pathOf('.purejsimage-pending-group')
    await writeFile(path, '{')
    await expect(
      write(dataset, {
        mode: 'resume',
        async onProgress({ phase, completed }) {
          if (phase === 'write' && completed === 1) {
            await rename(path, join(root, 'old'))
            await writeFile(path, '{')
          }
        },
      }),
    ).rejects.toThrow(/staging file changed/)
    expect(await readFile(path, 'utf8')).toBe('{')
    expect(existsSync(pathOf('.zgroup'))).toBe(false)
  })
  it('refuses a checksum mismatch and a nonmatching partial chunk without overwriting either', async () => {
    const { dataset } = source()
    await interrupt(dataset)
    for (const bad of [new Uint8Array(8).fill(7), new Uint8Array(3).fill(7)]) {
      await writeFile(pathOf(firstKey), bad)
      const before = await snapshot(target)
      await expect(write(dataset, { mode: 'resume' })).rejects.toThrow(/mismatch/)
      expect(await snapshot(target)).toEqual(before)
    }
  })
  it('rejects unexpected names, symlinks, linked files and preexisting user output', async () => {
    const { dataset } = source()
    await interrupt(dataset)
    const user = join(root, 'user')
    await writeFile(user, 'hello')
    const linkName = pathOf('other')
    await symlink(user, linkName)
    await expect(write(dataset, { mode: 'resume' })).rejects.toThrow(/link/)
    await rm(linkName)
    await writeFile(linkName, 'user file')
    await expect(write(dataset, { mode: 'resume' })).rejects.toThrow(/Unexpected/)
    expect(await readFile(linkName, 'utf8')).toBe('user file')
    await rm(linkName)
    await rename(pathOf(firstKey), join(root, 'old'))
    await link(user, pathOf(firstKey))
    await expect(write(dataset, { mode: 'resume' })).rejects.toThrow(/regular file/)
    expect(await readFile(user, 'utf8')).toBe('hello')
    await expect(write(dataset)).rejects.toThrow(/already exists/)
    await expect(
      writeOmeZarrStack(dataset, createOmeZarrDirectorySink(user), { mode: 'resume' }),
    ).rejects.toThrow(/directory/)
  })
})
