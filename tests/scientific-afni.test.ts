import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { rasterSampleBytes } from '../src/raster.ts'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { type ScientificOpenContext, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { afniReader, createAfniReader } from '../src/scientific/readers/afni.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const prefix = 'tests/fixtures/scientific-containers/activation+orig'
const head = readFileSync(`${prefix}.HEAD`, 'utf8')
const brik = readFileSync(`${prefix}.BRIK`)
const raw = new ScientificReaderRegistry([afniReader])
const scaled = new ScientificReaderRegistry([createAfniReader({ values: 'scaled' })])
const context = (
  label = head,
  files: Readonly<Record<string, ImageSource>> = { BRIK: new MemorySource(brik) },
): ScientificOpenContext => ({
  primary: {
    id: 'header',
    name: 'run/activation+orig.HEAD',
    source: new MemorySource(new TextEncoder().encode(label)),
  },
  companions: {
    async resolve(request) {
      if (request.kind === 'relative-name') {
        for (const [suffix, source] of Object.entries(files))
          if (request.name === `run/activation+orig.${suffix}`)
            return { id: suffix, name: request.name, source }
      }
      return undefined
    },
  },
})
const read = async (dataset: ScientificDataset) => {
  const result: number[] = []
  for await (const b of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [{ axisId: 'z', index: 1 }],
    x: 1,
    y: 1,
    width: 2,
    height: 2,
  })) {
    const view = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength)
    const type = b.format.sampleType
    for (let i = 0; i < view.byteLength; i += rasterSampleBytes(type))
      result.push(readRasterSample(b.data, view, i, type))
    b.release?.()
  }
  return result
}
const omit = (name: string) =>
  head
    .split('\n\n')
    .filter((s) => !s.includes(`name = ${name}\n`))
    .join('\n\n')

describe('AFNI HEAD and BRIK sub-bricks', () => {
  it('resolves the sibling, assigns labels and uses cumulative native byte counts', async () => {
    const reads: number[][] = []
    const doc = await raw.open(
      context(head, {
        BRIK: {
          size: brik.length,
          async read(at, length) {
            reads.push([at, length])
            return brik.subarray(at, at + length)
          },
        },
      }),
    )
    expect(doc.datasets.map((d) => [d.id, d.name, d.descriptor.sampleType])).toEqual([
      ['brick-0', 'Mask', 'uint8'],
      ['brick-1', 'Activation', 'int16'],
      ['brick-2', 'Contrast', 'float32'],
    ])
    expect(doc.datasets[1]?.identity.resources.map((r) => r.id)).toEqual(['BRIK', 'header'])
    const ds = await doc.openDataset('brick-1')
    expect(ds.descriptor.metadata?.afni).toMatchObject({
      index: 1,
      offset: 24,
      factor: 0.25,
      label: 'Activation',
      values: 'raw',
    })
    expect(ds.descriptor.axes[0]).toMatchObject({
      unit: 'mm',
      coordinates: { type: 'linear', origin: 14, step: -2 },
    })
    expect(doc.metadata.afni).toMatchObject({
      compressed: false,
      templateSpace: 'ORIG',
      byteOrder: 'LSB_FIRST',
      affineSource: 'IJK_TO_DICOM_REAL',
      affine: {
        space: 'RAS',
        unit: 'mm',
        matrix: [-2, 0, 0, 14, 0, 3, 0, 15.5, 0, 0, 4, 26, 0, 0, 0, 1],
      },
    })
    expect(reads).toEqual([])
    expect(await read(ds)).toEqual([111, 112, 121, 122])
    expect(reads).toEqual([
      [58, 4],
      [66, 4],
    ])
    expect(await read(await doc.openDataset('brick-2'))).toEqual([-14.5, -13.5, -4.5, -3.5])
    expect(await read(await doc.openDataset('brick-0'))).toEqual([1, 0, 1, 0])
  })
  it('multiplies each sub-brick separately and treats zero as no scaling', async () => {
    const doc = await scaled.open(context())
    expect(doc.reader.version).not.toBe((await raw.open(context())).reader.version)
    expect(doc.datasets.map((d) => d.descriptor.sampleType)).toEqual([
      'float64',
      'float64',
      'float64',
    ])
    expect(await read(await doc.openDataset('brick-0'))).toEqual([1, 0, 1, 0])
    expect(await read(await doc.openDataset('brick-1'))).toEqual([27.75, 28, 30.25, 30.5])
    expect(await read(await doc.openDataset('brick-2'))).toEqual([-29, -27, -9, -7])
  })
  it('reads a big-endian compressed payload with limits and the original identity', async () => {
    const bytes = Buffer.from(brik)
    bytes.subarray(24, 72).swap16()
    bytes.subarray(72).swap32()
    const gzip = gzipSync(bytes)
    const input = context(head.replace('LSB_FIRST', 'MSB_FIRST'), {
      'BRIK.gz': new MemorySource(gzip),
    })
    const doc = await raw.open(input)
    expect(doc.metadata.afni).toMatchObject({
      compressed: true,
      decodedBytes: 168,
      storedBytes: gzip.length,
    })
    expect(doc.datasets[0]?.identity.resources.map((r) => r.id)).toContain('BRIK.gz')
    expect(await read(await doc.openDataset('brick-1'))).toEqual([111, 112, 121, 122])
    expect(await read(await doc.openDataset('brick-2'))).toEqual([-14.5, -13.5, -4.5, -3.5])
    await expect(createAfniReader({ maxInflatedBytes: 167 }).open(input)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  })
  it('preserves time coordinates and slice timing and honors declared string byte counts', async () => {
    const text = `type = integer-attribute
name = TAXIS_NUMS
count = 3
3 2 77002

type = float-attribute
name = TAXIS_FLOATS
count = 2
1 2.5

type = float-attribute
name = TAXIS_OFFSETS
count = 2
0 0.5
`
    const history = 'Line 1\n\ntype = integer-attribute\nname = DATASET_RANK\ncount = 1\n7~'
    const unrelated = `type = string-attribute\nname = HISTORY_NOTE\ncount = ${history.length}\n'${history}\n`
    const doc = await raw.open(context(`${omit('BRICK_LABS')}\n${unrelated}${text}`))
    expect(doc.metadata.afni).toMatchObject({
      time: { unit: 's', origin: 1, step: 2.5, sliceOffsets: [0, 0.5] },
    })
    expect(doc.datasets[2]?.name).toBe('#2')
    expect(doc.datasets[2]?.descriptor.metadata?.afni).toMatchObject({ coordinate: 6 })
  })
  it('derives a fallback affine from orientation codes and keeps oblique voxels indexed', async () => {
    const fallback = await raw.open(context(omit('IJK_TO_DICOM_REAL')))
    expect(fallback.metadata.afni).toMatchObject({
      affine: { matrix: [-2, 0, 0, 14, 0, 3, 0, 15.5, 0, 0, 4, 26, 0, 0, 0, 1] },
    })
    const oblique = await raw.open(context(head.replace('2 0 0 -14', '2 1 0 -14')))
    expect(oblique.datasets[0]?.descriptor.axes.map((a) => a.id)).toEqual([
      'voxel-x',
      'voxel-y',
      'voxel-z',
    ])
    expect(oblique.metadata.afni).toMatchObject({
      affine: { separable: false, matrix: [-2, -1, 0, 14, 0, 3, 0, 15.5, 0, 0, 4, 26, 0, 0, 0, 1] },
    })
  })
  it('rejects missing, ambiguous, truncated and overlong companions', async () => {
    const plain = new MemorySource(brik)
    for (const files of [
      {},
      { BRIK: plain, 'BRIK.gz': new MemorySource(gzipSync(brik)) },
      { BRIK: new MemorySource(brik.subarray(0, -1)) },
      { BRIK: new MemorySource(Buffer.alloc(169)) },
    ])
      await expect(raw.open(context(head, files))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('fails explicitly on unsupported representations and unavailable byte order', async () => {
    for (const label of [
      head.replace('0 1 3', '0 5 3'),
      head.replace('0.25', '-0.25'),
      omit('BYTEORDER_STRING'),
    ])
      await expect(raw.open(context(label))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
  })
  it('rejects malformed lists, duplicate attributes and impossible positions', async () => {
    for (const label of [
      head.replace('count = 25', 'count = 24'),
      head.replace('Mask~', 'Mask!'),
      head.replace('0 1 3', '0 1'),
      head.replace('0.25', 'NaN'),
      head.replace('4 3 2 0 0', '4 0 2 0 0'),
      head.replace('2 0 0 -14', '0 0 0 -14'),
      head + head,
    ])
      await expect(raw.open(context(label))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(raw.open(context(head.replace('3 3 0 0', '3 4097 0 0')))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    expect((await afniReader.probe(context('plain text'))).confidence).toBe(0)
  })
})
