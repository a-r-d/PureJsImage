import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createEvidenceSession } from '../src/evidence.ts'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { type ScientificOpenContext, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createEigerReader, eigerReader } from '../src/scientific/readers/eiger.ts'
import { hdf5Reader, openHdf5File } from '../src/scientific/readers/hdf5.ts'
import { nexusReader } from '../src/scientific/readers/nexus.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { imageSourceIdentity } from '../src/source-identity.ts'
import { HostileSource } from './hostile-source.ts'

// libhdf5 master with reverse-order links. Companions have one 4 x 5 chunk
// per frame written via H5Dwrite_chunk using NumPy bit packing and liblz4.
const fixture = (name: string) => readFileSync(`tests/fixtures/scientific-containers/${name}`)
const master = fixture('eiger_master.h5')
const first = fixture('eiger_data_000001.h5')
const second = fixture('eiger_data_000002.h5')
const registry = new ScientificReaderRegistry([hdf5Reader, nexusReader, eigerReader])

const input = (
  bytes: Uint8Array = master,
  a: ImageSource = new HostileSource(first),
  b: ImageSource = new HostileSource(second),
) => {
  const names: string[] = []
  const context: ScientificOpenContext = {
    primary: { id: 'master', name: 'run/eiger_master.h5', source: new MemorySource(bytes) },
    companions: {
      async resolve(request) {
        if (request.kind !== 'relative-name') throw new Error('Expected a relative companion')
        names.push(request.name)
        if (request.name === 'run/eiger_data_000001.h5') return { id: 'a', source: a }
        if (request.name === 'run/eiger_data_000002.h5') return { id: 'b', source: b }
        return undefined
      },
    },
  }
  return { context, names }
}

const uint16 = (data: Uint8Array) => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return Array.from({ length: data.length / 2 }, (_, i) => view.getUint16(i * 2))
}
const crop = async (ds: ScientificDataset, frame: number, signal?: AbortSignal) => {
  const samples: number[] = []
  for await (const block of ds.readPlane({
    ...(signal ? { signal } : {}),
    displayAxes: ['x', 'y'],
    fixedIndices: [{ axisId: 'frame', index: frame }],
    x: 1,
    y: 1,
    width: 2,
    height: 2,
  })) {
    samples.push(...uint16(block.data))
    block.release?.()
  }
  return samples
}

const replaced = (from: string, to: string) => {
  const bytes = Buffer.from(master)
  const offset = bytes.indexOf(from)
  if (offset < 0 || to.length !== from.length) throw new Error('Invalid master substitution')
  bytes.write(to, offset)
  return bytes
}

describe('EIGER NXmx master and numbered files', () => {
  it('distinguishes ordinary HDF5 from EIGER before resolving companions', async () => {
    const { context, names } = input()
    await expect(registry.detect(context)).resolves.toMatchObject({
      reader: { id: 'purejsimage/eiger' },
      stats: { companionResolutions: 0 },
    })
    expect(names).toEqual([])
    await expect(registry.detect(input(first).context)).resolves.toMatchObject({
      reader: { id: 'purejsimage/hdf5' },
    })
    await expect(
      registry.detect(input(replaced('Dectris Eiger', 'Dectris Other')).context),
    ).resolves.toMatchObject({ reader: { id: 'purejsimage/hdf5' } })
    await expect(eigerReader.open(input(replaced('NXmx', 'NXxx')).context)).rejects.toThrow(
      'entry definition',
    )
  })

  it('validates image numbering and reads a crop on either side of a file boundary', async () => {
    const { context, names } = input()
    const doc = await registry.open(context)
    expect(names).toEqual(['run/eiger_data_000001.h5', 'run/eiger_data_000002.h5'])
    expect(doc.datasets[0]?.identity.resources.map((r) => r.id)).toEqual(['a', 'b', 'master'])
    expect(doc.metadata).toMatchObject({
      eiger: {
        definition: 'NXmx',
        description: 'Dectris Eiger 9M',
        imageNumberLow: 1,
        imageNumberHigh: 4,
        beam_center_x: { value: 2, unit: 'pixel' },
        detector_distance: { value: 0.45, unit: 'm' },
        segments: [
          { name: 'data_000001', start: 0, frames: 2 },
          { name: 'data_000002', start: 2, frames: 2 },
        ],
      },
    })
    const ds = await doc.openDataset('frames')
    expect(ds.descriptor).toMatchObject({
      sampleType: 'uint16',
      axes: [
        { id: 'frame', length: 4 },
        { id: 'y', length: 4, unit: 'm', coordinates: { type: 'linear', step: 0.0001 } },
        { id: 'x', length: 5, unit: 'm', coordinates: { type: 'linear', step: 0.000075 } },
      ],
    })
    expect(await crop(ds, 1)).toEqual([111, 112, 121, 122])
    expect(await crop(ds, 2)).toEqual([211, 212, 221, 222])
    await expect(crop(ds, 4)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await doc.close?.()
    await expect(crop(ds, 1)).rejects.toThrow('closed')
  })

  it.each([
    { budget: undefined, hits: 0, decodes: 5, evictions: 0, peak: 0 },
    { budget: 39, hits: 0, decodes: 5, evictions: 0, peak: 0 },
    { budget: 40, hits: 2, decodes: 3, evictions: 2, peak: 40 },
    { budget: 80, hits: 3, decodes: 2, evictions: 0, peak: 80 },
  ])(
    'shares $budget bytes across companions without aliasing local frame zero',
    async ({ budget, hits, decodes, evictions, peak }) => {
      const session = createEvidenceSession({ mode: 'trace' })
      const doc = await registry.open({
        ...input().context,
        evidence: session.context,
        ...(budget === undefined ? {} : { hdf5ChunkCacheBytes: budget }),
      })
      const ds = await doc.openDataset('frames')
      try {
        for (const frame of [0, 0, 2, 2, 0]) {
          expect(await crop(ds, frame)).toEqual([11, 12, 21, 22].map((v) => v + 100 * frame))
        }
      } finally {
        await doc.close?.()
      }
      await expect(crop(ds, 0)).rejects.toThrow('closed')
      const report = session.finalize()
      expect(
        report.operations.find((op) => op.operationId === 'hdf5-lz4' && op.phase === 'complete')
          ?.count,
      ).toBe(decodes)
      expect(report.physicalTransfers).toMatchObject({
        cacheHits: hits,
        cacheMisses: budget ? decodes : 0,
      })
      expect(report.events?.filter((e) => e.type === 'cache' && e.action === 'evict')).toHaveLength(
        evictions,
      )
      expect(report.managedMemory.peakLiveBytes).toBe(peak)
      expect(report.managedMemory.retainedCacheBytes).toBe(0)
    },
  )

  it('discards a cancelled frame and isolates concurrent retries across segments', async () => {
    const session = createEvidenceSession({ mode: 'trace' })
    const doc = await registry.open({
      ...input().context,
      hdf5ChunkCacheBytes: 80,
      evidence: session.context,
    })
    const ds = await doc.openDataset('frames')
    const controller = new AbortController()
    session.subscribe((event) => {
      if (
        event.type === 'operation' &&
        event.operationId === 'hdf5-lz4' &&
        !controller.signal.aborted
      ) {
        controller.abort(new Error('Stop this frame'))
      }
    })
    try {
      await expect(crop(ds, 0, controller.signal)).rejects.toThrow('Stop this frame')
      expect(await Promise.all([crop(ds, 2), crop(ds, 0), crop(ds, 2)])).toEqual([
        [211, 212, 221, 222],
        [11, 12, 21, 22],
        [211, 212, 221, 222],
      ])
    } finally {
      await doc.close?.()
    }
    const report = session.finalize()
    expect(report.physicalTransfers).toMatchObject({ cacheHits: 1, cacheMisses: 3 })
    expect(report.managedMemory).toMatchObject({ peakLiveBytes: 80, retainedCacheBytes: 0 })
  })

  it('validates the companion identity on a hit and does not retain chunks across opens', async () => {
    let id = 'original'
    const a: ImageSource = {
      size: first.length,
      [imageSourceIdentity]: () => ({
        kind: 'session',
        strength: 'session',
        stability: 'instance',
        size: first.length,
        id,
      }),
      async read(offset, length) {
        return first.subarray(offset, offset + length)
      },
    }
    const session = createEvidenceSession()
    const context = {
      ...input(master, a).context,
      hdf5ChunkCacheBytes: 80,
      evidence: session.context,
    }
    const doc = await registry.open(context)
    const ds = await doc.openDataset('frames')
    expect(await crop(ds, 0)).toEqual([11, 12, 21, 22])
    id = 'replacement'
    await expect(crop(ds, 0)).rejects.toThrow('identity changed')
    expect(await crop(ds, 2)).toEqual([211, 212, 221, 222])
    await doc.close?.()
    const reopened = await registry.open(context)
    expect(await crop(await reopened.openDataset('frames'), 0)).toEqual([11, 12, 21, 22])
    await reopened.close?.()
    const report = session.finalize()
    expect(report.physicalTransfers.cacheMisses).toBe(3)
    expect(report.managedMemory.retainedCacheBytes).toBe(0)
    await expect(registry.open({ ...input().context, hdf5ChunkCacheBytes: 0 })).rejects.toThrow(
      'positive safe integer',
    )
  })

  it('splits a selected series and a frame-axis plane across the seam, retaining raw saturation', async () => {
    const doc = await registry.open(input().context)
    const ds = await doc.openDataset('frames')
    if (!ds.readSeries) throw new Error('Missing frame series')
    const parts = []
    for await (const block of ds.readSeries({
      axisId: 'frame',
      fixedIndices: [
        { axisId: 'x', index: 4 },
        { axisId: 'y', index: 3 },
      ],
      start: 1,
      length: 3,
    })) {
      parts.push([block.start, ...uint16(block.data)])
      block.release?.()
    }
    expect(parts).toEqual([
      [1, 134],
      [2, 234],
      [3, 65535],
    ])
    const slices = []
    for await (const block of ds.readPlane({
      displayAxes: ['frame', 'x'],
      fixedIndices: [{ axisId: 'y', index: 1 }],
      x: 1,
      width: 2,
      y: 2,
      height: 2,
    })) {
      slices.push([block.x, block.y, ...uint16(block.data)])
      block.release?.()
    }
    expect(slices).toEqual([
      [1, 2, 112, 113],
      [2, 2, 212, 213],
    ])
    await doc.close?.()
  })

  it('resolves just the requested numbered segment and decodes only selected chunks', async () => {
    const corrupted = Buffer.from(second)
    const header = corrupted.indexOf(Buffer.from('000000000000002800000010', 'hex'))
    if (header < 0) throw new Error('Missing fixture chunk')
    corrupted[header + 7] = 0
    const { context, names } = input(master, new HostileSource(first), new HostileSource(corrupted))
    const reader = createEigerReader({ segment: 2 })
    const doc = await reader.open(context)
    expect(names).toEqual(['run/eiger_data_000002.h5'])
    expect(doc.datasets[0]?.identity.resources.map((r) => r.id)).toEqual(['b', 'master'])
    const ds = await doc.openDataset('data_000002')
    expect(await crop(ds, 1)).toEqual([311, 312, 321, 322])
    await expect(crop(ds, 0)).rejects.toThrow('output length')
    await doc.close?.()
    expect(() => createEigerReader({ segment: 0 })).toThrow('positive integer')
    await expect(createEigerReader({ segment: 3 }).open(context)).rejects.toThrow(
      'Missing EIGER segment',
    )
  })

  it('refuses gaps, wrong companions and unsafe or unrelated link targets', async () => {
    for (const [from, to] of [
      ['eiger_data_000001.h5', '../er_data_000001.h5'],
      ['eiger_data_000001.h5', '/iger_data_000001.h5'],
      ['eiger_data_000001.h5', 'eiger_data_000002.h5'],
      ['/entry/data/data', '/entry/evil/data'],
      ['data_000002', 'data_000003'],
    ] as const) {
      const { context, names } = input(replaced(from, to))
      await expect(eigerReader.open(context)).rejects.toThrow(/link|relative|traversal|filename/i)
      expect(names).toEqual([])
    }
    await expect(eigerReader.open({ primary: input().context.primary })).rejects.toThrow('Missing')
    await expect(
      registry.open(input(master, new HostileSource(second), new HostileSource(first)).context),
    ).rejects.toThrow('not consecutive')
  })

  it('keeps direct HDF5 external links opaque by default and never traverses them', async () => {
    const file = await openHdf5File(new MemorySource(master))
    await expect(file.list('/entry/data')).rejects.toThrow('external link')
    file.close()
    const listing = await openHdf5File(new MemorySource(master), {
      allowExternalLinkMetadata: true,
    })
    expect(await listing.list('/entry/data')).toContainEqual(
      expect.objectContaining({
        name: 'data_000001',
        kind: 'external',
        filename: 'eiger_data_000001.h5',
        target: '/entry/data/data',
      }),
    )
    await expect(listing.get('/entry/data/data_000001')).rejects.toThrow('cannot follow')
    listing.close()
  })
})
