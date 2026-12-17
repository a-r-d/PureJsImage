import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { rasterSampleBytes } from '../src/raster.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { type ScientificOpenContext, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createParRecReader, parRecReader } from '../src/scientific/readers/par-rec.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const base = 'tests/fixtures/scientific-containers/dynamics'
const par = readFileSync(`${base}.PAR`, 'utf8')
const rec = readFileSync(`${base}.REC`)
const registry = new ScientificReaderRegistry([parRecReader])
const context = (
  text = par,
  files: Readonly<Record<string, ImageSource>> = { REC: new MemorySource(rec) },
): ScientificOpenContext => ({
  primary: {
    id: 'header',
    name: 'run/dynamics.PAR',
    source: new MemorySource(new TextEncoder().encode(text)),
  },
  companions: {
    async resolve(request) {
      if (request.kind === 'relative-name')
        for (const [name, source] of Object.entries(files))
          if (request.name === `run/dynamics.${name}`)
            return { id: name, name: request.name, source }
      return undefined
    },
  },
})
const request = (z = 1, echo = 1, dynamic = 1): ScientificPlaneReadRequest => ({
  displayAxes: ['x', 'y'],
  fixedIndices: [
    { axisId: 'dynamic', index: dynamic },
    { axisId: 'z', index: z },
    { axisId: 'echo', index: echo },
  ],
  x: 1,
  y: 1,
  width: 2,
  height: 2,
})
const read = async (dataset: ScientificDataset, selection = request()) => {
  const result: number[] = []
  for await (const block of dataset.readPlane(selection)) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const type = block.format.sampleType
    for (let i = 0; i < view.byteLength; i += rasterSampleBytes(type))
      result.push(readRasterSample(block.data, view, i, type))
    block.release?.()
  }
  return result
}
const rows = (edit: (fields: string[]) => void) =>
  par.replaceAll(/^\d+ .+$/gmu, (line) => {
    const fields = line.split(' ')
    edit(fields)
    return fields.join(' ')
  })

describe('Philips PAR and REC images', () => {
  it('maps shuffled image rows and nonsequential REC indices to slices, echoes and dynamics', async () => {
    const reads: number[][] = []
    const doc = await registry.open(
      context(par, {
        rec: {
          size: rec.length,
          async read(offset, length) {
            reads.push([offset, length])
            return rec.subarray(offset, offset + length)
          },
        },
      }),
    )
    expect(doc.datasets[0]?.identity.resources.map((r) => r.id)).toEqual(['header', 'rec'])
    const ds = await doc.openDataset('volume')
    expect(ds.descriptor.sampleType).toBe('uint16')
    expect(ds.descriptor.axes.map((a) => [a.id, a.length])).toEqual([
      ['x', 4],
      ['y', 3],
      ['z', 2],
      ['echo', 2],
      ['dynamic', 2],
    ])
    expect(ds.descriptor.axes[3]).toMatchObject({
      unit: 'ms',
      coordinates: { type: 'lookup', values: [10, 20] },
    })
    expect(ds.descriptor.axes[4]).toMatchObject({
      unit: 's',
      coordinates: { type: 'lookup', values: [0, 1.5] },
    })
    expect(ds.descriptor.axes[0]).toMatchObject({
      unit: 'mm',
      coordinates: { type: 'linear', origin: 6, step: -2 },
    })
    expect(ds.descriptor.axes[2]).toMatchObject({
      unit: 'mm',
      coordinates: { type: 'linear', origin: 6, step: 4 },
    })
    expect(doc.metadata.parRec).toMatchObject({
      version: '4.2',
      repetitionTimeMs: 1500,
      affine: { space: 'RAS', separable: true },
      images: expect.arrayContaining([
        {
          slice: 2,
          echo: 2,
          dynamic: 2,
          recIndex: 5,
          rescaleSlope: 8,
          rescaleIntercept: -14,
          scaleSlope: 0.25,
        },
      ]),
    })
    expect(reads).toEqual([])
    expect(await read(ds)).toEqual([1161, 1162, 1171, 1172])
    expect(reads).toEqual([
      [130, 4],
      [138, 4],
    ])
    for (let d = 0; d < 2; d++)
      for (let e = 0; e < 2; e++)
        for (let z = 0; z < 2; z++) {
          const start = d * 1000 + e * 100 + z * 50
          expect(await read(ds, request(z, e, d))).toEqual([
            start + 11,
            start + 12,
            start + 21,
            start + 22,
          ])
        }
    await expect(
      read(ds, { ...request(), fixedIndices: request().fixedIndices.slice(1) }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(read(ds, request(1, 2, 0))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('scales independently for each image and identifies the selected convention', async () => {
    const dv = await createParRecReader({ values: 'dv' }).open(context())
    const fp = await createParRecReader({ values: 'fp' }).open(context())
    expect(dv.reader.version).not.toBe(fp.reader.version)
    const shown = await dv.openDataset('volume'),
      physical = await fp.openDataset('volume')
    expect(shown.descriptor.sampleType).toBe('float64')
    expect(physical.descriptor.metadata?.parRec).toMatchObject({ values: 'fp' })
    expect(await read(shown)).toEqual([9274, 9282, 9354, 9362])
    expect(await read(physical)).toEqual([4637, 4641, 4677, 4681])
    expect(await read(shown, request(1, 0, 0))).toEqual([120, 122, 140, 142])
    expect(await read(physical, request(1, 0, 0))).toEqual([240, 244, 280, 284])
  })
  it('supports V4.0 and V4.1 column counts, unsigned bytes and a single echo', async () => {
    for (const [version, count] of [
      ['4', 41],
      ['4.1', 48],
    ] as const) {
      const label = rows((fields) => {
        fields.length = count
        fields[7] = '8'
        fields[2] = String(Number(fields[1]) + 2 * (Number(fields[2]) - 1))
        fields[1] = '1'
        fields[30] = '10'
        fields[31] = '0'
      })
        .replace('V4.2', `V${version}`)
        .replace('echoes : 2', 'echoes : 1')
        .replace('dynamics : 2', 'dynamics : 4')
      const doc = await registry.open(
        context(label, {
          REC: new MemorySource(Uint8Array.from({ length: 96 }, (_, i) => 128 + i)),
        }),
      )
      const ds = await doc.openDataset('volume')
      expect(ds.descriptor.axes[3]).toMatchObject({ id: 'dynamic', coordinates: { type: 'index' } })
      expect(
        await read(ds, {
          ...request(),
          fixedIndices: [
            { axisId: 'z', index: 1 },
            { axisId: 'dynamic', index: 3 },
          ],
        }),
      ).toEqual([193, 194, 197, 198])
    }
  })
  it('preserves oblique geometry and storage axes', async () => {
    const label = rows((fields) => {
      fields[17] = '30'
    }).replace('[degr] : 0 0 0', '[degr] : 0 30 0')
    const doc = await registry.open(context(label))
    expect(doc.datasets[0]?.descriptor.axes.map((a) => a.id)).toEqual([
      'voxel-x',
      'voxel-y',
      'voxel-z',
      'echo',
      'dynamic',
    ])
    expect(doc.metadata.parRec).toMatchObject({
      affine: {
        separable: false,
        matrix: expect.arrayContaining([
          expect.closeTo(-Math.sqrt(3), 10),
          expect.closeTo(1.5, 10),
        ]),
      },
    })
  })
  it('maps sagittal and coronal planes to signed RAS axes', async () => {
    for (const orientation of ['2', '3']) {
      const label = rows((fields) => {
        fields[25] = orientation
        fields[20] = '8'
        if (orientation === '2') fields[21] = fields[0] === '1' ? '-1' : '-5'
        else fields[19] = fields[0] === '1' ? '-1' : '3'
      })
      const doc = await registry.open(context(label))
      expect(doc.datasets[0]?.descriptor.axes.slice(0, 3).map((a) => a.id)).toEqual(
        orientation === '2' ? ['y', 'z', 'x'] : ['x', 'z', 'y'],
      )
    }
  })
  it('rejects incomplete, duplicate or out-of-range records and bad numeric fields', async () => {
    for (const text of [
      par.replace(/^1 .+$/mu, ''),
      par.replace('2 2 2 1 0 2 5', '2 2 1 1 0 2 5'),
      par.replace('2 2 2 1 0 2 5', '2 2 2 1 0 2 7'),
      par.replace('2 2 2 1 0 2 5', '2 2 2 1 0 2 8'),
      par.replace('0.25', 'NaN'),
      par.replace('0.25', '0.25 3'),
      par.replace('0.25', '1e999'),
    ])
      await expect(registry.open(context(text))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const zero = context(par.replace('0.25', '0'))
    await expect(createParRecReader({ values: 'fp' }).open(zero)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    expect((await registry.open(zero)).datasets[0]?.descriptor.sampleType).toBe('uint16')
  })
  it('rejects missing, ambiguous and truncated REC companions', async () => {
    for (const files of [
      {},
      { REC: new MemorySource(rec), rec: new MemorySource(rec) },
      { REC: new MemorySource(rec.subarray(0, -1)) },
    ])
      await expect(registry.open(context(par, files))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
  })
  it('rejects mixed geometry and unsupported layouts, and bounds header reads', async () => {
    for (const text of [
      par.replace('V4.2', 'V3'),
      par.replace('16 100', '32 100'),
      par.replace('100 4 3', '100 5 3'),
      par.replace('1 10 -3', '1 8 -3'),
      par.replace('cardiac phases : 1', 'cardiac phases : 3'),
    ])
      await expect(registry.open(context(text))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    await expect(
      parRecReader.open({
        primary: {
          id: 'big',
          source: {
            size: 8388609,
            async read() {
              throw Error('unexpected read')
            },
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect((await parRecReader.probe(context('unrelated text'))).confidence).toBe(0)
  })
})
