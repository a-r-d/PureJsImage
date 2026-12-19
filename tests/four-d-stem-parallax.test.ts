import { expect, it } from 'vitest'
import { createGeneratedFourDStemFixture } from '../benchmark/four-d-stem/generated-fixture.ts'
import { previewFourDStemParallax } from '../docs-astro/src/scripts/four-d-stem-parallax.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { mibReader } from '../src/scientific/readers/mib.ts'
import { MemorySource } from '../src/source.ts'

const roles = { navigationX: 'scanX', navigationY: 'scanY', detectorX: 'kx', detectorY: 'ky' }
const geometry = {
  scanStepNm: 1,
  detectorStepPerNm: 10,
  wavelengthNm: 0.002,
  defocusNm: -25,
  centerX: 8,
  centerY: 7,
  radiusPixels: 1,
  upsample: 2 as const,
}

const input = async () => {
  const fixture = createGeneratedFourDStemFixture()
  const document = await mibReader.open({
    primary: { id: 'mib', name: 'synthetic.mib', source: new MemorySource(fixture.mib) },
    companions: {
      async resolve() {
        return { id: 'hdr', name: 'synthetic.hdr', source: new MemorySource(fixture.hdr) }
      },
    },
  })
  return { dataset: await document.openDataset('diffraction'), fixture }
}

it.each([-425, -25, 25, 425])(
  'matches a direct Fourier sum on actual MIB reads at %s nm defocus',
  async (defocusNm) => {
    const { dataset, fixture } = await input()
    const reads: ScientificPlaneReadRequest[] = []
    const observed: ScientificDataset = {
      descriptor: dataset.descriptor,
      readPlane(request) {
        reads.push(request)
        return dataset.readPlane(request)
      },
    }
    const preview = await previewFourDStemParallax(
      observed,
      roles,
      { x: 3, y: 2, width: 2, height: 2 },
      {
        ...geometry,
        defocusNm,
        detectorStepPerNm: 0.5 / (0.002 * Math.abs(defocusNm)),
      },
    )
    expect(preview.width).toBe(4)
    expect(preview.height).toBe(4)
    expect(reads).toHaveLength(4)
    for (const read of reads) {
      expect(read).toMatchObject({ x: 7, y: 6, width: 3, height: 3, displayAxes: ['kx', 'ky'] })
    }
    expect(reads.map(({ fixedIndices }) => fixedIndices.map(({ index }) => index))).toEqual([
      [3, 2],
      [4, 2],
      [3, 3],
      [4, 3],
    ])
    // Eq. (deposit) evaluated directly on the 8 × 8 grid, without scatter, FFT or inverse FFT.
    // Given these calibration values one detector pixel moves exactly one output pixel.
    const shiftSign = Math.sign(defocusNm)
    const raw = (ox: number, oy: number): number => {
      let expected = 0
      for (let fy = -4; fy < 4; fy += 1) {
        for (let fx = -4; fx < 4; fx += 1) {
          const q2 = (fx * fx + fy * fy) / 16
          const flip = Math.sign(Math.sin(Math.PI * 0.002 * defocusNm * q2))
          for (let sy = 0; sy < 2; sy += 1) {
            for (let sx = 0; sx < 2; sx += 1) {
              for (const [dx, dy] of [
                [0, 0],
                [1, 0],
                [-1, 0],
                [0, 1],
                [0, -1],
              ] as const) {
                const arg =
                  (Math.PI / 4) *
                  (fx * (ox - 2 * sx - shiftSign * dx) + fy * (oy - 2 * sy - shiftSign * dy))
                expected += fixture.valueAt(sx + 3, sy + 2, 8 + dx, 7 + dy) * Math.cos(arg) * flip
              }
            }
          }
        }
      }
      return expected / 64
    }
    for (let oy = 0; oy < 4; oy += 1) {
      for (let ox = 0; ox < 4; ox += 1) {
        expect(preview.pixels[oy * 4 + ox]).toBeCloseTo(raw(ox, oy), 8)
      }
    }
  },
)

it('rejects unsafe calibration before any detector reads and honors cancellation between reads', async () => {
  const { dataset } = await input()
  let reads = 0
  const abort = new AbortController()
  const observed: ScientificDataset = {
    descriptor: dataset.descriptor,
    async *readPlane(request) {
      reads += 1
      yield* dataset.readPlane(request)
      abort.abort()
    },
  }
  const region = { x: 0, y: 0, width: 2, height: 2 }
  await expect(
    previewFourDStemParallax(observed, roles, region, { ...geometry, defocusNm: 0 }),
  ).rejects.toThrow('nonzero defocus')
  await expect(
    previewFourDStemParallax(observed, roles, region, { ...geometry, defocusNm: 50_000 }),
  ).rejects.toThrow('numerical bounds')
  expect(reads).toBe(0)
  await expect(
    previewFourDStemParallax(observed, roles, region, geometry, abort.signal),
  ).rejects.toThrow()
  expect(reads).toBe(1)
})
