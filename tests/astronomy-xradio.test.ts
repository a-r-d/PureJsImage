import { expect, it } from 'vitest'
import { createScientificPathContext } from '../src/scientific/node.ts'
import { openXradioImage } from '../src/scientific/readers/astro-zarr.ts'

const context = (name = 'xradio') =>
  createScientificPathContext(`tests/fixtures/astro-zarr/${name}.zarr/.zgroup`, {
    readerId: 'purejsimage/astro-zarr',
  })
it('reads a schema-checked XRADIO 1.4.0 cube, beam and boolean mask by sky region', async () => {
  const sky = await openXradioImage(await context())
  expect(sky.axes[2]?.coordinates).toEqual({ type: 'labels', values: ['I', 'Q'] })
  expect(sky.axes[1]?.coordinates).toEqual({ type: 'lookup', values: [1e9, 1.001e9] })
  const source = await sky.plane({ frequency: 1, time: 0, polarization: 1 })
  expect(source.beam).toEqual({ major: 0.001, minor: 0.0005, pa: 0.2 })
  const region = { x: 1, y: 1, width: 3, height: 2 }
  const frame = await source.read(region)
  expect(frame.data).toEqual(Float32Array.of(40, 43, 46, 41, 44, 47))
  expect(frame.mask).toEqual(Uint8Array.of(1, 0, 1, 1, 1, 1))
  await expect(source.read(region, AbortSignal.abort())).rejects.toThrow()
  await sky.close()
  await expect(source.read(region)).rejects.toThrow()
})
it('does not infer XRADIO schema from SKY or dimension names alone', async () => {
  await expect(openXradioImage(await context('sky'))).rejects.toThrow(/0.0.4/)
  await expect(openXradioImage(await context(), { group: 'absent' })).rejects.toThrow()
})
