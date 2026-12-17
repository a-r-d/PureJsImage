import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { chgcarReader } from '../src/scientific/readers/chgcar.ts'
import { openDxReader } from '../src/scientific/readers/opendx.ts'
import { xsfReader } from '../src/scientific/readers/xsf.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = (name: string) =>
  readFileSync(`tests/fixtures/scientific-containers/${name}`, 'utf8')
const charge = fixture('charge.chgcar')
const fields = fixture('fields.xsf')
const dx = fixture('regular.dx')
const registry = new ScientificReaderRegistry([chgcarReader, xsfReader, openDxReader])
const context = (text: string, name: string) => ({
  primary: { id: 'input', name, source: new MemorySource(new TextEncoder().encode(text)) },
})

const plane = async (
  dataset: ScientificDataset,
  axes: readonly [string, string],
  fixed: string,
  index: number,
) => {
  const values: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: axes,
    fixedIndices: [{ axisId: fixed, index }],
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let row = 0; row < block.height; row++)
      for (let col = 0; col < block.width; col++)
        values.push(view.getFloat64(row * block.stride + col * 8))
    block.release?.()
  }
  return values
}

describe('VASP CHGCAR', () => {
  it('preserves the signed X-fastest primary samples and derives physical density and integral', async () => {
    const doc = await registry.open(context(charge, 'CHGCAR'))
    expect(doc.datasets.map(({ id }) => id)).toEqual(['field'])
    const field = await doc.openDataset('field')
    expect(field.descriptor).toMatchObject({
      sampleType: 'float64',
      axes: [
        { id: 'x', length: 3, unit: 'angstrom', coordinates: { step: 1 } },
        {
          id: 'y',
          length: 2,
          coordinates: { step: Math.hypot(0.5, 1) },
          calibration: { kind: 'derived', resourceId: 'input' },
        },
        { id: 'z', length: 2, coordinates: { step: 2 } },
      ],
      metadata: {
        chgcar: {
          origin: [0, 0, 0],
          latticeVectors: [
            [3, 0, 0],
            [1, 2, 0],
            [0, 0, 4],
          ],
          gridVectors: [
            [1, 0, 0],
            [0.5, 1, 0],
            [0, 0, 2],
          ],
          species: ['Li'],
          speciesCounts: [1],
          atomicPositions: [[2, 1, 1]],
          cellVolume: 24,
          electronCount: 2,
          densityScale: 1 / 24,
          densityUnit: '1/Å³',
          trailingData: true,
        },
      },
    })
    const first = await plane(field, ['x', 'y'], 'z', 0)
    const second = await plane(field, ['x', 'y'], 'z', 1)
    expect(first).toEqual([-1, 0, 1, 2, 3, 4])
    expect(second).toEqual([0, 1, 2, 3, 4, 5])
    const densities = [...first, ...second].map((n) => n / 24)
    expect(densities.reduce((total, n) => total + n * 2, 0)).toBeCloseTo(2, 12)
    expect(await plane(field, ['z', 'y'], 'x', 1)).toEqual([0, 1, 3, 4])
  })

  it('handles VASP 4 counts, anisotropic Cartesian scaling and no PAW suffix', async () => {
    const text = `VASP 4
2 3 4
1 0 0
0 1 0
0 0 1
1
Cartesian
0.5 0.5 0.5

2 1 2
1 2 3 4`
    const doc = await registry.open(context(text.replaceAll('\n', '\r\n'), 'sample.chgcar'))
    expect(doc.metadata.chgcar).toMatchObject({
      atomicPositions: [[1, 1.5, 2]],
      cellVolume: 24,
      electronCount: 2.5,
      trailingData: false,
      gridVectors: [
        [1, 0, 0],
        [0, 3, 0],
        [0, 0, 2],
      ],
    })
    expect(await plane(await doc.openDataset('field'), ['x', 'z'], 'y', 0)).toEqual([1, 2, 3, 4])
  })

  it.each([
    [' -24', ' 0', 'INVALID_INPUT'],
    [' 0 0 2', ' 0 0 0', 'INVALID_INPUT'],
    [' Li', ' Li H', 'INVALID_INPUT'],
    [' 3 2 2', ' 65536 65536 65536', 'LIMIT_EXCEEDED'],
    ['4.0 5.0', '4.0 5.0 6.0', 'INVALID_INPUT'],
    ['0.5 0.5 0.25 T T T', '0.5 0.5 0.25 T T', 'INVALID_INPUT'],
  ])('rejects invalid structure or counts for %s', async (a, b, code) => {
    await expect(chgcarReader.open(context(charge.replace(a, b), 'CHGCAR'))).rejects.toMatchObject({
      code,
    })
  })
})

describe('XCrySDen XSF', () => {
  it('selects named grids and retains repeated endpoints and full skewed spans', async () => {
    const doc = await registry.open(context(fields, 'example.xsf'))
    expect(doc.datasets.map(({ id }) => id)).toEqual(['rho', 'potential'])
    const rho = await doc.openDataset('rho')
    expect(rho.descriptor.metadata?.xsf).toMatchObject({
      block: 'cell',
      name: 'rho',
      origin: [0.5, -2, 3],
      gridCounts: [3, 3, 2],
      spanningVectors: [
        [2, 0, 0],
        [1, 4, 0],
        [0, 0, 1],
      ],
      gridVectors: [
        [1, 0, 0],
        [0.5, 2, 0],
        [0, 0, 1],
      ],
      lengthUnit: 'angstrom',
      loopOrder: ['z', 'y', 'x'],
    })
    expect(rho.descriptor.axes[1]?.coordinates).toEqual({
      type: 'linear',
      origin: 0,
      step: Math.hypot(0.5, 2),
    })
    for (const z of [0, 1])
      expect(await plane(rho, ['x', 'y'], 'z', z)).toEqual([1, 2, 1, 3, 4, 3, 1, 2, 1])
    const potential = await doc.openDataset('potential')
    expect(await plane(potential, ['y', 'x'], 'z', 0)).toEqual([
      -1.25, -3, -1.25, -2, -4, -2, -1.25, -3, -1.25,
    ])
  })

  it('handles a Fortran exponent split across bounded reads', async () => {
    const pos = fields.indexOf('-1.25D+00')
    const prefix = `#${' '.repeat(65536 - pos - 8)}\n`
    const input = context(prefix + fields, 'field.xsf')
    const reads: number[] = []
    const source: ImageSource = {
      size: input.primary.source.size,
      read(offset, length, options) {
        reads.push(length)
        return input.primary.source.read(offset, length, options)
      },
    }
    const doc = await xsfReader.open({ primary: { ...input.primary, source } })
    const grid = await doc.openDataset('potential')
    expect((await plane(grid, ['x', 'y'], 'z', 0))[0]).toBe(-1.25)
    expect(reads.length).toBeGreaterThan(1)
    expect(Math.max(...reads)).toBeLessThanOrEqual(65536)
  })

  it.each([
    ['3 3 2', '3 3 1', 'UNSUPPORTED_OPERATION'],
    ['_potential', '_rho', 'INVALID_INPUT'],
    ['END_DATAGRID_3D', 'EXTRA', 'INVALID_INPUT'],
    ['BEGIN_BLOCK_DATAGRID_3D', 'BEGIN_BLOCK_BANDGRID_3D', 'UNSUPPORTED_OPERATION'],
    ['END_BLOCK_DATAGRID_3D', '', 'TRUNCATED_INPUT'],
  ])('rejects an invalid XSF grid at %s', async (a, b, code) => {
    await expect(xsfReader.open(context(fields.replace(a, b), 'bad.xsf'))).rejects.toMatchObject({
      code,
    })
  })
})

describe('OpenDX', () => {
  it('reads Z-fastest point values and keeps signed deltas, origin and units', async () => {
    const doc = await registry.open(context(dx, 'probe.dx'))
    const dataset = await doc.openDataset('field')
    expect(dataset.descriptor).toMatchObject({
      axes: [
        { id: 'x', unit: 'angstrom', coordinates: { origin: -1, step: 0.75 } },
        { id: 'y', unit: 'angstrom', coordinates: { origin: 0.25, step: 1.5 } },
        { id: 'z', unit: 'angstrom', coordinates: { origin: 0.5, step: -1 } },
      ],
      components: [{ unit: 'kT/e' }],
      metadata: {
        openDx: {
          arrayType: 'double',
          name: 'electrostatic potential',
          association: 'positions',
          gridVectors: [
            [0.75, 0, 0],
            [0, 1.5, 0],
            [0, 0, -1],
          ],
          loopOrder: ['x', 'y', 'z'],
        },
      },
    })
    expect(await plane(dataset, ['x', 'y'], 'z', 0)).toEqual([-3, 7, 15, 4, 9, 17])
    expect(await plane(dataset, ['z', 'y'], 'x', 1)).toEqual([7, 8, 9, 10])
    expect(await plane(dataset, ['z', 'x'], 'y', 0)).toEqual([-3, -2, 7, 8, 15, 16])
  })

  it('reads a skew grid ending at the last number without assigning a default unit', async () => {
    const data = dx
      .slice(0, dx.indexOf('attribute "dep"'))
      .trimEnd()
      .replace('0 1.5 0', '0.25 1.5 0')
      .replace('attribute "units" string "angstrom"', '')
      .replace('double rank 0', 'float')
    const doc = await openDxReader.open(context(data, 'skew.dx'))
    const grid = await doc.openDataset('field')
    expect(grid.descriptor.axes[0]?.unit).toBeUndefined()
    expect(grid.descriptor.axes[1]?.coordinates).toEqual({
      type: 'linear',
      origin: 0,
      step: Math.hypot(0.25, 1.5),
    })
    expect(await plane(grid, ['x', 'y'], 'z', 1)).toEqual([-2, 8, 16, 5, 10, 18])
  })

  it.each([
    ['items 12', 'items 13', 'INVALID_INPUT'],
    ['rank 0', 'rank 1 shape 3', 'UNSUPPORTED_OPERATION'],
    ['gridconnections counts 3', 'gridconnections counts 4', 'INVALID_INPUT'],
    ['0 0 -1', '0 1 0', 'INVALID_INPUT'],
    ['data follows', 'binary data follows', 'UNSUPPORTED_OPERATION'],
    ['"dep" string "positions"', '"dep" string "connections"', 'UNSUPPORTED_OPERATION'],
    ['"data" value 3', '"data" value 1', 'INVALID_INPUT'],
    ['17 18', '17 18 19', 'INVALID_INPUT'],
    ['17 18', '17 NaN', 'INVALID_INPUT'],
  ])('rejects an invalid scalar field at %s', async (a, b, code) => {
    await expect(openDxReader.open(context(dx.replace(a, b), 'test.dx'))).rejects.toMatchObject({
      code,
    })
  })
})

describe('scalar text limits', () => {
  it('rejects binary or excessive input and honors cancellation', async () => {
    const primary = context('x', 'sample.xsf').primary
    const large: ImageSource = {
      size: 268435457,
      async read() {
        throw new Error('Unexpected read')
      },
    }
    for (const reader of [openDxReader, chgcarReader, xsfReader]) {
      await expect(reader.open({ primary: { ...primary, source: large } })).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
      await expect(reader.open({ primary, signal: AbortSignal.abort() })).rejects.toMatchObject({
        name: 'AbortError',
      })
      await expect(reader.open(context('\0', 'binary'))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
      expect((await reader.probe(context('not a field', 'sample.bin'))).confidence).toBe(0)
    }
  })
})
