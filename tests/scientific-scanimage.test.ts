import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { scanImageReader } from '../src/scientific/readers/scanimage.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = (name = 'scanimage.tif') =>
  readFileSync(`tests/fixtures/scientific-containers/${name}`)
const context = (bytes: Uint8Array) => ({
  primary: { id: 'source', source: new MemorySource(bytes) },
})
const open = (bytes: Uint8Array) => scanImageReader.open(context(bytes))

const crop = async (
  dataset: ScientificDataset,
  time: number,
  z = 0,
  channel = 0,
  signal?: AbortSignal,
) => {
  const values: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [
      { axisId: 'time', index: time },
      { axisId: 'channel', index: channel },
      { axisId: 'z', index: z },
    ],
    x: 1,
    y: 1,
    width: 2,
    height: 2,
    ...(signal ? { signal } : {}),
  })) {
    expect([block.x, block.y, block.width, block.height]).toEqual([1, 1, 2, 2])
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let i = 0; i < 4; i++)
      values.push(
        block.format.sampleType === 'int16' ? view.getInt16(i * 2) : view.getUint16(i * 2),
      )
    block.release?.()
  }
  return values
}

const replace = (bytes: Buffer, field: string, value: string, start = 0) => {
  const index = bytes.indexOf(field, start)
  expect(index).toBeGreaterThanOrEqual(0)
  expect(value.length).toBeLessThanOrEqual(field.length)
  bytes.write(value.padEnd(field.length), index)
  return bytes
}

describe('ScanImage BigTIFF v4', () => {
  it('distinguishes ScanImage from ordinary and ImageJ TIFF by the first frame header', async () => {
    const registry = new ScientificReaderRegistry([tiffReader, scanImageReader])
    for (const file of ['scanimage.tif', 'scanimage-series.tif'])
      await expect(registry.detect(context(fixture(file)))).resolves.toMatchObject({
        reader: { id: 'purejsimage/scanimage' },
      })
    for (const file of ['imagej.tif', 'stack.lsm'])
      await expect(registry.detect(context(fixture(file)))).resolves.toMatchObject({
        reader: { id: 'purejsimage/tiff' },
      })
  })

  it('resolves hardware channel IDs in saved order and preserves each frame time within the volume', async () => {
    const doc = await open(fixture())
    const dataset = await doc.openDataset('image-0')
    expect(doc.metadata).toMatchObject({
      acquisitionNumber: 2,
      firstFrameNumber: 9,
      firstFrameNumberAcquisition: 5,
      savedChannels: [3, 1],
      frameTimestampsSeconds: [1.25, 1.375, 1.8, 1.925],
    })
    expect(dataset.descriptor).toMatchObject({
      sampleType: 'int16',
      axes: [
        {
          id: 'x',
          length: 4,
          unit: 'µm',
          coordinates: { type: 'linear', origin: 3, step: 2 },
          calibration: { kind: 'derived', locator: 'SI.hRoiManager.imagingFovUm' },
        },
        { id: 'y', length: 3, unit: 'µm', coordinates: { type: 'linear', origin: -3.5, step: 3 } },
        { id: 'z', length: 2, unit: 'µm', coordinates: { type: 'lookup', values: [34.5, 29.5] } },
        {
          id: 'channel',
          length: 2,
          entries: [
            { name: 'Red', id: '3' },
            { name: 'Green', id: '1' },
          ],
        },
        {
          id: 'time',
          length: 2,
          unit: 's',
          coordinates: { type: 'lookup', values: [1.25, 1.8] },
          calibration: { kind: 'embedded', locator: 'ImageDescription.frameTimestamps_sec' },
        },
      ],
    })
    for (let t = 0; t < 2; t++)
      for (let z = 0; z < 2; z++)
        for (let c = 0; c < 2; c++) {
          const base = 1000 * t + 100 * z + 10 * c
          expect(await crop(dataset, t, z, c)).toEqual([5, 6, 9, 10].map((p) => -base - p))
        }
    await expect(crop(dataset, 0, 0, 2)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(crop(dataset, 1, 0, 1, AbortSignal.abort(new Error('stop')))).rejects.toThrow(
      'stop',
    )
  })

  it('reads only the selected rows across a strip boundary in a file with repeated settings', async () => {
    const bytes = fixture('scanimage-series.tif')
    const reads: number[][] = []
    const source: ImageSource = {
      size: bytes.length,
      async read(offset, length) {
        reads.push([offset, length])
        return bytes.subarray(offset, offset + length)
      },
    }
    const doc = await scanImageReader.open({ primary: { id: 'stack', source } })
    const dataset = await doc.openDataset('image-0')
    expect(dataset.descriptor.sampleType).toBe('uint16')
    expect(dataset.descriptor.axes[3]?.entries).toEqual([{ id: '2', name: "Bright'field" }])
    expect(dataset.descriptor.axes[4]?.coordinates).toEqual({
      type: 'lookup',
      values: [0, 0.33, 0.72],
    })
    reads.length = 0
    expect(await crop(dataset, 2)).toEqual([40205, 40206, 40209, 40210])
    expect(reads).toEqual([
      [3882, 4],
      [3890, 4],
    ])
  })

  it('rejects multiple imaging regions and legacy multi-ROI frame metadata explicitly', async () => {
    await expect(
      open(replace(fixture(), 'mroiEnable = false', 'mroiEnable = true')),
    ).rejects.toThrow('multi-ROI')
    const bytes = fixture()
    // Replace the single ROI object inside tag 315 with a two-entry array.
    bytes.write('{"RoiGroups":{"imagingRoiGroup":{"rois":[{},{}]}}}'.padEnd(94), 830)
    await expect(open(bytes)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    const legacy = fixture()
    legacy.write(
      '{"FrameHeader":{"frameNumbers":1,"acquisitionNumbers":1,"frameNumberAcquisition":1,"frameTimestamps_sec":0},"mroiEnable":1}'.padEnd(
        132,
      ),
      1264,
    )
    await expect(scanImageReader.probe(context(legacy))).resolves.toMatchObject({ confidence: 1 })
    await expect(open(legacy)).rejects.toThrow('multi-ROI')
  })

  it('rejects a channel permutation, missing frame, non-increasing timestamp or contradictory stack', async () => {
    for (const [before, after] of [
      ['channelSave = [3 1]', 'channelSave = [3 3]'],
      ['channelSave = [3 1]', 'channelSave = [3 4]'],
      ['channelSave = [3 1]', 'channelSave = 2+1'],
      ['frameNumbers = 10', 'frameNumbers = 11'],
      ['frameNumberAcquisition = 6', 'frameNumberAcquisition = 7'],
      ['frameTimestamps_sec = 1.375', 'frameTimestamps_sec = 1.125'],
      ['frameTimestamps_sec = 1.250', 'frameTimestamps_sec = 1.251'],
      ['zs = [34.5 29.5]', 'zs = 34.5'],
      ['pixelsPerLine = 4', 'pixelsPerLine = 6'],
    ] as const)
      await expect(open(replace(fixture(), before, after)), before).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    const changes = replace(
      fixture('scanimage-series.tif'),
      'channelSave = 2',
      'channelSave = 3',
      1320,
    )
    await expect(open(changes)).rejects.toThrow('settings change')
  })

  it('rejects partial volumes, unhandled flyback and multiple frames per slice', async () => {
    for (const [before, after] of [
      ['numFramesPerVolumeWithFlyback = 2', 'numFramesPerVolumeWithFlyback = 3'],
      ['framesPerSlice = 1', 'framesPerSlice = 2'],
      ['frameNumberAcquisition = 5', 'frameNumberAcquisition = 6'],
      ['SI.TIFF_FORMAT_VERSION = 4', 'SI.TIFF_FORMAT_VERSION = 5'],
    ] as const)
      await expect(open(replace(fixture(), before, after)), before).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    const partial = fixture()
    partial.writeBigUInt64LE(0n, 4232)
    await expect(open(partial)).rejects.toThrow('complete volumes')
  })

  it('validates the static lengths, overlapping planes and strip tables before reading pixels', async () => {
    const inconsistent = fixture()
    inconsistent.writeUInt32LE(700, 24)
    await expect(open(inconsistent)).rejects.toThrow('static header lengths')
    const overlap = fixture()
    overlap.writeBigUInt64LE(1400n, 1424 + 8 + 6 * 20 + 12)
    await expect(open(overlap)).rejects.toThrow('Overlapping ScanImage')
    const series = fixture('scanimage-series.tif')
    series.writeBigUInt64LE(99n, 3888 + 8 + 16)
    await expect(open(series)).rejects.toThrow('strip length')
  })
})
