import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  prepareScientificFixture,
  scientificFixtureDefinitions,
} from '../benchmark/scientific-readers/catalog.ts'
import { generatedScientificFixtures } from '../benchmark/scientific-readers/generated-fixtures.ts'
import { allScientificReaders } from '../benchmark/scientific-readers/registry.ts'
import { scientificBrowserReaderCatalog } from '../src/scientific/browser-reader-catalog.ts'
import {
  CountingImageSource,
  FragmentingImageSource,
  LatencyImageSource,
  payloadBytesRead,
} from '../benchmark/scientific-readers/sources.ts'
import { scientificReaderWorkloads } from '../benchmark/scientific-readers/workloads.ts'
import {
  readTiaSerCorpusManifest,
  tiaSerCorpusDirectory,
  tiaSerCorpusPath,
} from '../benchmark/tia-ser/corpus.ts'
import { dicomReader } from '../src/scientific/readers/dicom.ts'
import { type ImageSource, type ImageSourceReadOptions, MemorySource } from '../src/source.ts'

class CountingBackingSource implements ImageSource {
  readonly size: number
  readonly reads: { readonly offset: number; readonly length: number }[] = []
  readonly #bytes: Uint8Array

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes
    this.size = bytes.byteLength
  }

  async read(
    offset: number,
    length: number,
    _options: Readonly<ImageSourceReadOptions> = {},
  ): Promise<Uint8Array> {
    this.reads.push(Object.freeze({ offset, length }))
    return this.#bytes.slice(offset, Math.min(this.size, offset + length))
  }
}

describe('scientific reader benchmark harness', () => {
  it('records unique source coverage separately from requested bytes', async () => {
    const counted = new CountingImageSource(new MemorySource(Uint8Array.from([1, 2, 3, 4, 5, 6])))
    await counted.read(0, 4)
    await counted.read(2, 4)
    expect(counted.snapshot).toMatchObject({
      readCalls: 2,
      requestedBytes: 8,
      returnedBytes: 8,
      uniqueSourceBytesTouched: 6,
      largestIndividualReadBytes: 4,
    })
  })

  it('separates detection reads from overlapping metadata and payload reads', async () => {
    const source = new CountingImageSource(new MemorySource(new Uint8Array(16)))
    const payload = [[4, 12]] as const
    await source.read(0, 12)
    const detection = source.snapshot
    expect(payloadBytesRead(detection, payload)).toBe(8)
    await source.read(0, 4)
    expect(payloadBytesRead(source.snapshot, payload, detection)).toBe(0)
    await source.read(6, 4)
    await source.read(8, 6)
    expect(payloadBytesRead(source.snapshot, payload, detection)).toBe(6)
    expect(payloadBytesRead(source.snapshot, payload)).toBe(8)
  })

  it('fragments reads without changing the ImageSource contract', async () => {
    const backing = new CountingBackingSource(Uint8Array.from([10, 11, 12, 13, 14]))
    const fragmented = new FragmentingImageSource(backing, 2)
    await expect(fragmented.read(1, 4)).resolves.toEqual(Uint8Array.from([11, 12, 13, 14]))
    expect(backing.reads).toEqual([
      { offset: 1, length: 2 },
      { offset: 3, length: 2 },
    ])
  })

  it('applies latency once to coalesced exact reads and returns stable copies', async () => {
    const backing = new CountingBackingSource(Uint8Array.from([1, 2, 3, 4]))
    const source = new LatencyImageSource(backing, 1)
    const [first, second] = await Promise.all([source.read(0, 4), source.read(0, 4)])
    expect(first).toEqual(second)
    expect(first).not.toBe(second)
    expect(backing.reads).toHaveLength(1)
    first[0] = 99
    await expect(source.read(0, 4)).resolves.toEqual(Uint8Array.from([1, 2, 3, 4]))
    expect(backing.reads).toHaveLength(2)
  })

  it('keeps source-I/O metrics identical at 0 ms and 25 ms latency', async () => {
    const sequence = async (latency: number) => {
      const backing = new CountingBackingSource(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]))
      const source = new LatencyImageSource(backing, latency)
      await source.read(0, 4)
      await source.read(2, 4)
      await source.read(0, 4)
      return backing.reads
    }
    expect(await sequence(0)).toEqual(await sequence(25))
  })

  it('keeps the public reader inventory and workload coverage explicit', () => {
    const workloadReaders = new Set(scientificReaderWorkloads.map((workload) => workload.readerId))
    for (const reader of allScientificReaders)
      expect(workloadReaders).toContain(reader.descriptor.id)
    expect(allScientificReaders.map((reader) => reader.descriptor.id).sort()).toEqual(
      scientificBrowserReaderCatalog.map((entry) => entry.id).sort(),
    )
  })

  it('keeps microfixtures as contract tests and isolates representative scaling workloads', () => {
    const scaling = scientificReaderWorkloads.filter(({ profiles }) => profiles.includes('scaling'))
    const baselineOnly = scientificReaderWorkloads.filter(
      ({ profiles }) => profiles.includes('baseline') && !profiles.includes('scaling'),
    )
    expect(scaling.length).toBeGreaterThanOrEqual(10)
    expect(
      scaling.every(
        ({ detectionMode, measurementClass }) =>
          detectionMode === 'explicit' && measurementClass === 'representative',
      ),
    ).toBe(true)
    expect(
      baselineOnly.every(({ measurementClass }) => measurementClass === 'correctness-only'),
    ).toBe(true)
  })

  it.each([
    ['asdf-cube-region', '19693c8b62379c17c7b933c8e63e1d9fdc4e946cc5b6b33fdd4080dc9e94da2c'],
    ['xisf-rgb-region', 'e25272be3e420b4d648d7ce5e20752e148e3225b13f05fc4f4fe5bf3ed1792e0'],
    ['astro-zarr-sky-region', '17332d8881fee17d7e0f6596ec60ddc593b8c29a8e03efc02168ed5014e9bff1'],
  ])('pins the complete %s fixture for correctness checks', async (id, sha256) => {
    const workload = scientificReaderWorkloads.find((entry) => entry.id === id)
    if (!workload) throw new Error(`Missing workload ${id}`)
    expect(workload.profiles).toContain('smoke')
    const fixture = await prepareScientificFixture(workload.fixtureId)
    expect(fixture.sha256).toBe(sha256)
    expect(fixture.representative).toBe(false)
    expect(Object.keys(fixture.payloadRanges).length).toBeGreaterThan(0)
  })

  it('selects the DICOM display axes in native row order', async () => {
    const selection = scientificReaderWorkloads.find(({ id }) => id === 'dicom-plane')?.selection
    const primary = generatedScientificFixtures['dicom-generated']?.().resources[0]
    if (!primary || selection?.kind !== 'plane' || !selection.displayAxes) {
      throw new Error('Missing DICOM benchmark plane')
    }
    const document = await dicomReader.open({
      primary: { id: 'primary', name: primary.name, source: new MemorySource(primary.bytes) },
    })
    const summary = document.datasets[0]
    if (!summary) throw new Error('DICOM fixture has no image')
    const image = await document.openDataset(summary.id)
    const values: number[] = []
    for await (const block of image.readPlane({
      displayAxes: selection.displayAxes,
      fixedIndices: [],
      ...selection.region,
    })) {
      values.push(...block.data)
      block.release?.()
    }
    await document.close?.()
    expect(values).toEqual([0, 1, 2, 3])
  })

  it.each([
    ['tia-ser-image-plane', 256],
    ['tia-emi-companion-plane', 64],
    ['tia-ser-spectrum-series', 16],
    ['emsa-series', 16],
  ] as const)('reads the full %s selection without the optional corpus', async (id, expected) => {
    const workload = scientificReaderWorkloads.find((entry) => entry.id === id)
    if (!workload) throw new Error(`Missing workload ${id}`)
    const key = scientificFixtureDefinitions.find(
      (entry) => entry.id === workload.fixtureId,
    )?.generatedKey
    const reader = allScientificReaders.find((entry) => entry.descriptor.id === workload.readerId)
    if (!key || !reader) throw new Error(`Missing fallback or reader for ${id}`)
    const resources = generatedScientificFixtures[key]?.().resources.map(({ name, bytes }) => ({
      id: name,
      name,
      source: new MemorySource(bytes),
    }))
    const primary = resources?.[0]
    if (!primary) throw new Error(`Missing primary file for ${id}`)
    const document = await reader.open({
      primary,
      companions: {
        async resolve(request) {
          const name = request.kind === 'relative-name' ? request.name : request.relativeName
          return resources?.find((resource) => resource.name === name)
        },
      },
    })
    try {
      const summary = document.datasets[0]
      if (!summary) throw new Error(`No dataset for ${id}`)
      const dataset = await document.openDataset(summary.id)
      const { selection } = workload
      let count = 0
      if (selection.kind === 'plane') {
        if (!selection.displayAxes) throw new Error('Missing image axes')
        expect(selection.displayAxes).toEqual(['x', 'y'])
        for await (const block of dataset.readPlane({
          displayAxes: selection.displayAxes,
          fixedIndices: selection.fixedIndices ?? [{ axisId: 'element', index: 0 }],
          ...selection.region,
        })) {
          count += block.width * block.height
          block.release?.()
        }
      } else {
        if (!dataset.readSeries) throw new Error('Missing spectrum')
        for await (const block of dataset.readSeries({
          axisId: selection.axisId ?? 'spectral',
          fixedIndices: selection.fixedIndices ?? [],
          start: selection.start ?? 0,
          length: selection.length ?? 0,
        })) {
          count += block.length
          block.release?.()
        }
      }
      expect(count).toBe(expected)
    } finally {
      await document.close?.()
    }
  })

  it('keeps pinned SER downloads in their declared generation directories', async () => {
    const { fixtures } = await readTiaSerCorpusManifest()
    for (const { file } of fixtures) {
      expect(tiaSerCorpusPath(file)).toBe(join(tiaSerCorpusDirectory, file))
    }
    for (const file of ['other/x.ser', 'old/../x.ser', 'new/sub/x.ser', 'old/x.raw']) {
      expect(() => tiaSerCorpusPath(file)).toThrow('Expected a SER file')
    }
  })

  it('prepares deterministic generated companion fixtures with hashes', async () => {
    const fixture = await prepareScientificFixture('meta-image-mhd')
    expect(fixture.resources).toHaveLength(2)
    expect(fixture.resources[0]?.sha256).toMatch(/^[a-f0-9]{64}$/u)
    expect(fixture.resources[1]?.sizeBytes).toBe(4)
  })
})
