import { expect, it, vi } from 'vitest'
import { asAstroSource, astroPlane } from '../src/scientific/astronomy/frame.ts'
import { aperturePhotometry } from '../src/scientific/astronomy/photometry.ts'
import { openFits } from '../src/scientific/formats/fits.ts'
import { encodeFits } from '../src/scientific/formats/fits-writer.ts'
import { enviReader } from '../src/scientific/readers/envi.ts'
import { MemorySource } from '../src/source.ts'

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

it('masks a decimal ENVI no-data value at float32 precision before photometry', async () => {
  const header = new TextEncoder().encode(`ENVI
samples = 2
lines = 1
bands = 1
file type = ENVI Standard
data type = 4
interleave = bsq
byte order = 0
data ignore value = -9999.9
`)
  const data = new DataView(new ArrayBuffer(8))
  data.setFloat32(0, 1, true)
  data.setFloat32(4, -9999.9, true)
  const doc = await enviReader.open({
    primary: { id: 'header', name: 'scene.hdr', source: new MemorySource(header) },
    companions: {
      resolve: async () => ({ id: 'data', name: 'scene', source: new MemorySource(data.buffer) }),
    },
  })
  const frame = await astroPlane(await doc.openDataset('raster')).read({
    x: 0,
    y: 0,
    width: 2,
    height: 1,
  })
  expect(frame.mask).toEqual(Uint8Array.of(1, 0))
  expect(aperturePhotometry(frame, { x: 0.5, y: 0, radius: 2 }).flux).toBe(1)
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
