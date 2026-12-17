import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import {
  getScientificDatasetIdentity,
  type ScientificOpenContext,
  ScientificReaderRegistry,
} from '../src/scientific/reader.ts'
import { createImzmlReader, imzmlReader } from '../src/scientific/readers/imzml.ts'
import { reduceSpectralRange } from '../src/scientific/spectral.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const folder = 'tests/fixtures/scientific-containers/'
const continuous = readFileSync(`${folder}ions.imzML`, 'utf8')
const ibd = readFileSync(`${folder}ions.ibd`)
const processed = readFileSync(`${folder}ions-processed.imzML`, 'utf8')
const separate = readFileSync(`${folder}ions-processed.ibd`)

const context = (
  xml: string | ImageSource,
  source: ImageSource = new MemorySource(ibd),
  suffix = '.ibd',
): ScientificOpenContext => ({
  primary: {
    id: 'xml',
    name: 'run/ions.imzML',
    source: typeof xml === 'string' ? new MemorySource(new TextEncoder().encode(xml)) : xml,
  },
  companions: {
    async resolve(request) {
      if (request.kind === 'relative-name' && request.name === `run/ions${suffix}`)
        return { id: 'binary', name: request.name, source }
      return undefined
    },
  },
})

const open = async (input: ScientificOpenContext, reader = imzmlReader) => {
  const doc = await new ScientificReaderRegistry([reader]).open(input)
  return doc.openDataset(doc.datasets[0]?.id ?? '')
}

const window = { from: 101.25, to: 101.75, reduction: 'sum' } as const
const plane = async (
  dataset: ScientificDataset,
  mz?: number,
  region: Omit<ScientificPlaneReadRequest, 'displayAxes' | 'fixedIndices'> = {},
) => {
  const result: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: mz === undefined ? [] : [{ axisId: 'mz', index: mz }],
    ...region,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let y = 0; y < block.height; y++)
      for (let x = 0; x < block.width; x++) {
        const base = y * block.stride
        result.push(
          block.format.sampleType === 'float32'
            ? view.getFloat32(base + x * 4)
            : view.getFloat64(base + x * 8),
        )
      }
    block.release?.()
  }
  return result
}

const spectrum = async (
  dataset: ScientificDataset,
  point?: { x: number; y: number },
  start = 0,
  length = 4,
) => {
  if (!dataset.readSeries) throw new Error('Expected an imzML point spectrum')
  const values: number[] = []
  for await (const block of dataset.readSeries({
    axisId: 'mz',
    fixedIndices: point
      ? [
          { axisId: 'y', index: point.y },
          { axisId: 'x', index: point.x },
        ]
      : [],
    start,
    length,
  })) {
    const data = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let i = 0; i < block.length; i++)
      values.push(
        block.format.sampleType === 'float32' ? data.getFloat32(i * 4) : data.getFloat64(i * 8),
      )
    block.release?.()
  }
  return values
}

const borrowing = (bytes: Uint8Array) => {
  const reads: number[][] = []
  const scratch = new Uint8Array(bytes.length)
  const source: ImageSource = {
    size: bytes.length,
    async read(offset, length) {
      reads.push([offset, length])
      scratch.fill(0)
      const selected = bytes.subarray(offset, offset + length)
      scratch.set(selected)
      return scratch.subarray(0, selected.length)
    },
  }
  return { source, reads }
}

describe('imzML + IBD', () => {
  it('uses scan positions, independent array tag order and one shared, calibrated m/z axis', async () => {
    const dataset = await open(context(continuous))
    expect(getScientificDatasetIdentity(dataset)).toMatchObject({
      datasetId: 'image',
      reader: { id: 'purejsimage/imzml' },
      resources: [{ id: 'binary' }, { id: 'xml' }],
    })
    expect(dataset.descriptor).toMatchObject({
      sampleType: 'float32',
      components: [{ kind: 'intensity', unit: 'counts' }],
      metadata: { imzml: { mode: 'continuous', uuid: '0b91da32811a4f14b8ddf15370769578' } },
      axes: [
        { id: 'x', length: 3, unit: 'µm', coordinates: { origin: 0, step: 25 } },
        { id: 'y', length: 2, unit: 'µm', coordinates: { origin: 0, step: 40 } },
        {
          id: 'mz',
          kind: 'spectral',
          unit: 'm/z',
          coordinates: { type: 'lookup', values: [100, 101.25, 101.75, 105] },
          calibration: { kind: 'embedded', resourceId: 'binary' },
        },
      ],
    })
    expect(await spectrum(dataset, { x: 0, y: 0 })).toEqual([101, 1, 10, 201])
    expect(await spectrum(dataset, { x: 2, y: 1 })).toEqual([106, 6, 60, 206])
    expect(await plane(dataset, 2)).toEqual([10, 20, 30, 40, 50, 60])
    const sum = reduceSpectralRange(dataset, { spectralAxis: 'mz', ...window })
    expect(sum.sourceIndices).toEqual([1, 2])
    expect(await plane(sum)).toEqual([11, 22, 33, 44, 55, 66])
    const reader = createImzmlReader({ massWindow: { ...window, reduction: 'mean' } })
    const mean = await open(context(continuous), reader)
    expect(await plane(mean, undefined, { x: 1, width: 2 })).toEqual([11, 16.5, 27.5, 33])
  })

  it('reads only the selected intensities and copies borrowed data before the next read', async () => {
    const { source, reads } = borrowing(ibd)
    const dataset = await open(context(continuous, source, '.IBD'))
    expect(reads.splice(0)).toEqual([
      [0, 16],
      [16, 32],
    ])
    expect(await plane(dataset, 2, { x: 1, y: 1, width: 2, height: 1 })).toEqual([50, 60])
    expect(reads.splice(0)).toEqual([
      [120, 4],
      [104, 4],
    ])
    expect(await spectrum(dataset, { x: 2, y: 1 }, 1, 2)).toEqual([6, 60])
    expect(reads.splice(0)).toEqual([[100, 8]])
    await expect(plane(dataset, 1, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    await expect(plane(dataset, 4)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(reads).toEqual([])
  })

  it('exposes the selected processed spectrum with its own masses and native length', async () => {
    const input = context(processed, new MemorySource(separate))
    await expect(open(input)).rejects.toThrow(/requires a point or massWindow/)
    const selected = await open(input, createImzmlReader({ point: { x: 1, y: 0 } }))
    expect(getScientificDatasetIdentity(selected)?.datasetId).toBe('point-1-0')
    expect(selected.descriptor.axes).toMatchObject([
      { id: 'mz', length: 2, coordinates: { values: [101.75, 102] } },
    ])
    expect(await spectrum(selected, undefined, 0, 2)).toEqual([20, 202])
    await expect(open(input, createImzmlReader({ point: { x: 3, y: 0 } }))).rejects.toThrow(
      /outside/,
    )
    expect(() => createImzmlReader({ point: { x: 0.5, y: 0 } })).toThrow(/indices/)
    expect(() => createImzmlReader({ massWindow: { ...window, to: 101 } })).toThrow(/finite/)
  })

  it('selects local masses independently, including endpoints, empty ranges and missing values', async () => {
    const { source, reads } = borrowing(separate)
    const input = context(processed, source)
    const reader = createImzmlReader({ massWindow: window })
    const sum = await open(input, reader)
    expect(sum.descriptor.metadata?.imzml).toMatchObject({
      mode: 'processed',
      massWindow: { ...window, unit: 'm/z' },
    })
    expect(sum.descriptor.components[0]?.unit).toBe('counts')
    expect(reads.splice(0)).toEqual([[0, 16]])
    expect(await plane(sum, undefined, { x: 1, width: 2 })).toEqual([20, 0])
    expect(reads.splice(0)).toEqual([
      [64, 16],
      [80, 4],
      [88, 24],
    ])
    expect(await plane(sum)).toEqual([11, 20, 0])
    const mean = await open(
      input,
      createImzmlReader({ massWindow: { ...window, reduction: 'mean' } }),
    )
    expect(getScientificDatasetIdentity(sum)?.datasetId).not.toBe(
      getScientificDatasetIdentity(mean)?.datasetId,
    )
    expect(await plane(mean)).toEqual([5.5, 20, Number.NaN])
    const bad = Buffer.from(separate)
    bad.writeFloatLE(Number.POSITIVE_INFINITY, 80)
    expect(await plane(await open(context(processed, new MemorySource(bad)), reader))).toEqual([
      11,
      Number.NaN,
      0,
    ])
    bad.writeDoubleLE(100, 72)
    const corrupt = await open(context(processed, new MemorySource(bad)), reader)
    expect(await plane(corrupt, undefined, { width: 1 })).toEqual([11])
    await expect(plane(corrupt)).rejects.toThrow(/increasing/)
  })

  it('handles a Latin-1 acquisition header and split spectrum tags without loading all XML at once', async () => {
    const xml = continuous
      .replace('UTF-8', 'ISO-8859-1')
      .replace('id="map"', 'id="données"')
      .replace('{0B91DA32-811A-4F14-B8DD-F15370769578}', '0b91da32811a4f14b8ddf15370769578')
      .replace('</fileDescription>', '<sourceFile location="file:///other.ibd"/></fileDescription>')
    const padding = ' '.repeat(131072 - xml.indexOf('</spectrum>') - 4)
    const padded = xml.replace('<run ', `${padding}<run `)
    const { source, reads } = borrowing(Buffer.from(padded, 'latin1'))
    expect(await plane(await open(context(source)), 1)).toEqual([1, 2, 3, 4, 5, 6])
    expect(reads.some(([offset]) => offset === 131072)).toBe(true)
    expect(reads.every(([, length]) => (length ?? 0) <= 131072)).toBe(true)
  })

  it('decodes float32 masses and float64 intensities without changing raw bits', async () => {
    // One spectrum with direct cvParams instead of array group references.
    const xml = continuous
      .replace('pixels x" value="3"', 'pixels x" value="1"')
      .replace('pixels y" value="2"', 'pixels y" value="1"')
      .replace('spectrumList count="6"', 'spectrumList count="1"')
      .replace(/<spectrum index="1"[\s\S]*<\/spectrumList>/, '</spectrumList>')
      .replace(
        '<referenceableParamGroupRef ref="mz"/>',
        '<cvParam accession="MS:1000514"/><cvParam accession="MS:1000521"/><cvParam accession="IMS:1000101" value="true"/>',
      )
      .replace(
        '<referenceableParamGroupRef ref="intensity"/>',
        '<cvParam accession="MS:1000515"/><cvParam accession="MS:1000523"/><cvParam accession="IMS:1000101" value="true"/>',
      )
      .replace('external encoded length" value="16"', 'external encoded length" value="32"')
      .replace('external encoded length" value="32"', 'external encoded length" value="16"')
      .replace('external offset" value="48"', 'external offset" value="32"')
    const bytes = Buffer.from(ibd.subarray(0, 64))
    for (const [i, n] of [10, 11, 12, 13].entries()) bytes.writeFloatLE(n, 16 + i * 4)
    bytes.writeDoubleLE(-0, 32)
    bytes.writeDoubleLE(1.0000000001, 40)
    bytes.writeBigUInt64LE(0x7ff8000000001234n, 48)
    bytes.writeDoubleLE(-10, 56)
    const data = await open(context(xml, new MemorySource(bytes)))
    expect(data.descriptor.axes[2]?.coordinates).toEqual({
      type: 'lookup',
      values: [10, 11, 12, 13],
    })
    expect(await spectrum(data, { x: 0, y: 0 })).toEqual([-0, 1.0000000001, Number.NaN, -10])
    for await (const block of data.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'mz', index: 2 }],
    }))
      expect(Buffer.from(block.data).readBigUInt64BE()).toBe(0x7ff8000000001234n)
  })

  it('requires a local companion and verifies the XML UUID before reading arrays', async () => {
    const original = context(continuous)
    await expect(open({ primary: original.primary })).rejects.toThrow(/companion/)
    await expect(
      open({ ...original, primary: { ...original.primary, name: '../ions.imzML' } }),
    ).rejects.toThrow(/traversal/)
    const { source, reads } = borrowing(separate)
    await expect(open(context(continuous, source))).rejects.toThrow(/UUID/)
    expect(reads).toEqual([[0, 16]])
    await expect(open(context(continuous, new MemorySource(ibd.subarray(0, 143))))).rejects.toThrow(
      /extent/,
    )
    const corrupt = Buffer.from(ibd)
    corrupt.writeDoubleLE(Number.NaN, 24)
    await expect(open(context(continuous, new MemorySource(corrupt)))).rejects.toThrow(/increasing/)
    await expect(open(context('<mzML/>'))).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
  })

  it.each([
    ['0B91DA32', 'XXXXXXXX', /UUID/],
    ['position x" value="1"', 'position x" value="2"', /Duplicate/],
    ['position y" value="1"', 'position y" value="3"', /bounds/],
    ['pixel size y" value="40"', 'pixel size y" value="0x10"', /pixel size/],
    ['UO:0000017', 'UO:0000018', /micrometers/],
    ['scanList count="1"', 'scanList count="2"', /one imzML scan/],
    ['</scan>', '<cvParam accession="IMS:1000052" value="2"/></scan>', /z stacks/],
    ['spectrumList count="6"', 'spectrumList count="5"', /rectangular/],
    ['ref="mz"', 'ref="absent"', /parameter group/],
    ['MS:1000576', 'MS:1000574', /array term/],
    ['<binary/>', '<binary>AQA=</binary>', /external arrays/],
    ['encodedLength="0"', 'encodedLength="4"', /external arrays/],
    ['encodedLength="0"', 'arrayLength="6" encodedLength="0"', /extent/],
    ['</fileContent>', '<cvParam accession="IMS:1000031"/></fileContent>', /acquisition mode/],
    ['<mzML ', '<!DOCTYPE mzML><mzML ', /document type/],
    ['external offset" value="16"', 'external offset" value="24"', /share/],
    ['external offset" value="48"', 'external offset" value="32"', /Overlapping/],
    ['external offset" value="48"', 'external offset" value="9007199254740992"', /IMS:1000102/],
    ['external encoded length" value="32"', 'external encoded length" value="31"', /extent/],
    ['</spectrumList>', '', /Incomplete/],
  ] as const)('rejects inconsistent XML field %s', async (before, after, error) => {
    await expect(open(context(continuous.replace(before, after)))).rejects.toThrow(error)
  })

  it('bounds XML, positions and spectrum sizes before large allocations', async () => {
    const oversize: ImageSource = {
      size: 128 * 1024 * 1024 + 1,
      async read() {
        throw new Error('unexpected read')
      },
    }
    await expect(
      open({ ...context(oversize), readerId: 'purejsimage/imzml' }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    for (const xml of [
      continuous.replace('pixels x" value="3"', 'pixels x" value="65536"'),
      continuous.replace(
        'external array length" value="4"',
        'external array length" value="1000001"',
      ),
    ])
      await expect(open(context(xml))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})
