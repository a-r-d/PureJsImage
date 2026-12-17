import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { compareReference } from '../benchmark/scientific-readers/references/compare.ts'
import { cziReader } from '../src/scientific/readers/czi.ts'
import { MemorySource } from '../src/source.ts'

it('checks native bytes and sample tolerances independently for a two-tile CZI reference', async () => {
  const source = new MemorySource(readFileSync('tests/fixtures/scientific-containers/mosaic.czi'))
  const doc = await cziReader.open({ primary: { id: 'slide', name: 'mosaic.czi', source } })
  try {
    const image = await doc.openDataset('scene-0')
    const whole = {
      selection: { displayAxes: ['x', 'y'], fixedIndices: [] },
      sampleType: 'uint16',
      // SHA-256 of 1 through 10 as interleaved big-endian uint16.
      expected: '465ec92a389930d4136a28539b6be90545a4ea14a4b3d210cb0bcf4b1e220105',
    } as const
    await expect(compareReference(image, whole)).resolves.toBe(10)
    await expect(compareReference(image, { ...whole, expected: '0'.repeat(64) })).rejects.toThrow(
      'Digest',
    )
    const crop = {
      ...whole,
      selection: { ...whole.selection, x: 2, y: 1, width: 2, height: 1 },
      expected: [8, 10],
    }
    await expect(compareReference(image, crop)).rejects.toThrow('Sample 1 was 9')
    await expect(compareReference(image, { ...crop, tolerance: 1 })).resolves.toBe(2)
  } finally {
    await doc.close?.()
  }
})
