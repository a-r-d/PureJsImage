import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { readModisVegetation } from '../src/geo/readers/geotiff.ts'
import { readSatelliteTemperature } from '../src/geo/readers/netcdf4.ts'
import { MemorySource } from '../src/source.ts'

function input(file: string) {
  const bytes = readFileSync(`tests/fixtures/earth-observation/${file}`)
  return { primary: { id: file, source: new MemorySource(bytes) } }
}
const window = { x: 1, y: 1, width: 5, height: 2 }
test('keeps signed SLSTR values, applies offsets and masks fill before unpacking', async () => {
  const r = await readSatelliteTemperature(input('slstr.nc'), window)
  expect(r.product).toBe('sentinel3-slstr-lst')
  expect([...r.raw]).toEqual([-1, 0, 1, 32767, -32768, -32767, -1, 0, 1, 32767])
  expect([...r.values]).toEqual([
    199.875,
    200,
    200.125,
    4295.875,
    NaN,
    -3895.875,
    199.875,
    200,
    200.125,
    4295.875,
  ])
})
test('checks VIIRS validity before calibration across chunk boundaries', async () => {
  const r = await readSatelliteTemperature(input('viirs.nc'), window)
  expect(r.product).toBe('viirs-lst')
  expect([...r.valid]).toEqual([1, 1, 1, 0, 0, 0, 1, 1, 1, 0])
  expect([...r.values]).toEqual([525, 537.5, 3775, NaN, NaN, NaN, 525, 537.5, 3775, NaN])
})
test('keeps GOES fill and out-of-range signed storage distinct from valid zero', async () => {
  const r = await readSatelliteTemperature(input('abi.nc'), window)
  expect(r.product).toBe('goes-abi-c13')
  expect([...r.raw]).toEqual([0, 1, 4095, 4096, -1, -2, 0, 1, 4095, 4096])
  expect([...r.values]).toEqual([200, 200.125, 711.875, NaN, NaN, NaN, 200, 200.125, 711.875, NaN])
})
test('uses the MOD13Q1 divisor and preserves negative indices across tiles', async () => {
  const r = await readModisVegetation(input('control.tif'), { x: 509, y: 511, width: 7, height: 1 })
  expect([...r.raw]).toEqual([-3000, -2001, -2000, 0, 1279, 10000, 10001])
  expect([...r.values]).toEqual([NaN, NaN, Math.fround(-0.2), 0, Math.fround(0.1279), 1, NaN])
})
test('rejects unrelated products, cancellation and invalid or oversized windows', async () => {
  await expect(readModisVegetation(input('control.tif'), { ...window, x: 4799 })).rejects.toThrow()
  await expect(readSatelliteTemperature(input('abi.nc'), { ...window, y: 2 })).rejects.toThrow()
  for (const read of [readModisVegetation, readSatelliteTemperature]) {
    await expect(
      read({ ...input('abi.nc'), signal: AbortSignal.abort() }, window),
    ).rejects.toThrow()
    await expect(read(input('abi.nc'), { ...window, width: 1048577 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  }
  const bad = readFileSync('tests/fixtures/earth-observation/control.tif')
  const at = bad.indexOf('MOD13Q1.061')
  expect(at).toBeGreaterThan(0)
  bad[at] = 0x58
  await expect(
    readModisVegetation({ primary: { id: 'wrong', source: new MemorySource(bad) } }, window),
  ).rejects.toThrow()
})
