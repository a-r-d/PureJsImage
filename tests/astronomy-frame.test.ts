import { expect, it, vi } from 'vitest'
import { asAstroSource, astroPlane } from '../src/scientific/astronomy/frame.ts'
import { openFits } from '../src/scientific/formats/fits.ts'
import { encodeFits } from '../src/scientific/formats/fits-writer.ts'

const region = { x: 1, y: 1, width: 2, height: 1 }

it('keeps just the selected FITS plane and region with an explicit finite mask', async () => {
  const file = await openFits(
    await encodeFits({
      dimensions: [3, 2, 2],
      values: Float64Array.of(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, -1.000000000000001, NaN),
    }),
  )
  const image = await file.openImage(0)
  expect(() => astroPlane(image)).toThrow(/non-singleton/)
  const plane = astroPlane(image, { fixedIndices: [{ axisId: 'z', index: 1 }] })
  const before = file.sourceBytesRead
  const frame = await plane.read(region)
  expect(file.sourceBytesRead - before).toBe(16)
  expect(frame.data).toEqual(Float64Array.of(-1.000000000000001, NaN))
  expect(frame.mask).toEqual(Uint8Array.of(1, 0))
  await expect(plane.read(region, AbortSignal.abort())).rejects.toThrow()
  await expect(
    astroPlane(image, { fixedIndices: [{ axisId: 'z', index: 0 }], maxRegionBytes: 17 }).read(
      region,
    ),
  ).rejects.toThrow(/maxRegionBytes/)
})

it('does not silently round 64-bit integers', async () => {
  const file = await openFits(
    await encodeFits({ dimensions: [2, 1], values: BigInt64Array.of(1n, 9007199254740993n) }),
  )
  const image = await file.openImage(0)
  expect(() => astroPlane(image)).toThrow(/64-bit/)
})

it('crops samples and masks together and checks source contracts before processing', async () => {
  const source = asAstroSource({
    width: 3,
    height: 2,
    data: Int16Array.of(1, 2, 3, 4, 5, -7),
    mask: Uint8Array.of(1, 1, 1, 1, 0, 1),
  })
  expect(await source.read(region)).toEqual({
    width: 2,
    height: 1,
    data: Int16Array.of(5, -7),
    mask: Uint8Array.of(0, 1),
  })
  const read = vi.fn(async () => ({ width: 1, height: 1, data: new Float64Array(1) }))
  const bad = asAstroSource({ width: 3, height: 2, read })
  await expect(bad.read({ ...region, x: -1 })).rejects.toThrow()
  expect(read).not.toHaveBeenCalled()
  await expect(bad.read(region)).rejects.toThrow(/dimensions/)
})

it('does not mutate Node Buffer inputs when extracting subregions', async () => {
  const data = Buffer.from([1, 2, 3, 4, 5, 6])
  const mask = Buffer.from([1, 1, 1, 0, 0, 0])
  const frame = await asAstroSource({ width: 3, height: 2, data, mask }).read(region)
  expect(frame.data).toEqual(Uint8Array.of(5, 6))
  expect([...data]).toEqual([1, 2, 3, 4, 5, 6])
  expect([...mask]).toEqual([1, 1, 1, 0, 0, 0])
})
