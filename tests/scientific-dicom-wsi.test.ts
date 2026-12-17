import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import {
  dicomTag,
  explicitVrLittleEndianUid,
  jpegBaseline8BitUid,
} from '../src/scientific/formats/dicom/constants.ts'
import { parseDicomPart10 } from '../src/scientific/formats/dicom/parser.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createDicomReader, dicomReader } from '../src/scientific/readers/dicom.ts'
import { encodeRgbJpeg, stripJpegJfif } from './dicom/jpeg-encode.ts'
import {
  type DicomWriteElement,
  dicomDecimalBytes,
  dicomEncapsulatedFragments,
  dicomTestSopInstanceUid,
  dicomTextBytes,
  dicomUInt16Bytes,
  dicomUInt32Bytes,
  writeDicomPart10,
} from './dicom/part10-writer.ts'
import { TrackingSource } from './dicom/tracking-source.ts'

const uid = '1.2.840.10008.5.1.4.1.1.77.1.6'
const text = (tag: number, vr: 'UI' | 'CS' | 'IS' | 'SH', value: string): DicomWriteElement => ({
  tag,
  vr,
  value: dicomTextBytes(value),
})
const us = (tag: number, value: number): DicomWriteElement => ({
  tag,
  vr: 'US',
  value: dicomUInt16Bytes(value),
})
const ul = (tag: number, value: number): DicomWriteElement => ({
  tag,
  vr: 'UL',
  value: dicomUInt32Bytes(value),
})
const ds = (tag: number, ...values: number[]): DicomWriteElement => ({
  tag,
  vr: 'DS',
  value: dicomDecimalBytes(...values),
})
const seq = (tag: number, ...items: DicomWriteElement[][]): DicomWriteElement => ({
  tag,
  vr: 'SQ',
  items,
})

const nativePixels = () => {
  const data: number[] = []
  for (let p = 0; p < 2; p++)
    for (let z = 0; z < 2; z++) {
      for (let row = 0; row < 2; row++)
        for (let col = 0; col < 2; col++) {
          for (let y = row * 2; y < row * 2 + 2; y++)
            for (let x = col * 3; x < col * 3 + 3; x++)
              if (x >= 5 || y >= 3) data.push(255, 255, 255)
              else data.push(80 * p + 40 * z + 10 * y + x, 10 + x, 20 + y)
        }
    }
  return Uint8Array.from(data)
}

const fixture = (
  replacements: readonly DicomWriteElement[] = [],
  fragments?: readonly Uint8Array[],
) => {
  const syntax = fragments ? jpegBaseline8BitUid : explicitVrLittleEndianUid
  const fileMeta: DicomWriteElement[] = [
    { tag: dicomTag.fileMetaInformationVersion, vr: 'OB', value: Uint8Array.of(0, 1) },
    text(dicomTag.mediaStorageSopClassUid, 'UI', uid),
    text(dicomTag.mediaStorageSopInstanceUid, 'UI', dicomTestSopInstanceUid),
    text(dicomTag.transferSyntaxUid, 'UI', syntax),
    text(dicomTag.implementationClassUid, 'UI', '1.2.826.0.1.3680043.10.850.1'),
  ]
  const elements: DicomWriteElement[] = [
    text(dicomTag.sopClassUid, 'UI', uid),
    text(dicomTag.sopInstanceUid, 'UI', dicomTestSopInstanceUid),
    text(dicomTag.modality, 'CS', 'SM'),
    text(0x00080008, 'CS', 'ORIGINAL\\PRIMARY\\VOLUME\\NONE'),
    text(0x00209311, 'CS', 'TILED_FULL'),
    us(dicomTag.samplesPerPixel, 3),
    text(dicomTag.photometricInterpretation, 'CS', fragments ? 'YBR_FULL_422' : 'RGB'),
    us(dicomTag.planarConfiguration, 0),
    text(dicomTag.numberOfFrames, 'IS', '16'),
    us(dicomTag.rows, 2),
    us(dicomTag.columns, 3),
    us(dicomTag.bitsAllocated, 8),
    us(dicomTag.bitsStored, 8),
    us(dicomTag.highBit, 7),
    us(dicomTag.pixelRepresentation, 0),
    ul(0x00480006, 5),
    ul(0x00480007, 3),
    seq(0x00480008, [ds(0x0040072a, 12.5), ds(0x0040073a, 30), ds(0x0040074a, 8)]),
    ds(0x00480102, 0, -1, 0, -1, 0, 0),
    seq(0x00480105, [text(0x00480106, 'SH', 'B')], [text(0x00480106, 'SH', 'A')]),
    ul(0x00480302, 2),
    ul(0x00480303, 2),
    seq(dicomTag.sharedFunctionalGroupsSequence, [
      seq(dicomTag.pixelMeasuresSequence, [
        ds(dicomTag.pixelSpacing, 0.003, 0.002),
        ds(0x00180088, 0.004),
      ]),
    ]),
    {
      tag: dicomTag.pixelData,
      vr: 'OB',
      ...(fragments ? { fragments } : { value: nativePixels() }),
    },
  ]
  const byTag = new Map(elements.map((element) => [element.tag, element]))
  for (const element of replacements) byTag.set(element.tag, element)
  const dataset = [...byTag.values()].sort((a, b) => a.tag - b.tag)
  return writeDicomPart10({ transferSyntax: 'explicit-vr-le', fileMeta, dataset })
}

const registry = new ScientificReaderRegistry([dicomReader])
const context = (source: TrackingSource) => ({
  primary: { id: 'slide', name: 'tiled-slide.dcm', source },
})
const input = (bytes: Uint8Array) => context(new TrackingSource(bytes))
const selection: ScientificPlaneReadRequest = {
  displayAxes: ['x', 'y'],
  fixedIndices: [
    { axisId: 'z', index: 1 },
    { axisId: 'optical-path', index: 1 },
  ],
  x: 2,
  y: 1,
  width: 2,
  height: 2,
}
const read = async (dataset: ScientificDataset, request = selection) => {
  const pixels: number[] = []
  for await (const block of dataset.readPlane(request)) {
    expect(block.format).toEqual({ sampleType: 'uint8', channels: 3, planar: false })
    expect(block.stride).toBe(block.width * 3)
    pixels.push(...block.data)
    block.release?.()
  }
  return pixels
}

describe('DICOM tiled whole-slide color', () => {
  it('maps optical paths and focal planes to the total matrix, cropping through four native tiles', async () => {
    const bytes = readFileSync('tests/fixtures/scientific-containers/tiled-slide.dcm')
    expect(Uint8Array.from(bytes)).toEqual(fixture())
    const source = new TrackingSource(bytes)
    const doc = await registry.open(context(source))
    const image = await doc.openDataset('slide')
    expect(image.descriptor.axes).toMatchObject([
      { id: 'optical-path', length: 2, coordinates: { type: 'labels', values: ['B', 'A'] } },
      {
        id: 'z',
        length: 2,
        unit: 'mm',
        coordinates: { type: 'linear', origin: 0.008, step: 0.004 },
      },
      { id: 'y', length: 3, unit: 'mm', coordinates: { type: 'linear', origin: 0, step: 0.003 } },
      { id: 'x', length: 5, unit: 'mm', coordinates: { type: 'linear', origin: 0, step: 0.002 } },
    ])
    expect(doc.metadata).toMatchObject({
      rows: 2,
      columns: 3,
      numberOfFrames: 16,
      photometricInterpretation: 'RGB',
      wsi: {
        totalPixelMatrixColumns: 5,
        totalPixelMatrixRows: 3,
        totalPixelMatrixFocalPlanes: 2,
        origin: { xMm: 12.5, yMm: 30, zMicrometers: 8 },
        orientation: [0, -1, 0, -1, 0, 0],
      },
    })
    const start = bytes.byteLength - 16 * 18
    expect(source.reads.every((r) => r.offset + r.length <= start)).toBe(true)
    source.reads.length = 0
    expect(await read(image)).toEqual([132, 12, 21, 133, 13, 21, 142, 12, 22, 143, 13, 22])
    expect(source.reads.map((r) => [r.offset - start, r.length])).toEqual([
      [231, 3],
      [243, 3],
      [258, 3],
      [270, 3],
    ])
    for (let p = 0; p < 2; p++)
      for (let z = 0; z < 2; z++) {
        const result = await read(image, {
          displayAxes: ['x', 'y'],
          fixedIndices: [
            { axisId: 'optical-path', index: p },
            { axisId: 'z', index: z },
          ],
        })
        const expected: number[] = []
        for (let y = 0; y < 3; y++)
          for (let x = 0; x < 5; x++) expected.push(80 * p + 40 * z + 10 * y + x, 10 + x, 20 + y)
        expect(result).toEqual(expected)
      }
    await expect(
      read(image, { ...selection, fixedIndices: [{ axisId: 'z', index: 0 }] }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('decodes only the selected baseline JPEG tiles using validated fragment boundaries', async () => {
    const frames: Uint8Array[][] = []
    for (let i = 0; i < 16; i++) {
      const jpeg = stripJpegJfif(
        await encodeRgbJpeg(3, 2, new Uint8Array(18).fill(20 + 10 * i), 100),
      )
      frames.push([jpeg.subarray(0, 20), jpeg.subarray(20)])
    }
    const bytes = fixture([], dicomEncapsulatedFragments(frames, 'basic'))
    const locators = (await parseDicomPart10(new TrackingSource(bytes))).pixelData?.fragments
    const source = new TrackingSource(bytes)
    const image = await (await registry.open(context(source))).openDataset('slide')
    source.reads.length = 0
    const pixels = await read(image)
    for (const [i, value] of pixels.entries())
      expect(Math.abs(value - (140 + 10 * Math.floor(i / 3)))).toBeLessThanOrEqual(1)
    expect(source.reads).toEqual(
      locators?.slice(25).map((f) => ({ offset: f.valueOffset, length: f.valueLength })),
    )
    await expect(
      registry.open(input(fixture([], dicomEncapsulatedFragments(frames, 'empty')))),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })
  it('refuses inconsistent JPEG tile dimensions before yielding pixels', async () => {
    const wrong = await encodeRgbJpeg(2, 3, new Uint8Array(18))
    const bytes = fixture(
      [],
      dicomEncapsulatedFragments(
        Array.from({ length: 16 }, () => [wrong]),
        'empty',
      ),
    )
    const image = await (await registry.open(input(bytes))).openDataset('slide')
    await expect(read(image)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('rejects incomplete grids, inconsistent SOP identifiers and ambiguous calibration', async () => {
    for (const change of [
      text(dicomTag.sopInstanceUid, 'UI', '1.2.3.4'),
      text(dicomTag.numberOfFrames, 'IS', '15'),
      ul(0x00480006, 7),
      ul(0x00480302, 1),
      ul(0x00480303, 0),
      seq(0x00480105, [text(0x00480106, 'SH', 'A')], [text(0x00480106, 'SH', 'A')]),
      ds(0x00480102, 1, 0, 0, 1, 0, 0),
      ds(dicomTag.pixelSpacing, 0.1, 0.2),
      seq(dicomTag.sharedFunctionalGroupsSequence, [
        seq(dicomTag.pixelMeasuresSequence, [ds(dicomTag.pixelSpacing, 0.1, 0.2)]),
      ]),
      { tag: dicomTag.pixelData, vr: 'OB', value: nativePixels().slice(2) },
    ] satisfies DicomWriteElement[])
      await expect(registry.open(input(fixture([change])))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
  })
  it('does not infer sparse placement, concatenations or unsupported color formats', async () => {
    for (const change of [
      text(0x00209311, 'CS', 'TILED_SPARSE'),
      text(0x00080008, 'CS', 'DERIVED\\PRIMARY\\LABEL\\NONE'),
      text(0x00209161, 'UI', '1.2.3.4'),
      seq(dicomTag.perFrameFunctionalGroupsSequence, []),
      us(dicomTag.planarConfiguration, 1),
      us(dicomTag.pixelRepresentation, 1),
      text(dicomTag.photometricInterpretation, 'CS', 'YBR_FULL_422'),
    ])
      await expect(registry.open(input(fixture([change])))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
  })
  it('limits frame count, decoded frame size and output band size, and honors cancellation', async () => {
    for (const limits of [
      { maxFrames: 15 },
      { maxDecodedFrameBytes: 17 },
      { maxRows: 1 },
      { maxColumns: 2 },
    ])
      await expect(createDicomReader({ limits }).open(input(fixture()))).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
    const doc = await createDicomReader({ limits: { maxDecodedFrameBytes: 18 } }).open(
      input(fixture()),
    )
    const image = await doc.openDataset('slide')
    await expect(
      read(image, { displayAxes: ['x', 'y'], fixedIndices: selection.fixedIndices }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const controller = new AbortController()
    controller.abort(new Error('stop WSI'))
    await expect(read(image, { ...selection, signal: controller.signal })).rejects.toThrow(
      'stop WSI',
    )
  })
})
