import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createScientificFileContext } from '../src/scientific/browser.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import {
  dicomTag,
  explicitVrLittleEndianUid,
  implicitVrLittleEndianUid,
} from '../src/scientific/formats/dicom/constants.ts'
import { rasterBlockToNumericTile } from '../src/scientific/numeric-tile.ts'
import { type ScientificOpenContext, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import {
  createDicomSeriesReader,
  type DicomReaderOptions,
  dicomReader,
} from '../src/scientific/readers/dicom.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import {
  type DicomWriteElement,
  dicomDecimalBytes,
  dicomInt16Bytes,
  dicomMonochromePixelElements,
  dicomTextBytes,
  dicomUInt16Bytes,
  writeDicomPart10,
} from './dicom/part10-writer.ts'

const slice = (
  z: number,
  replacements: readonly DicomWriteElement[] = [],
  omit?: number,
  modality: 'CT' | 'MR' = 'CT',
) => {
  const sopClass = modality === 'CT' ? '1.2.840.10008.5.1.4.1.1.2' : '1.2.840.10008.5.1.4.1.1.4'
  const sopInstance = `1.2.826.0.1.3680043.10.850.1.${z + 1}`
  const implicit = z === 2
  const fileMeta: DicomWriteElement[] = [
    { tag: dicomTag.fileMetaInformationVersion, vr: 'OB', value: Uint8Array.of(0, 1) },
    { tag: dicomTag.mediaStorageSopClassUid, vr: 'UI', value: dicomTextBytes(sopClass) },
    { tag: dicomTag.mediaStorageSopInstanceUid, vr: 'UI', value: dicomTextBytes(sopInstance) },
    {
      tag: dicomTag.transferSyntaxUid,
      vr: 'UI',
      value: dicomTextBytes(implicit ? implicitVrLittleEndianUid : explicitVrLittleEndianUid),
    },
    {
      tag: dicomTag.implementationClassUid,
      vr: 'UI',
      value: dicomTextBytes('1.2.826.0.1.3680043.10.850.1'),
    },
  ]
  const dataset: DicomWriteElement[] = [
    { tag: 0x0008_0008, vr: 'CS', value: dicomTextBytes('ORIGINAL\\PRIMARY\\AXIAL') },
    { tag: dicomTag.sopClassUid, vr: 'UI', value: dicomTextBytes(sopClass) },
    { tag: dicomTag.sopInstanceUid, vr: 'UI', value: dicomTextBytes(sopInstance) },
    { tag: dicomTag.modality, vr: 'CS', value: dicomTextBytes(modality) },
    { tag: 0x0010_0010, vr: 'PN', value: dicomTextBytes('SYNTHETIC^OMIT') },
    { tag: 0x0018_0088, vr: 'DS', value: dicomDecimalBytes(2.5) },
    { tag: 0x0020_000d, vr: 'UI', value: dicomTextBytes('1.2.3.91') },
    { tag: 0x0020_000e, vr: 'UI', value: dicomTextBytes('1.2.3.92') },
    { tag: 0x0020_0013, vr: 'IS', value: dicomTextBytes(String(3 - z)) },
    {
      tag: dicomTag.imagePositionPatient,
      vr: 'DS',
      value: dicomDecimalBytes(10, 20 + z * 2, 30 - z * 1.5),
    },
    {
      tag: dicomTag.imageOrientationPatient,
      vr: 'DS',
      value: dicomDecimalBytes(0, 0.6, 0.8, 1, 0, 0),
    },
    { tag: dicomTag.frameOfReferenceUid, vr: 'UI', value: dicomTextBytes('1.2.3.93') },
    ...dicomMonochromePixelElements({
      rows: 2,
      columns: 3,
      bitsAllocated: 16,
      bitsStored: 12,
      signed: true,
    }),
    { tag: dicomTag.pixelSpacing, vr: 'DS', value: dicomDecimalBytes(0.5, 0.25) },
    { tag: dicomTag.windowCenter, vr: 'DS', value: dicomDecimalBytes(100) },
    { tag: dicomTag.windowWidth, vr: 'DS', value: dicomDecimalBytes(200) },
    { tag: dicomTag.rescaleIntercept, vr: 'DS', value: dicomDecimalBytes(-1024) },
    { tag: dicomTag.rescaleSlope, vr: 'DS', value: dicomDecimalBytes(1) },
    { tag: dicomTag.rescaleType, vr: 'LO', value: dicomTextBytes('HU') },
    {
      tag: dicomTag.windowCenterWidthExplanation,
      vr: 'LO',
      value: dicomTextBytes('PRIVATE LABEL'),
    },
    {
      tag: dicomTag.pixelData,
      vr: 'OW',
      value: dicomInt16Bytes(
        ...Array.from({ length: 6 }, (_, i) => (z === 0 ? i - 3 : z * 100 + i + 1)),
      ),
    },
  ]
  const keep = dataset.filter(
    (field) => field.tag !== omit && !replacements.some(({ tag }) => tag === field.tag),
  )
  return writeDicomPart10({
    transferSyntax: implicit ? 'implicit-vr-le' : 'explicit-vr-le',
    fileMeta,
    dataset: [...keep, ...replacements].sort((a, b) => a.tag - b.tag),
  })
}

const primaryName = 'slice-a.dcm'
const fileNames = ['slice-b.dcm', 'slice-c.dcm']
const readerId = 'purejsimage/dicom'
const fixture = (name: string) => readFileSync(`tests/fixtures/scientific-containers/${name}`)
const registry = (options: DicomReaderOptions = {}) =>
  new ScientificReaderRegistry([createDicomSeriesReader({ ...options, fileNames })])
const context = (a: ImageSource, b: ImageSource, c: ImageSource): ScientificOpenContext => ({
  primary: { id: primaryName, source: a },
  readerId,
  companions: {
    async resolve(request) {
      if (request.kind !== 'relative-name') return undefined
      const name = request.name
      if (name !== fileNames[0] && name !== fileNames[1]) return undefined
      return { id: name, source: name === fileNames[0] ? b : c }
    },
  },
})
const open = (b = slice(2), a = slice(1), c = slice(0)) =>
  registry().open(context(new MemorySource(a), new MemorySource(b), new MemorySource(c)))
const xy = (z: number): ScientificPlaneReadRequest => ({
  displayAxes: ['x', 'y'],
  fixedIndices: [{ axisId: 'z', index: z }],
})
const plane = async (dataset: ScientificDataset, selection: ScientificPlaneReadRequest) => {
  const result: number[] = []
  for await (const block of dataset.readPlane(selection)) {
    const tile = rasterBlockToNumericTile(block)
    for (const value of tile.data) result.push(Number(value))
    tile.release()
  }
  return result
}

describe('Explicit DICOM series', () => {
  it('orders mixed implicit and explicit VR instances by the oblique normal', async () => {
    const file = (name: string) => new File([Uint8Array.from(fixture(name))], name)
    expect(fixture(primaryName).equals(slice(1))).toBe(true)
    expect(fixture('slice-b.dcm').equals(slice(2))).toBe(true)
    expect(fixture('slice-c.dcm').equals(slice(0))).toBe(true)
    const files = createScientificFileContext(file(primaryName), {
      readerId,
      companions: fileNames.map(file),
    })
    const doc = await registry().open(files)
    expect(doc.metadata).toMatchObject({
      slices: 3,
      modality: 'CT',
      spacingBetweenSlicesMm: 2.5,
      imagePositionPatient: [10, 20, 30],
      imageOrientationPatient: [0, 0.6, 0.8, 1, 0, 0],
      indexToPatientLpsMm: [0, 0.5, 0, 10, 0.15, 0, 2, 20, 0.2, 0, -1.5, 30, 0, 0, 0, 1],
      storedValueTransform: { kind: 'linear', slope: 1, intercept: -1024, type: 'HU' },
    })
    const volume = await doc.openDataset('volume')
    expect(volume.descriptor).toMatchObject({
      sampleType: 'int16',
      axes: [
        { id: 'z', length: 3, unit: 'mm', coordinates: { type: 'linear', origin: 0, step: 2.5 } },
        { id: 'y', length: 2, unit: 'mm', coordinates: { type: 'linear', origin: 0, step: 0.5 } },
        { id: 'x', length: 3, unit: 'mm', coordinates: { type: 'linear', origin: 0, step: 0.25 } },
      ],
    })
    expect(await plane(volume, xy(0))).toEqual([-3, -2, -1, 0, 1, 2])
    expect(await plane(volume, xy(1))).toEqual([101, 102, 103, 104, 105, 106])
    expect(await plane(volume, xy(2))).toEqual([201, 202, 203, 204, 205, 206])
    expect(doc.datasets[0]?.identity.resources.map((r) => [r.id, r.identity.kind])).toEqual([
      ['slice/0', 'session'],
      ['slice/1', 'session'],
      ['slice/2', 'session'],
    ])
    expect(JSON.stringify(doc)).not.toMatch(/SYNTHETIC|PRIVATE|1\.2\.3\.9|1\.2\.826|\.dcm|Uid/u)
  })

  it('reads only requested rows on the correct physical slices for XY, XZ and YZ', async () => {
    const reads: number[][] = []
    const source = (z: number): ImageSource => {
      const bytes = slice(z)
      const offset = bytes.length - 12
      return {
        size: bytes.length,
        async read(start, length) {
          if (start + length > offset) reads.push([z, start - offset, length])
          return bytes.subarray(start, start + length)
        },
      }
    }
    const doc = await registry().open(context(source(1), source(2), source(0)))
    const volume = await doc.openDataset('volume')
    expect(reads).toEqual([])
    expect(await plane(volume, { ...xy(2), x: 1, y: 1, width: 2, height: 1 })).toEqual([205, 206])
    expect(reads).toEqual([[2, 8, 4]])
    reads.length = 0
    const xz: ScientificPlaneReadRequest = {
      displayAxes: ['x', 'z'],
      fixedIndices: [{ axisId: 'y', index: 1 }],
      x: 1,
      y: 1,
      width: 2,
      height: 2,
    }
    expect(await plane(volume, xz)).toEqual([105, 106, 205, 206])
    expect(reads).toEqual([
      [1, 8, 4],
      [2, 8, 4],
    ])
    reads.length = 0
    const yz: ScientificPlaneReadRequest = {
      displayAxes: ['y', 'z'],
      fixedIndices: [{ axisId: 'x', index: 1 }],
      x: 0,
      y: 0,
      width: 2,
      height: 2,
    }
    expect(await plane(volume, yz)).toEqual([-2, 1, 102, 105])
    expect(reads).toEqual([
      [0, 2, 2],
      [0, 8, 2],
      [1, 2, 2],
      [1, 8, 2],
    ])
    reads.length = 0
    await expect(plane(volume, xy(3))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(plane(volume, { ...xz, signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toEqual([])
  })

  it('keeps the ordinary reader single-file even with companions and requires explicit series selection', async () => {
    const primary = { id: primaryName, source: new MemorySource(slice(1)) }
    const companions = {
      async resolve() {
        throw Error('Unexpected resolution')
      },
    }
    await expect(registry().open({ primary, companions })).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    })
    const doc = await new ScientificReaderRegistry([dicomReader]).open({ primary, companions })
    expect(doc.datasets.map((d) => d.id)).toEqual(['image'])
    await expect(registry().open({ primary, readerId })).rejects.toThrow(/resolver/u)
    await expect(
      registry().open({
        primary,
        readerId,
        companions: {
          async resolve() {
            return undefined
          },
        },
      }),
    ).rejects.toThrow(/Missing DICOM/u)
  })

  it('preserves YZ coordinates across block boundaries and nonzero crop origins', async () => {
    const tall = (z: number) =>
      slice(z, [
        { tag: dicomTag.rows, vr: 'US', value: dicomUInt16Bytes(40) },
        {
          tag: dicomTag.pixelData,
          vr: 'OW',
          value: dicomInt16Bytes(...Array.from({ length: 120 }, (_, i) => 100 * z + i)),
        },
      ])
    const doc = await open(tall(2), tall(1), tall(0))
    const volume = await doc.openDataset('volume')
    const regions: number[][] = []
    const request: ScientificPlaneReadRequest = {
      displayAxes: ['y', 'z'],
      fixedIndices: [{ axisId: 'x', index: 2 }],
      x: 1,
      y: 1,
      width: 36,
      height: 2,
    }
    for await (const block of volume.readPlane(request)) {
      regions.push([block.x, block.y, block.width, block.height, block.stride])
    }
    expect(regions).toEqual([
      [1, 1, 32, 1, 64],
      [33, 1, 4, 1, 8],
      [1, 2, 32, 1, 64],
      [33, 2, 4, 1, 8],
    ])
    expect(await plane(volume, request)).toEqual(
      [1, 2].flatMap((z) => Array.from({ length: 36 }, (_, i) => z * 100 + 5 + 3 * i)),
    )
  })

  it('rejects multi-frame instances and reshaped slices with the same byte count', async () => {
    await expect(
      open(
        slice(2, [
          { tag: dicomTag.numberOfFrames, vr: 'IS', value: dicomTextBytes('2') },
          { tag: dicomTag.pixelData, vr: 'OW', value: new Uint8Array(24) },
        ]),
      ),
    ).rejects.toThrow(/single-frame/u)
    await expect(
      open(
        slice(2, [
          { tag: dicomTag.rows, vr: 'US', value: dicomUInt16Bytes(3) },
          { tag: dicomTag.columns, vr: 'US', value: dicomUInt16Bytes(2) },
        ]),
      ),
    ).rejects.toThrow(/pixel geometry/u)
    await expect(
      open(slice(2, [{ tag: dicomTag.modality, vr: 'CS', value: dicomTextBytes('MR') }])),
    ).rejects.toThrow(/classic CT/u)
  })

  it('rejects wrong identities, duplicate UIDs and mixed acquisition fields', async () => {
    await expect(open(slice(1))).rejects.toThrow(/Duplicate DICOM SOP/u)
    for (const tag of [0x0020_000d, 0x0020_000e, dicomTag.frameOfReferenceUid]) {
      await expect(
        open(slice(2, [{ tag, vr: 'UI', value: dicomTextBytes('1.2.3.77') }])),
      ).rejects.toThrow(/different series/u)
      await expect(open(slice(2, [], tag))).rejects.toThrow(/UID/u)
    }
    for (const tag of [0x0020_0100, 0x0018_0086])
      await expect(open(slice(2, [{ tag, vr: 'IS', value: dicomTextBytes('2') }]))).rejects.toThrow(
        /acquisitions/u,
      )
    await expect(
      open(slice(2, [{ tag: 0x0008_0008, vr: 'CS', value: dicomTextBytes('ORIGINAL\\MOSAIC') }])),
    ).rejects.toThrow(/mosaic/u)
    await expect(
      open(slice(2, [{ tag: 0x0010_2210, vr: 'CS', value: dicomTextBytes('QUADRUPED') }])),
    ).rejects.toThrow(/biped/u)
  })

  it('rejects nonuniform, duplicate, shifted and incomplete grids', async () => {
    const at = (x: number, y: number, z: number) =>
      slice(2, [
        { tag: dicomTag.imagePositionPatient, vr: 'DS', value: dicomDecimalBytes(x, y, z) },
      ])
    await expect(open(at(10, 22, 28.5))).rejects.toThrow(/Duplicate DICOM slice/u)
    await expect(open(at(10, 26, 25.5))).rejects.toThrow(/gap/u)
    await expect(open(at(10.5, 24, 27))).rejects.toThrow(/shifted/u)
    await expect(open(slice(2, [], dicomTag.imagePositionPatient))).rejects.toThrow(/positions/u)
    await expect(open(slice(2, [], dicomTag.imageOrientationPatient))).rejects.toThrow(
      /orientations/u,
    )
    await expect(open(slice(2, [], dicomTag.pixelSpacing))).rejects.toThrow(/Pixel Spacing/u)
    await expect(
      open(slice(2, [{ tag: 0x0018_0088, vr: 'DS', value: dicomDecimalBytes(1.25) }])),
    ).rejects.toThrow(/gap/u)
    const withoutSpacing = (z: number) => slice(z, [], 0x0018_0088)
    const doc = await open(withoutSpacing(2), withoutSpacing(1), withoutSpacing(0))
    expect(doc.metadata.spacingBetweenSlicesMm).toBe(2.5)
  })

  it('keeps different MR echoes separate when Echo Numbers are absent', async () => {
    const mr = (z: number, echoTime: string) =>
      slice(z, [{ tag: 0x0018_0081, vr: 'DS', value: dicomTextBytes(echoTime) }], undefined, 'MR')
    const first = mr(0, '5')
    const middle = mr(1, '5.0')
    const doc = await open(mr(2, '5.00'), middle, first)
    expect(doc.metadata.modality).toBe('MR')
    await doc.close?.()
    await expect(open(mr(2, '10'), middle, first)).rejects.toThrow(/acquisitions/u)
    for (const invalid of ['-1', '5\\10'])
      await expect(open(mr(2, invalid), middle, first)).rejects.toThrow(/Echo Time/u)
  })

  it('requires orthonormal axes and consistent pixel and rescale metadata', async () => {
    const bad = (tag: number, ...values: number[]): DicomWriteElement => ({
      tag,
      vr: 'DS',
      value: dicomDecimalBytes(...values),
    })
    const orientation = bad(dicomTag.imageOrientationPatient, 1, 0, 0, 1, 0, 0)
    await expect(
      open(slice(2, [orientation]), slice(1, [orientation]), slice(0, [orientation])),
    ).rejects.toThrow(/orthonormal/u)
    await expect(
      open(slice(2, [bad(dicomTag.imageOrientationPatient, 1, 0, 0, 0, 1, 0)])),
    ).rejects.toThrow(/orientation/u)
    await expect(open(slice(2, [bad(dicomTag.pixelSpacing, 0.5, 1)]))).rejects.toThrow(
      /Pixel Spacing/u,
    )
    await expect(open(slice(2, [bad(dicomTag.rescaleSlope, 2)]))).rejects.toThrow(/rescale/u)
    await expect(open(slice(2, [bad(dicomTag.rescaleSlope, 0)]))).rejects.toThrow(/rescale/u)
    await expect(
      open(slice(2, [bad(dicomTag.rescaleSlope, 1), bad(dicomTag.rescaleSlope, 1)])),
    ).rejects.toThrow(/Duplicate/u)
    await expect(
      open(slice(2, [{ tag: dicomTag.pixelRepresentation, vr: 'US', value: dicomUInt16Bytes(0) }])),
    ).rejects.toThrow(/sample types/u)
  })

  it('enforces limits across instances and honors abort during companion resolution', async () => {
    for (const names of [[], ['../unknown'], ['x', 'x']])
      expect(() => createDicomSeriesReader({ fileNames: names })).toThrow()
    expect(() => registry({ limits: { maxFrames: 2 } })).toThrow(/maxFrames/u)
    const files = context(
      new MemorySource(slice(1)),
      new MemorySource(slice(2)),
      new MemorySource(slice(0)),
    )
    await expect(
      registry({ limits: { maxMetadataBytes: 1600 } }).open(files),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const controller = new AbortController()
    await expect(
      registry().open({
        ...files,
        signal: controller.signal,
        companions: {
          async resolve() {
            controller.abort()
            return undefined
          },
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})
