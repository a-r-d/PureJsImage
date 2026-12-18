import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { readSentinel1IwRegion, sentinel1Reader } from '../src/scientific/readers/sentinel1.ts'
import { iwExample, iwFixture } from './helpers/iw.ts'
import { iwStem, slcContext } from './helpers/stripmap.ts'

const xml = readFileSync(`tests/fixtures/iw-pair/${iwStem}.xml`, 'utf8')
it('keeps swaths separate, removes the duplicate time and interpolates calibration in range and azimuth', async () => {
  const sample = await iwExample(xml)
  expect(sample.ids).toEqual(['IW1-VV', 'IW2-VV', 'IW3-VV'])
  expect(sample.lines).toEqual([1, 2, 4])
  expect(sample.iq).toEqual([10, 0, 14, 47, -202, 12, 501, -13, 10, 0, 14, 47])
  expect(sample.power).toEqual(
    Array.from(
      new Float32Array([
        100 / 3.5 ** 2,
        2405 / 4.5 ** 2,
        40948 / 4 ** 2,
        251170 / 5 ** 2,
        100 / 4.5 ** 2,
        2405 / 5.5 ** 2,
      ]),
    ),
  )
})
it('masks invalid cells, keeps the original signed samples accessible, rejects past the debursted grid', async () => {
  const doc = await sentinel1Reader.open(slcContext(iwFixture(xml)))
  const ds = await doc.openDataset('IW3-VV')
  expect(ds.descriptor.axes[1]?.length).toBe(6)
  expect(ds.descriptor.metadata?.deburstedHeight).toBe(5)
  const q = { x: 0, y: 0, width: 3, height: 1 }
  const first = await readSentinel1IwRegion(ds, q)
  expect([...first.valid]).toEqual([0, 0, 1])
  expect([...first.beta0]).toEqual([NaN, NaN, 4])
  expect(first.gamma0[2]).toBe(1)
  await expect(readSentinel1IwRegion(ds, { ...q, y: 5 })).rejects.toThrow()
  await expect(readSentinel1IwRegion(ds, { ...q, signal: AbortSignal.abort() })).rejects.toThrow()
})
it('rejects mixed swaths, malformed tables and incomplete manifests', async () => {
  for (const [prefix, from, to] of [
    ['manifest', 'mc3 ma3', 'mc2 ma3'],
    ['annotation/calibration/', '>IW1<', '>IW3<'],
    ['annotation/calibration/', '2 6', '0 6'],
    ['annotation/calibration/', '0 4', '0 3'],
    ['annotation/s1a', '01.000000', '03.000000'],
  ] as const) {
    const files = iwFixture(xml)
    for (const [name, bytes] of files)
      if (name.startsWith(prefix))
        files.set(name, new TextEncoder().encode(new TextDecoder().decode(bytes).replace(from, to)))
    await expect(sentinel1Reader.open(slcContext(files))).rejects.toThrow()
  }
})
