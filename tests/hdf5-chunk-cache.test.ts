import { readFileSync } from 'node:fs'
import { mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createEvidenceSession,
  type ExecutionEvidenceReport,
  instrumentImageSource,
} from '../src/evidence.ts'
import { FileSource } from '../src/node-source.ts'
import { normalizeScientificDatasetDescriptor } from '../src/scientific/dataset.ts'
import { recordSpectralChunkGrid } from '../src/scientific/formats/hdf5-chunk-cache.ts'
import { Hdf5ScientificDataset } from '../src/scientific/formats/hdf5-raster.ts'
import { prepareSpectralWindows, ScientificReaderRegistry } from '../src/scientific/index.ts'
import { delmicReader } from '../src/scientific/readers/delmic.ts'
import { type Hdf5File, openHdf5File } from '../src/scientific/readers/hdf5.ts'
import { BufferedSource, type ImageSource, MemorySource } from '../src/source.ts'
import { imageSourceIdentity } from '../src/source-identity.ts'

// Independently written 2 × 3 × 4 uint16 ramp in four 1 × 3 × 2 gzip chunks.
const bytes = readFileSync('tests/fixtures/scientific-containers/signal.nxs')
const path = '/entry/data/counts'
const shape = [1, 1, 1]

async function sample(file: Hdf5File, k: number, column: number, signal?: AbortSignal) {
  const request = { start: [k, 2, column], shape }
  for await (const block of file.readDataset(path, request, signal ? { signal } : {})) {
    const value = new DataView(block.data.buffer, block.data.byteOffset).getUint16(0, true)
    block.data.fill(0xff) // A caller must never be able to change a later selection.
    return value
  }
  throw new Error('Empty HDF5 selection')
}

async function rampDataset(file: Hdf5File, budget: number) {
  const object = await file.get(path)
  if (object?.kind !== 'dataset') throw new Error('Expected a ramp dataset')
  // Apply a synthetic energy calibration to the last dimension of the ramp.
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    sampleType: 'uint16',
    components: [{ id: 'value', kind: 'scalar' }],
    axes: [
      { id: 'y', kind: 'space', length: 2, coordinates: { type: 'index' } },
      { id: 'x', kind: 'space', length: 3, coordinates: { type: 'index' } },
      {
        id: 'energy',
        kind: 'spectral',
        length: 4,
        unit: 'eV',
        coordinates: { type: 'linear', origin: 20, step: 0.5 },
      },
    ],
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'any-axis-pair' },
    },
  })
  recordSpectralChunkGrid(descriptor, object, budget)
  return new Hdf5ScientificDataset(file, [path], object.metadata.datatype, descriptor, 1024)
}

function inflations(report: ExecutionEvidenceReport) {
  return report.operations
    .filter((op) => op.operationId === 'hdf5-inflate' && op.phase === 'complete')
    .reduce((total, op) => total + op.count, 0)
}

describe('per-file HDF5 decoded chunk reuse', () => {
  it.each([
    { budget: undefined, inflates: 5, hits: 0, peak: 0, evictions: 0 },
    { budget: 11, inflates: 5, hits: 0, peak: 0, evictions: 0 },
    { budget: 12, inflates: 5, hits: 0, peak: 12, evictions: 4 },
    { budget: 24, inflates: 4, hits: 1, peak: 24, evictions: 2 },
    { budget: 36, inflates: 3, hits: 2, peak: 36, evictions: 0 },
  ])(
    'keeps exact selections with $budget bytes',
    async ({ budget, inflates, hits, peak, evictions }) => {
      const session = createEvidenceSession({ mode: 'trace' })
      const file = await openHdf5File(new MemorySource(bytes), {
        evidence: session.context,
        ...(budget ? { decodedChunkCacheBytes: budget } : {}),
      })
      // A B A C B evicts B first when there is only space for two.
      const values = []
      for (const [k, x] of [
        [0, 0],
        [0, 2],
        [0, 1],
        [1, 0],
        [0, 3],
      ] as const)
        values.push(await sample(file, k, x))
      expect(values).toEqual([8, 10, 9, 20, 11])
      file.close()
      file.close()
      const report = session.finalize()
      expect(inflations(report)).toBe(inflates)
      expect(report.physicalTransfers.cacheHits).toBe(hits)
      expect(report.physicalTransfers.cacheMisses).toBe(budget ? inflates : 0)
      expect(report.events?.filter((e) => e.type === 'cache' && e.action === 'evict')).toHaveLength(
        evictions,
      )
      expect(report.managedMemory.peakLiveBytes).toBe(peak)
      expect(report.managedMemory.currentLiveBytes).toBe(0)
      expect(report.managedMemory.stillLiveLeases).toBe(0)
    },
  )

  it.each([
    { transpose: false, budget: 12, limits: {} },
    { transpose: true, budget: 12, limits: {} },
    { transpose: true, budget: 24, limits: { maxReadBytes: 6 } },
    { transpose: true, budget: 24, limits: { maxWorkingBytes: 91 } },
  ])(
    'finishes spatial chunks within the read and output limits, transposed $transpose, cache $budget, limits $limits',
    async ({ transpose, budget, limits }) => {
      const session = createEvidenceSession()
      const file = await openHdf5File(new MemorySource(bytes), {
        decodedChunkCacheBytes: budget,
        evidence: session.context,
      })
      const values: number[] = []
      try {
        const job = prepareSpectralWindows(await rampDataset(file, budget), {
          spectralAxis: 'energy',
          unit: 'eV',
          retainSamples: true,
          limits,
          selection: {
            displayAxes: transpose ? ['y', 'x'] : ['x', 'y'],
            x: transpose ? 0 : 1,
            y: transpose ? 1 : 0,
            width: 2,
            height: 2,
            fixedIndices: [],
          },
          windows: [{ name: 'sum', from: 20, to: 21.5, reduction: 'sum' }],
        })
        expect(job.plan.maximumReadBytes).toBeLessThanOrEqual(limits.maxReadBytes ?? 1024)
        expect(job.plan.maximumWorkingBytes).toBeLessThanOrEqual(limits.maxWorkingBytes ?? 1024)
        expect(job.plan.access).toBe('chunk-aligned-planes')
        for await (const tile of job.read()) {
          try {
            expect([tile.width, tile.height]).toEqual(transpose ? [1, 2] : [2, 1])
            const base = 12 * (transpose ? tile.x : tile.y) + 4
            expect(tile.samples).toEqual(Uint16Array.from({ length: 8 }, (_, i) => base + i))
            values.push(...tile.data)
          } finally {
            tile.release()
          }
        }
      } finally {
        file.close()
      }
      expect(values).toEqual([22, 38, 70, 86])
      const report = session.finalize()
      expect(inflations(report)).toBe(4)
      expect(report.physicalTransfers.cacheHits).toBe(4)
    },
  )

  it('does not split a spatial chunk between disjoint single-channel windows', async () => {
    const session = createEvidenceSession()
    const file = await openHdf5File(new MemorySource(bytes), {
      decodedChunkCacheBytes: 24,
      evidence: session.context,
    })
    const counts: number[] = []
    try {
      const job = prepareSpectralWindows(await rampDataset(file, 24), {
        spectralAxis: 'energy',
        unit: 'eV',
        limits: { maxReadBytes: 6 },
        selection: { displayAxes: ['y', 'x'], fixedIndices: [] },
        windows: [
          { name: 'a', from: 20, to: 20, reduction: 'sum' },
          { name: 'b', from: 21, to: 21, reduction: 'sum' },
        ],
      })
      for await (const tile of job.read()) {
        try {
          expect([tile.width, tile.height]).toEqual([1, 3])
          counts.push(...tile.data)
        } finally {
          tile.release()
        }
      }
    } finally {
      file.close()
    }
    expect(counts).toEqual([0, 4, 8, 2, 6, 10, 12, 16, 20, 14, 18, 22])
    const report = session.finalize()
    expect(inflations(report)).toBe(4)
    expect(report.physicalTransfers.cacheHits).toBe(0)
    expect(report.managedMemory.stillLiveLeases).toBe(0)
  })

  it('honors limits even when every requested chunk is resident', async () => {
    const file = await openHdf5File(new MemorySource(bytes), {
      decodedChunkCacheBytes: 24,
      reads: { maxReadOperations: 1, maxOutputBlockBytes: 6 },
    })
    expect(await sample(file, 0, 1)).toBe(9)
    expect(await sample(file, 0, 2)).toBe(10)
    for (const extent of [
      [1, 1, 4],
      [1, 3, 2],
    ]) {
      await expect(
        file
          .readDataset(path, { start: [0, 0, 0], shape: extent })
          [Symbol.asyncIterator]()
          .next(),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    }
    file.close()
  })

  it('detects source changes on hits, and never reuses keys from another file', async () => {
    let id = 'first'
    const source: ImageSource = {
      size: bytes.length,
      [imageSourceIdentity]: () => ({
        kind: 'session',
        strength: 'session',
        stability: 'instance',
        size: bytes.length,
        id,
      }),
      async read(offset, length) {
        return bytes.subarray(offset, offset + length)
      },
    }
    const session = createEvidenceSession()
    const options = { decodedChunkCacheBytes: 48, evidence: session.context }
    const a = await openHdf5File(source, options)
    expect(await sample(a, 0, 1)).toBe(9)
    id = 'second'
    await expect(sample(a, 0, 1)).rejects.toThrow('identity changed')
    const b = await openHdf5File(source, options)
    expect(await sample(b, 0, 1)).toBe(9)
    a.close()
    b.close()
    expect(inflations(session.finalize())).toBe(2)
  })

  it.each(['file', 'buffered', 'instrumented'] as const)(
    'validates a cached %s selection against the opened file, even at the same size and timestamp',
    async (wrapper) => {
      const dir = await mkdtemp(join(tmpdir(), 'pji-hdf-'))
      try {
        const filename = join(dir, 'signal.nxs')
        const next = join(dir, 'next')
        for (const name of [filename, next]) {
          await writeFile(name, bytes)
          await utimes(name, 1000000, 1000000)
        }
        const evidence = createEvidenceSession({ mode: 'trace' })
        const raw = await FileSource.open(filename)
        let reads = 0
        const read = raw.read.bind(raw)
        raw.read = (at, n, options) => {
          reads++
          return read(at, n, options)
        }
        const input =
          wrapper === 'file'
            ? raw
            : wrapper === 'buffered'
              ? new BufferedSource(raw)
              : instrumentImageSource(raw, evidence.context)
        const file = await openHdf5File(input, {
          decodedChunkCacheBytes: 48,
          evidence: evidence.context,
        })
        try {
          expect(await sample(file, 0, 1)).toBe(9)
          const before = reads
          expect(await sample(file, 0, 0)).toBe(8)
          expect(reads).toBe(before)
          await rename(next, filename)
          await expect(sample(file, 0, 1)).rejects.toThrow(/file changed/)
          expect(reads).toBe(before)
          await expect(sample(file, 0, 3)).rejects.toThrow(/file changed/)
        } finally {
          file.close()
        }
        const report = evidence.finalize()
        expect(report.physicalTransfers.cacheHits).toBe(1)
        expect(report.managedMemory.stillLiveLeases).toBe(0)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
  )

  it('does not serve a second cached block after a file disappears between yields', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pji-hdf-'))
    try {
      const filename = join(dir, 'signal.nxs')
      await writeFile(filename, bytes)
      const file = await openHdf5File(await FileSource.open(filename), {
        decodedChunkCacheBytes: 24,
      })
      try {
        expect(await sample(file, 0, 1)).toBe(9)
        expect(await sample(file, 0, 3)).toBe(11)
        const blocks = file
          .readDataset(path, { start: [0, 2, 0], shape: [1, 1, 4] })
          [Symbol.asyncIterator]()
        expect(await blocks.next()).toMatchObject({ done: false, value: { shape: [1, 1, 2] } })
        await rm(filename)
        await expect(blocks.next()).rejects.toThrow('Cannot verify the opened image file')
      } finally {
        file.close()
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('checks a local file again after a suspended chunk read, before caching bytes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pji-hdf-'))
    try {
      const filename = join(dir, 'signal.nxs')
      await writeFile(filename, bytes)
      const raw = await FileSource.open(filename)
      const session = createEvidenceSession()
      const file = await openHdf5File(raw, {
        decodedChunkCacheBytes: 48,
        evidence: session.context,
      })
      try {
        await file.get(path)
        const read = raw.read.bind(raw)
        let changed = false
        raw.read = async (at, n, options) => {
          const block = await read(at, n, options)
          // The first Deflate chunk starts here, after the chunk index.
          if (at === 6728 && n === 20) {
            changed = true
            await utimes(filename, 1000000, 1000000)
          }
          return block
        }
        await expect(sample(file, 0, 1)).rejects.toThrow(/file changed/)
        expect(changed).toBe(true)
      } finally {
        file.close()
      }
      const report = session.finalize()
      expect(report.physicalTransfers.cacheHits).toBe(0)
      expect(report.managedMemory.peakLiveBytes).toBe(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('never opens a path claimed only in caller-supplied identity metadata', async () => {
    const input: ImageSource = {
      size: bytes.length,
      [imageSourceIdentity]: () => ({
        kind: 'local-file',
        strength: 'weak',
        stability: 'metadata',
        nameOrPath: 'virtual.nxs',
        lastModified: 123,
        size: bytes.length,
      }),
      async read(offset, length) {
        return bytes.subarray(offset, offset + length)
      },
    }
    const file = await openHdf5File(input, { decodedChunkCacheBytes: 48 })
    try {
      expect(await sample(file, 0, 1)).toBe(9)
      expect(await sample(file, 0, 1)).toBe(9)
    } finally {
      file.close()
    }
  })

  it('does not cache bytes from an input replaced during the read', async () => {
    let id = 'first'
    const source: ImageSource = {
      size: bytes.length,
      [imageSourceIdentity]: () => ({
        kind: 'session',
        strength: 'session',
        stability: 'instance',
        size: bytes.length,
        id,
      }),
      async read(offset, length) {
        if (offset === 6728 && length === 20) id = 'changed'
        return bytes.subarray(offset, offset + length)
      },
    }
    const session = createEvidenceSession()
    const file = await openHdf5File(source, {
      decodedChunkCacheBytes: 12,
      evidence: session.context,
    })
    await expect(sample(file, 0, 0)).rejects.toThrow('identity changed')
    file.close()
    expect(session.finalize().managedMemory.allocationCount).toBe(0)
  })

  it('releases the new lease when a trace subscriber closes the file', async () => {
    const session = createEvidenceSession({ mode: 'trace' })
    const file = await openHdf5File(new MemorySource(bytes), {
      decodedChunkCacheBytes: 12,
      evidence: session.context,
    })
    session.subscribe((event) => {
      if (event.type === 'allocation') file.close()
    })
    await expect(sample(file, 0, 0)).rejects.toThrow('closed')
    const report = session.finalize()
    expect(report.managedMemory).toMatchObject({
      allocationCount: 1,
      releaseCount: 1,
      currentLiveBytes: 0,
    })
  })

  it('never retains a failed raw read or corrupt Deflate result', async () => {
    let attempt = 0
    const source: ImageSource = {
      size: bytes.length,
      async read(offset, length) {
        // First raw range from h5py get_chunk_info(0). Metadata uses larger pages.
        if (offset === 6728 && length === 20) {
          attempt++
          if (attempt === 1) throw new Error('transient read')
          if (attempt === 2) return new Uint8Array(length)
        }
        return bytes.subarray(offset, offset + length)
      },
    }
    const session = createEvidenceSession()
    const file = await openHdf5File(source, {
      decodedChunkCacheBytes: 12,
      evidence: session.context,
    })
    await expect(sample(file, 0, 0)).rejects.toThrow('transient read')
    await expect(sample(file, 0, 0)).rejects.toThrow('stream is invalid')
    expect(await sample(file, 0, 0)).toBe(8)
    expect(await sample(file, 0, 1)).toBe(9)
    file.close()
    const report = session.finalize()
    expect(attempt).toBe(3)
    expect(inflations(report)).toBe(1)
    expect(report.managedMemory).toMatchObject({
      allocationCount: 1,
      releaseCount: 1,
      retainedCacheBytes: 0,
    })
  })

  it('serializes overlapping requests and isolates a cancelled waiter', async () => {
    const pause = deferredRead()
    const session = createEvidenceSession()
    const file = await openHdf5File(pause.source, {
      decodedChunkCacheBytes: 24,
      evidence: session.context,
    })
    const first = sample(file, 0, 0)
    await pause.started.promise
    const controller = new AbortController()
    const second = sample(file, 0, 1, controller.signal)
    const third = sample(file, 0, 1)
    await new Promise<void>((resolve) => setImmediate(resolve))
    controller.abort(new Error('no longer needed'))
    await expect(second).rejects.toThrow('no longer needed')
    pause.resume.resolve()
    expect(await Promise.all([first, third])).toEqual([8, 9])
    file.close()
    const report = session.finalize()
    expect(inflations(report)).toBe(1)
    expect(report.physicalTransfers.cacheHits).toBe(1)
  })

  it('bounds the queue and retries after the active read was cancelled', async () => {
    const pause = deferredRead()
    const session = createEvidenceSession()
    const file = await openHdf5File(pause.source, {
      decodedChunkCacheBytes: 12,
      evidence: session.context,
    })
    const controller = new AbortController()
    const first = sample(file, 0, 0, controller.signal)
    await pause.started.promise
    const followers = Array.from({ length: 31 }, () => sample(file, 0, 1))
    await new Promise<void>((resolve) => setImmediate(resolve))
    await expect(sample(file, 0, 1)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    controller.abort(new Error('cancel first'))
    await expect(first).rejects.toThrow('cancel first')
    pause.resume.resolve()
    expect(await Promise.all(followers)).toEqual(new Array(31).fill(9))
    file.close()
    const report = session.finalize()
    expect(inflations(report)).toBe(1)
    expect(report.physicalTransfers.cacheMisses).toBe(2)
    expect(report.physicalTransfers.cacheHits).toBe(30)
  })

  it('rejects queued work on close and does not recache a late result', async () => {
    const pause = deferredRead()
    const session = createEvidenceSession()
    const file = await openHdf5File(pause.source, {
      decodedChunkCacheBytes: 24,
      evidence: session.context,
    })
    expect(await sample(file, 1, 0)).toBe(20)
    const first = sample(file, 0, 0)
    await pause.started.promise
    const second = sample(file, 0, 1)
    await new Promise<void>((resolve) => setImmediate(resolve))
    file.close()
    await Promise.all([first, second].map((v) => expect(v).rejects.toThrow('closed')))
    pause.resume.resolve()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const report = session.finalize()
    expect(inflations(report)).toBe(1)
    expect(report.managedMemory).toMatchObject({
      allocationCount: 1,
      releaseCount: 1,
      retainedCacheBytes: 0,
    })
  })

  it('rejects a malformed budget before reading data', async () => {
    const source: ImageSource = {
      size: bytes.length,
      async read() {
        throw new Error('Unexpected read')
      },
    }
    for (const value of [0, -1, 1.1, NaN, Infinity, 2 ** 53]) {
      await expect(openHdf5File(source, { decodedChunkCacheBytes: value })).rejects.toThrow(
        'positive safe integer',
      )
    }
  })

  it('reuses a Delmic acquisition across spatial and spectral planes without changing detector counts', async () => {
    const session = createEvidenceSession()
    const source = new MemorySource(readFileSync('tests/fixtures/scientific-containers/odemis.h5'))
    const doc = await new ScientificReaderRegistry([delmicReader]).open({
      readerId: delmicReader.descriptor.id,
      primary: { id: 'scan', source },
      evidence: session.context,
      hdf5ChunkCacheBytes: 192,
    })
    const d = await doc.openDataset('/Acquisition1')
    const measurement = prepareSpectralWindows(d, {
      spectralAxis: 'wavelength',
      unit: 'm',
      selection: { displayAxes: ['x', 'y'], fixedIndices: [{ axisId: 'time', index: 1 }] },
      windows: [
        { name: 'a', from: 4e-7, to: 5.5e-7, reduction: 'sum' },
        { name: 'b', from: 5e-7, to: 7.5e-7, reduction: 'mean' },
      ],
    })
    const tiles = []
    for await (const tile of measurement.read()) {
      tiles.push(Array.from(tile.data))
      tile.release()
    }
    expect(tiles).toEqual([[48, 51, 54, 57, 28, 29, 30, 31]])
    for await (const block of d.readPlane({
      displayAxes: ['wavelength', 'time'],
      fixedIndices: [
        { axisId: 'x', index: 1 },
        { axisId: 'y', index: 0 },
      ],
      x: 1,
      y: 1,
      width: 2,
      height: 1,
    })) {
      const view = new DataView(block.data.buffer, block.data.byteOffset)
      expect([view.getUint32(0), view.getUint32(4)]).toEqual([17, 29])
      block.release?.()
    }
    await doc.close?.()
    const report = session.finalize()
    expect(inflations(report)).toBe(1)
    expect(report.physicalTransfers.cacheHits).toBe(4)
    expect(report.managedMemory.categories['hdf5-decoded-chunks']).toMatchObject({
      peakBytes: 192,
      currentBytes: 0,
    })
  })
})

function deferredRead() {
  const started = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const source: ImageSource = {
    size: bytes.length,
    async read(offset, length) {
      if (offset === 6728 && length === 20) {
        started.resolve()
        await resume.promise
      }
      return bytes.subarray(offset, offset + length)
    },
  }
  return { source, started, resume }
}
