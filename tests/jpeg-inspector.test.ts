import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { inspectJpeg } from '../docs-astro/src/utils/jpeg-inspector.ts'

const fixture = async (name: string) =>
  new Blob([await readFile(`benchmark/corpus/files/jpeg-reference/generated-${name}.jpg`)])

test('frame markers distinguish sequential multi-scan from progressive JPEG', async () => {
  for (const [name, mode] of [
    ['sequential-multiscan', 'Baseline'],
    ['progressive', 'Progressive'],
    ['sof1-8bit', 'Extended sequential'],
  ] as const) {
    const file = await fixture(name)
    const report = await inspectJpeg(file)
    expect(report).toMatchObject({ mode, width: 37, height: 23 })
    if (name !== 'sof1-8bit') expect(report.scans.length).toBeGreaterThan(1)
    const bytes = [...report.markers, ...report.scans].reduce((sum, part) => sum + part.bytes, 0)
    expect(bytes).toEqual(file.size)
  }
})

test('reports uncommon subsampling and separate bytes after the end marker', async () => {
  const report = await inspectJpeg(new Blob([await fixture('yuv411'), 'extra']))
  expect(report).toMatchObject({ sampling: '4:1:1', trailingBytes: 5 })
  expect(await inspectJpeg(await fixture('yuv440'))).toMatchObject({ sampling: '4:4:0' })
})

test('rejects malformed scans, missing end markers and excessive segment counts', async () => {
  const file = await fixture('progressive')
  await expect(inspectJpeg(file.slice(0, -2))).rejects.toThrow(/end marker/)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const scan = (await inspectJpeg(file)).markers.find((marker) => marker.name === 'SOS')
  if (!scan) throw new Error('Expected an SOS marker')
  bytes[scan.offset + 4] = 0
  await expect(inspectJpeg(new Blob([bytes]))).rejects.toThrow(/scan header/)
  const comments = new Blob(Array(513).fill(new Uint8Array([0xff, 0xfe, 0, 2])))
  await expect(inspectJpeg(new Blob([file.slice(0, 2), comments, file.slice(2)]))).rejects.toThrow(
    /512 markers/,
  )
})

test('bounds frame area and only exposes known signatures from metadata', async () => {
  const file = await fixture('progressive')
  const payload = new TextEncoder().encode('http://ns.adobe.com/xap/1.0/\0Private field value')
  const app1 = new Uint8Array([0xff, 0xe1, 0, 2 + payload.length])
  const report = await inspectJpeg(new Blob([file.slice(0, 2), app1, payload, file.slice(2)]))
  expect(report.markers[1]?.label).toBe('XMP')
  expect(JSON.stringify(report)).not.toContain('Private field value')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const frame = (await inspectJpeg(file)).markers.find((marker) => marker.name === 'SOF2')
  if (!frame) throw new Error('Expected a SOF2 marker')
  bytes.fill(0xff, frame.offset + 5, frame.offset + 9)
  await expect(inspectJpeg(new Blob([bytes]))).rejects.toThrow(/maxPixels/)
})
