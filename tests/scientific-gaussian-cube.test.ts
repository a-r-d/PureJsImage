import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import {
  createGaussianCubeReader,
  gaussianCubeReader,
} from '../src/scientific/readers/gaussian-cube.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = readFileSync('tests/fixtures/scientific-containers/field.cube', 'utf8')
const encoder = new TextEncoder()
const context = (text: string, name = 'field.cube') => ({
  primary: { id: 'primary', name, source: new MemorySource(encoder.encode(text)) },
})

const plane = async (
  dataset: ScientificDataset,
  displayAxes: readonly [string, string],
  axisId: string,
  index: number,
  region?: { x: number; y: number; width: number; height: number },
) => {
  const output: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes,
    fixedIndices: [{ axisId, index }],
    ...region,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let row = 0; row < block.height; row++) {
      for (let col = 0; col < block.width; col++)
        output.push(view.getFloat64(row * block.stride + col * 8))
    }
    block.release?.()
  }
  return output
}

const aligned = `An orbital
Computed field
-1 -1.5 0.25 3
2 -0.5 0 0
2 0 1 0
2 0 0 0.125
6 5.5 1.0 0.0 -1.5
1 9
-1.25D+00 -2d-1 .3 4.
-5 -6 7 8`

describe('Gaussian Cube scalar volumes', () => {
  it('retains the skewed lattice, signed values and atomic geometry in file coordinates', async () => {
    const registry = new ScientificReaderRegistry([gaussianCubeReader])
    const doc = await registry.open(context(fixture))
    expect(doc.datasets.map((d) => d.id)).toEqual(['field'])
    const dataset = await doc.openDataset('field')
    expect(dataset.descriptor.sampleType).toBe('float64')
    expect(dataset.descriptor.axes.map((a) => [a.id, a.length])).toEqual([
      ['x', 3],
      ['y', 2],
      ['z', 4],
    ])
    expect(dataset.descriptor.axes[0]).toMatchObject({
      unit: 'bohr',
      coordinates: { type: 'linear', origin: 0, step: Math.hypot(1, 0.25) },
      calibration: { kind: 'derived', resourceId: 'primary' },
    })
    expect(dataset.descriptor.metadata?.gaussianCube).toMatchObject({
      origin: [0.5, -2, 3],
      gridVectors: [
        [1, 0.25, 0],
        [0, 2, 0.5],
        [0, 0, -0.5],
      ],
      lengthUnit: 'bohr',
      loopOrder: ['x', 'y', 'z'],
      atoms: [
        { atomicNumber: 8, charge: 7.5, position: [-0.25, 0.1, 1] },
        { atomicNumber: 1, charge: 0.5, position: [0.75, 0.2, -1.5] },
      ],
    })
    expect(await plane(dataset, ['x', 'y'], 'z', 0)).toEqual([-12, -4, 4, -8, 0, 8])
    expect(await plane(dataset, ['x', 'y'], 'z', 3)).toEqual([-9, -1, 7, -5, 3, 11])
    expect(await plane(dataset, ['z', 'x'], 'y', 1, { x: 2, y: 1, width: 2, height: 2 })).toEqual([
      2, 3, 10, 11,
    ])
    expect(await plane(dataset, ['y', 'z'], 'x', 0)).toEqual([-12, -8, -11, -7, -10, -6, -9, -5])
  })

  it('handles an orbital ID, signed axis steps, CRLF and Fortran exponents', async () => {
    const doc = await gaussianCubeReader.open(
      context(aligned.replaceAll('\n', '\r\n'), 'orbital.cub'),
    )
    const dataset = await doc.openDataset('field')
    expect(dataset.descriptor.axes[0]).toMatchObject({
      unit: 'bohr',
      coordinates: { type: 'linear', origin: -1.5, step: -0.5 },
      calibration: { kind: 'embedded', resourceId: 'primary' },
    })
    expect(doc.metadata.gaussianCube).toMatchObject({ orbitalId: 9 })
    expect(await plane(dataset, ['z', 'y'], 'x', 0)).toEqual([-1.25, -0.2, 0.3, 4])
  })

  it('uses declared storage order while keeping each axis bound to its grid vector', async () => {
    const reordered = fixture.replace(
      'OUTER LOOP: X, MIDDLE LOOP: Y, INNER LOOP: Z',
      'OUTER LOOP: Z, MIDDLE LOOP: Y, INNER LOOP: X',
    )
    const doc = await gaussianCubeReader.open(context(reordered))
    const dataset = await doc.openDataset('field')
    expect(await plane(dataset, ['x', 'y'], 'z', 1)).toEqual([-6, -5, -4, -3, -2, -1])
    expect(await plane(dataset, ['y', 'x'], 'z', 3)).toEqual([6, 9, 7, 10, 8, 11])
    expect(doc.metadata.gaussianCube).toMatchObject({ loopOrder: ['z', 'y', 'x'] })
  })

  it('documents the all-negative count convention and can preserve Bohr units without rescaling', async () => {
    const text = aligned.replaceAll('\n2 ', '\n-2 ')
    const doc = await gaussianCubeReader.open(context(text))
    expect(doc.datasets[0]?.descriptor.axes[0]?.unit).toBe('angstrom')
    const bohr = createGaussianCubeReader({ negativeGridUnit: 'bohr' })
    const overridden = await bohr.open(context(text))
    expect(overridden.metadata.gaussianCube).toMatchObject({
      lengthUnit: 'bohr',
      gridCounts: [-2, -2, -2],
      origin: [-1.5, 0.25, 3],
    })
  })

  it('carries a partial numeric token between bounded input windows', async () => {
    const header = 'Comment\nField\n0 0 0 0\n1 1 0 0\n1 0 1 0\n2 0 0 1\n'
    const data = encoder.encode(`${header.padEnd(65533)}-1.25E+2 3.5`)
    const reads: number[] = []
    const source: ImageSource = {
      size: data.length,
      async read(offset, length) {
        reads.push(length)
        return data.subarray(offset, offset + length)
      },
    }
    const doc = await gaussianCubeReader.open({ primary: { id: 'field', source } })
    expect(await plane(await doc.openDataset('field'), ['z', 'x'], 'y', 0)).toEqual([-125, 3.5])
    expect(reads).toEqual([65536, data.length - 65536])
  })

  it('skips unrelated names and rejects color lookup tables with the same extension', async () => {
    const lookup = 'TITLE "film"\nLUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n'
    expect((await gaussianCubeReader.probe(context(lookup))).confidence).toBe(0)
    const source: ImageSource = {
      size: 1024,
      async read() {
        throw new Error('Unexpected read')
      },
    }
    expect(
      (await gaussianCubeReader.probe({ primary: { id: 'a', name: 'other.bin', source } }))
        .confidence,
    ).toBe(0)
  })

  it.each([
    [fixture.replace('3.0 1', '3.0 2'), 'UNSUPPORTED_OPERATION'],
    [aligned.replace('1 9\n', '2 8 9\n'), 'UNSUPPORTED_OPERATION'],
    [fixture.replace('INNER LOOP: Z', 'INNER LOOP: Y'), 'INVALID_INPUT'],
    [fixture.replace('4 0.0 0.0 -0.5', '4 1.0 0.25 0.0'), 'INVALID_INPUT'],
    [aligned.replace('2 0 1 0', '-2 0 1 0'), 'INVALID_INPUT'],
    [aligned.replace('6 5.5', '6 nan'), 'INVALID_INPUT'],
    [aligned.replace('7 8', '7'), 'TRUNCATED_INPUT'],
    [aligned.replace('7 8', '7 8 9'), 'INVALID_INPUT'],
    [aligned.replace('7 8', '7 1D+999'), 'INVALID_INPUT'],
    [aligned.replace('7 8', '7 0x12'), 'INVALID_INPUT'],
    [aligned.replace('7 8', `7 ${'1'.repeat(129)}`), 'LIMIT_EXCEEDED'],
    [aligned.replace('2 0 1 0', '99999999999999 0 1 0'), 'LIMIT_EXCEEDED'],
  ] as const)('rejects malformed or unsupported input %#', async (text, code) => {
    await expect(gaussianCubeReader.open(context(text))).rejects.toMatchObject({ code })
  })

  it('enforces configured text, atom and decoded byte limits', async () => {
    for (const limits of [{ maxInputBytes: 20 }, { maxAtoms: 1 }, { maxDecodedBytes: 191 }]) {
      await expect(
        createGaussianCubeReader({ limits }).open(context(fixture)),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    }
    expect(() => createGaussianCubeReader({ limits: { maxAtoms: 0 } })).toThrow(/positive/)
  })
})
