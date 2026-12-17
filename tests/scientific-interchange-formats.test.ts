import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { rasterSampleBytes } from '../src/raster.ts'
import { loadCandidateScientificBrowserReaders } from '../src/scientific/browser.ts'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { scientificDatasetToNumericTileSource } from '../src/scientific/numeric-tile.ts'
import type {
  ScientificOpenContext,
  ScientificReader,
  ScientificResource,
} from '../src/scientific/reader.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { blockfileReader, createBlockfileReader } from '../src/scientific/readers/blockfile.ts'
import { createEbsdTextReader, ebsdTextReader } from '../src/scientific/readers/ebsd-text.ts'
import { createEmsaReader, emsaReader } from '../src/scientific/readers/emsa.ts'
import { metaImageReader } from '../src/scientific/readers/meta-image.ts'
import { mibReader } from '../src/scientific/readers/mib.ts'
import { niftiReader } from '../src/scientific/readers/nifti.ts'
import { createNpyReader, npyReader } from '../src/scientific/readers/npy.ts'
import { createNrrdReader, nrrdReader } from '../src/scientific/readers/nrrd.ts'
import { rplReader } from '../src/scientific/readers/rpl.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { type ImageSource, type ImageSourceReadOptions, MemorySource } from '../src/source.ts'
import { checkReleasedBlocks } from './helpers/released-blocks.ts'

class TrackingSource implements ImageSource {
  readonly size: number
  readonly reads: { readonly offset: number; readonly length: number }[] = []
  readonly #bytes: Uint8Array

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes
    this.size = bytes.byteLength
  }

  async read(
    offset: number,
    length: number,
    options: Readonly<ImageSourceReadOptions> = {},
  ): Promise<Uint8Array> {
    if (options.signal?.aborted === true) throw options.signal.reason
    this.reads.push(Object.freeze({ offset, length }))
    return this.#bytes.slice(offset, Math.min(this.size, offset + length))
  }
}

const text = (value: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(value)

const resource = (id: string, name: string, bytes: Uint8Array): ScientificResource =>
  Object.freeze({ id, name, source: new MemorySource(bytes) })

const context = (
  name: string,
  bytes: Uint8Array,
  companions: Readonly<Record<string, ScientificResource>> = {},
): ScientificOpenContext => ({
  primary: resource('primary', name, bytes),
  companions: {
    async resolve(request) {
      const name = request.kind === 'relative-name' ? request.name : request.relativeName
      return name === undefined ? undefined : companions[name]
    },
  },
})

const openDataset = async (
  reader: ScientificReader,
  openContext: ScientificOpenContext,
  id?: string,
): Promise<ScientificDataset> => {
  const document = await reader.open(openContext)
  return document.openDataset(id ?? document.datasets[0]?.id ?? '')
}

const planeValues = async (
  dataset: ScientificDataset,
  displayAxes?: readonly [string, string],
  fixedIndices: readonly { readonly axisId: string; readonly index: number }[] = [],
): Promise<number[]> => {
  const values: number[] = []
  const resolvedAxes = displayAxes ?? [
    dataset.descriptor.axes[0]?.id ?? '',
    dataset.descriptor.axes[1]?.id ?? '',
  ]
  for await (const block of dataset.readPlane({
    displayAxes: resolvedAxes,
    fixedIndices,
  })) {
    const sampleBytes = rasterSampleBytes(block.format.sampleType)
    const pixelBytes = sampleBytes * block.format.channels
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let y = 0; y < block.height; y += 1) {
      for (let x = 0; x < block.width; x += 1) {
        for (let channel = 0; channel < block.format.channels; channel += 1) {
          values.push(
            readRasterSample(
              block.data,
              view,
              y * block.stride + x * pixelBytes + channel * sampleBytes,
              block.format.sampleType,
            ),
          )
        }
      }
    }
  }
  return values
}

const seriesValues = async (dataset: ScientificDataset): Promise<number[]> => {
  const values: number[] = []
  const axis = dataset.descriptor.axes[0]
  if (axis === undefined) throw new Error('Test dataset has no series axis')
  const readSeries = dataset.readSeries
  if (readSeries === undefined) throw new Error('Test dataset has no series reader')
  for await (const block of readSeries.call(dataset, { axisId: axis.id, fixedIndices: [] })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const sampleBytes = rasterSampleBytes(block.format.sampleType)
    for (let index = 0; index < block.length; index += 1) {
      values.push(
        readRasterSample(
          block.data,
          view,
          index * sampleBytes * block.format.channels,
          block.format.sampleType,
        ),
      )
    }
  }
  return values
}

const npy = (
  shape: readonly number[],
  values: readonly number[],
  fortranOrder = false,
  dtype: 'u2' | 'f2' = 'u2',
): Uint8Array<ArrayBuffer> => {
  const dictionary = `{'descr': '<${dtype}', 'fortran_order': ${fortranOrder ? 'True' : 'False'}, 'shape': (${shape.join(', ')},), }`
  const padding = (64 - ((10 + dictionary.length + 1) % 64)) % 64
  const header = text(`${dictionary}${' '.repeat(padding)}\n`)
  const output = new Uint8Array(10 + header.byteLength + values.length * 2)
  output.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0])
  new DataView(output.buffer).setUint16(8, header.byteLength, true)
  output.set(header, 10)
  const view = new DataView(output.buffer)
  for (const [index, value] of values.entries()) {
    view.setUint16(10 + header.byteLength + index * 2, value, true)
  }
  return output
}

const nifti1 = (): Uint8Array<ArrayBuffer> => {
  const output = new Uint8Array(356)
  const view = new DataView(output.buffer)
  view.setInt32(0, 348, true)
  view.setInt16(40, 2, true)
  view.setInt16(42, 2, true)
  view.setInt16(44, 1, true)
  view.setInt16(70, 4, true)
  view.setInt16(72, 16, true)
  view.setFloat32(80, 0.5, true)
  view.setFloat32(84, 2, true)
  view.setFloat32(108, 352, true)
  view.setFloat32(112, 2, true)
  view.setFloat32(116, 1, true)
  output[123] = 2
  output.set(text('test volume'), 148)
  output.set(text('n+1\0'), 344)
  view.setInt16(352, 3, true)
  view.setInt16(354, 7, true)
  return output
}

const nifti2 = (): Uint8Array<ArrayBuffer> => {
  const output = new Uint8Array(548)
  const view = new DataView(output.buffer)
  view.setInt32(0, 540, true)
  output.set(text('n+2\0\r\n\x1a\n'), 4)
  view.setInt16(12, 2, true)
  view.setInt16(14, 8, true)
  view.setBigInt64(16, 2n, true)
  view.setBigInt64(24, 2n, true)
  view.setBigInt64(32, 2n, true)
  view.setFloat64(112, 1, true)
  view.setFloat64(120, 1, true)
  view.setBigInt64(168, 544n, true)
  view.setFloat64(176, 1, true)
  view.setInt32(500, 2, true)
  output.set([1, 2, 3, 4], 544)
  return output
}

const modifiedNifti1 = (modify: (view: DataView) => void): Uint8Array<ArrayBuffer> => {
  const bytes = nifti1()
  modify(new DataView(bytes.buffer))
  return bytes
}

const scaledNifti1Plane = (
  width: number,
  height: number,
  values: readonly number[],
): Uint8Array<ArrayBuffer> => {
  if (values.length !== width * height) {
    throw new Error('NIfTI fixture values must match width × height')
  }
  const dataOffset = 352
  const output = new Uint8Array(dataOffset + values.length * 2)
  const view = new DataView(output.buffer)
  view.setInt32(0, 348, true)
  view.setInt16(40, 2, true)
  view.setInt16(42, width, true)
  view.setInt16(44, height, true)
  view.setInt16(46, 1, true)
  view.setInt16(70, 4, true)
  view.setInt16(72, 16, true)
  view.setFloat32(76, 1, true)
  view.setFloat32(80, 1, true)
  view.setFloat32(84, 1, true)
  view.setFloat32(108, dataOffset, true)
  view.setFloat32(112, 2, true)
  view.setFloat32(116, 1, true)
  output[123] = 2
  output.set(text('n+1\0'), 344)
  for (const [index, value] of values.entries()) {
    view.setInt16(dataOffset + index * 2, value, true)
  }
  return output
}

const blockfile = (): Uint8Array<ArrayBuffer> => {
  const output = new Uint8Array(284)
  const view = new DataView(output.buffer)
  output.set(text('IMGBLO'))
  view.setUint16(6, 0x0102, true)
  view.setUint32(8, 240, true)
  view.setUint32(12, 244, true)
  view.setUint16(20, 2, true)
  view.setUint16(24, 2, true)
  view.setUint16(26, 2, true)
  view.setFloat64(30, 0.5, true)
  view.setFloat64(38, 0.75, true)
  view.setUint16(50, 200, true)
  output.set([10, 20, 30, 40], 240)
  for (let frame = 0; frame < 4; frame += 1) {
    const offset = 244 + frame * 10
    view.setUint16(offset, 0x55aa, true)
    view.setUint32(offset + 2, frame, true)
    output.set([frame * 4 + 1, frame * 4 + 2, frame * 4 + 3, frame * 4 + 4], offset + 6)
  }
  return output
}

const mib = (): Uint8Array<ArrayBuffer> => {
  const headerText = 'MQ1,1,384,1,2,2,U08,1x1,2024-01-01,100ns,0,0'
  const output = new Uint8Array(388)
  output.fill(0x20, 0, 384)
  output.set(text(headerText))
  output.set([1, 2, 3, 4], 384)
  return output
}

describe('Milestone H interchange and detector readers', () => {
  it.each(['u2', 'f2'] as const)('reuses only released NPY %s blocks and tiles', async (dtype) => {
    const values = Array.from({ length: 18 }, (_, i) => 0x3c00 + i)
    const reader = createNpyReader({ limits: { rowsPerBlock: 2 } })
    const dataset = await openDataset(
      reader,
      context('array.npy', npy([9, 2], values, false, dtype)),
    )
    const selection = { displayAxes: ['axis1', 'axis0'], fixedIndices: [] } as const
    await checkReleasedBlocks(dataset.readPlane(selection))
    const source = scientificDatasetToNumericTileSource(dataset)
    await checkReleasedBlocks(source.readNumericTiles(selection))
    const expected = dtype === 'u2' ? values : values.map((_, i) => 1 + i / 1024)
    await expect(planeValues(dataset)).resolves.toEqual(expected)
  })

  it('reads the |b1 dtype NumPy writes for boolean masks', async () => {
    const mask = new Uint8Array(132)
    mask.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, 118, 0])
    const header = "{'descr': '|b1', 'fortran_order': False, 'shape': (2, 2), }"
    mask.set(text(`${header.padEnd(117)}\n`), 10)
    mask.set([0, 1, 1, 0], 128)
    const dataset = await openDataset(npyReader, context('mask.npy', mask))
    expect(dataset.descriptor.sampleType).toBe('uint8')
    await expect(planeValues(dataset)).resolves.toEqual([0, 1, 1, 0])
  })

  it('reads C-order and Fortran-order NPY arrays without inventing axis semantics', async () => {
    const c = await openDataset(npyReader, context('array.npy', npy([2, 3], [1, 2, 3, 4, 5, 6])))
    expect(c.descriptor.axes.map(({ id, length, kind }) => ({ id, length, kind }))).toEqual([
      { id: 'axis1', length: 3, kind: 'index' },
      { id: 'axis0', length: 2, kind: 'index' },
    ])
    await expect(planeValues(c)).resolves.toEqual([1, 2, 3, 4, 5, 6])

    const f = await openDataset(
      npyReader,
      context('fortran.npy', npy([3, 2], [1, 2, 3, 4, 5, 6], true)),
    )
    await expect(planeValues(f)).resolves.toEqual([1, 2, 3, 4, 5, 6])
  })

  it('coalesces sequential packed NPY rows into one source read per output block', async () => {
    const values = Array.from({ length: 32 }, (_value, index) => index + 1)
    const bytes = npy([8, 4], values)
    const dataOffset = 10 + new DataView(bytes.buffer).getUint16(8, true)
    const source = new TrackingSource(bytes)
    const reader = createNpyReader({ limits: { rowsPerBlock: 4 } })
    const document = await reader.open({
      primary: { id: 'primary', name: 'packed.npy', source },
    })
    const headerReads = source.reads.length
    const dataset = await document.openDataset('array')
    await expect(planeValues(dataset)).resolves.toEqual(values)
    expect(source.reads.slice(headerReads)).toEqual([
      { offset: dataOffset, length: 32 },
      { offset: dataOffset + 32, length: 32 },
    ])
  })

  it('keeps windowed interchange reads on selected row spans', async () => {
    const values = Array.from({ length: 32 }, (_value, index) => index + 1)
    const bytes = npy([4, 8], values)
    const dataOffset = 10 + new DataView(bytes.buffer).getUint16(8, true)
    const source = new TrackingSource(bytes)
    const document = await npyReader.open({
      primary: { id: 'primary', name: 'window.npy', source },
    })
    source.reads.splice(0)
    const dataset = await document.openDataset('array')
    const selected: number[] = []
    for await (const block of dataset.readPlane({
      displayAxes: ['axis1', 'axis0'],
      fixedIndices: [],
      x: 2,
      y: 1,
      width: 3,
      height: 2,
    })) {
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let y = 0; y < block.height; y += 1) {
        for (let x = 0; x < block.width; x += 1) {
          selected.push(readRasterSample(block.data, view, y * block.stride + x * 2, 'uint16'))
        }
      }
    }
    expect(selected).toEqual([11, 12, 13, 19, 20, 21])
    expect(source.reads).toEqual([
      { offset: dataOffset + 20, length: 6 },
      { offset: dataOffset + 36, length: 6 },
    ])
  })

  it('reads native-order HyperSpy RPL vectors while rejecting ambiguous multi-byte data', async () => {
    const hdr =
      'key\tvalue\nwidth\t1\nheight\t1\ndepth\t3\ndata-type\tfloat\ndata-length\t4\nbyte-order\tdont-care\nrecord-by\tvector\ndepth-name\tEnergy\n'
    const raw = resource('raw', 'test.raw', new Uint8Array(new Float32Array([5, -2, 4]).buffer))
    const source = (prefix: string) => context('test.rpl', text(prefix + hdr), { 'test.raw': raw })
    const d = await openDataset(rplReader, source(';File created by HyperSpy version 1.1.2\n'))
    expect(d.descriptor.axes.map((a) => a.id)).toEqual(['Energy'])
    expect(await seriesValues(d)).toEqual([5, -2, 4])
    await expect(rplReader.open(source(''))).rejects.toThrow('explicit byte order')
  })

  it('preserves one extra complete EMSA 1.0 point with a diagnostic and strict count option', async () => {
    const spectrum = (values: string, mode = 'XY') =>
      context(
        'signal.msa',
        text(`#FORMAT: EMSA/MAS Spectral Data File
#VERSION: 1.0
#NPOINTS: 1
#NCOLUMNS: 1
#DATATYPE: ${mode}
#OFFSET: 0
#XPERCHAN: 1
#XLABEL:
#TITLE:
#SPECTRUM:
${values}
#ENDOFDATA:`),
      )
    for (const s of [spectrum('0,5\n1,6'), spectrum('5,6', 'Y')]) {
      const d = await openDataset(emsaReader, s)
      expect(await seriesValues(d)).toEqual([5, 6])
      expect(d.descriptor.metadata?.pointCountMismatch).toEqual({ declared: 1, actual: 2 })
      await expect(createEmsaReader({ strictPointCount: true }).open(s)).rejects.toThrow('NPOINTS')
      await expect(createEmsaReader({ limits: { maxPoints: 1 } }).open(s)).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
    }
    for (const s of ['1', '0,1,2', '0,1,2,3,4,5'])
      await expect(emsaReader.open(spectrum(s))).rejects.toThrow('NPOINTS')
  })

  it('reads paired RPL/RAW vector records with sidecar calibration', async () => {
    const header = text(`key\tvalue
width\t2
height\t2
depth\t2
data-type\tunsigned
data-length\t1
byte-order\tdont-care
record-by\tvector
width-scale\t0.5
width-units\tnm
height-scale\t1
height-units\tnm
ev-per-chan\t10
signal\tEDS
`)
    const raw = resource('raw', 'map.raw', Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7]))
    const dataset = await openDataset(rplReader, context('map.rpl', header, { 'map.raw': raw }))
    expect(dataset.descriptor.axes.map(({ id }) => id)).toEqual(['depth', 'x', 'y'])
    expect(dataset.descriptor.axes[0]).toMatchObject({ unit: 'eV', coordinates: { step: 10 } })
    await expect(
      planeValues(dataset, ['x', 'y'], [{ axisId: 'depth', index: 1 }]),
    ).resolves.toEqual([1, 3, 5, 7])
  })

  it('reads EMSA Y and XY spectra with native calibrated series coordinates', async () => {
    const y = text(`#FORMAT: EMSA/MAS Spectral Data File
#VERSION: 1.0
#TITLE: Test
#NPOINTS: 3
#DATATYPE: Y
#XUNITS: eV
#YUNITS: counts
#OFFSET: 100
#XPERCHAN: 5
#SPECTRUM:
1, 2, 3
#ENDOFDATA:
`)
    const registry = new ScientificReaderRegistry(await loadCandidateScientificBrowserReaders())
    const spectrum = await registry.open(context('spectrum.bin', y))
    expect(spectrum.reader.id).toBe(emsaReader.descriptor.id)
    const yDataset = await spectrum.openDataset('spectrum')
    expect(yDataset.descriptor.axes[0]).toMatchObject({
      unit: 'eV',
      coordinates: { type: 'linear', origin: 100, step: 5 },
    })
    await expect(seriesValues(yDataset)).resolves.toEqual([1, 2, 3])

    const xy = text(`#FORMAT: EMSA/MAS Spectral Data File
#NPOINTS: 3
#DATATYPE: XY
#SPECTRUM:
1, 9, 2, 8, 4, 7
#ENDOFDATA:
`)
    const xyDataset = await openDataset(emsaReader, context('lookup.emsa', xy))
    expect(xyDataset.descriptor.axes[0]?.coordinates).toEqual({ type: 'lookup', values: [1, 2, 4] })
    await expect(seriesValues(xyDataset)).resolves.toEqual([9, 8, 7])
  })

  it('reads attached and gzip NRRD arrays with vector-valued direction fields', async () => {
    const header = text(`NRRD0005
type: ushort
dimension: 2
sizes: 2 2
encoding: raw
endian: little
space directions: (0.5, 0, 0) (0, 2, 0)
space origin: (10, 20, 0)
units: "mm" "mm"

`)
    const bytes = new Uint8Array(header.byteLength + 8)
    bytes.set(header)
    const view = new DataView(bytes.buffer)
    for (const [index, value] of [1, 2, 3, 4].entries()) {
      view.setUint16(header.byteLength + index * 2, value, true)
    }
    const dataset = await openDataset(nrrdReader, context('array.nrrd', bytes))
    expect(dataset.descriptor.axes[0]).toMatchObject({ unit: 'mm', coordinates: { step: 0.5 } })
    await expect(planeValues(dataset)).resolves.toEqual([1, 2, 3, 4])

    const gzHeader = text(`NRRD0005
type: uchar
dimension: 2
sizes: 2 2
encoding: gzip

`)
    const compressed = Uint8Array.from(gzipSync(Uint8Array.from([5, 6, 7, 8])))
    const gz = new Uint8Array(gzHeader.byteLength + compressed.byteLength)
    gz.set(gzHeader)
    gz.set(compressed, gzHeader.byteLength)
    await expect(
      planeValues(await openDataset(nrrdReader, context('array-gzip.nrrd', gz))),
    ).resolves.toEqual([5, 6, 7, 8])
  })

  it('reads local MHA and detached MHD payloads', async () => {
    const localHeader = text(`ObjectType = Image
NDims = 2
DimSize = 2 2
ElementType = MET_UCHAR
ElementSpacing = 0.25 0.5
ElementDataFile = LOCAL
`)
    const mha = new Uint8Array(localHeader.byteLength + 4)
    mha.set(localHeader)
    mha.set([0, 2, 3, 4], localHeader.byteLength)
    const registry = new ScientificReaderRegistry(await loadCandidateScientificBrowserReaders())
    const image = await registry.open(context('image.bin', mha))
    expect(image.reader.id).toBe(metaImageReader.descriptor.id)
    await expect(planeValues(await image.openDataset('image'))).resolves.toEqual([0, 2, 3, 4])

    const mhd = text(`ObjectType = Image
NDims = 2
DimSize = 2 1
ElementType = MET_USHORT
ElementByteOrderMSB = True
ElementDataFile = image.raw
`)
    const raw = resource('raw', 'image.raw', Uint8Array.from([0, 10, 0, 20]))
    await expect(
      planeValues(
        await openDataset(metaImageReader, context('image.mhd', mhd, { 'image.raw': raw })),
      ),
    ).resolves.toEqual([10, 20])
  })

  it('reads NIfTI-1, gzip-wrapped NIfTI-1, and NIfTI-2 arrays', async () => {
    const first = await openDataset(niftiReader, context('volume.nii', nifti1()))
    expect(first.descriptor.sampleType).toBe('float64')
    expect(first.descriptor.axes[0]).toMatchObject({ unit: 'mm', coordinates: { step: 0.5 } })
    await expect(planeValues(first)).resolves.toEqual([7, 15])

    const compressed = Uint8Array.from(gzipSync(nifti1()))
    await expect(
      planeValues(await openDataset(niftiReader, context('volume.nii.gz', compressed))),
    ).resolves.toEqual([7, 15])

    await expect(
      planeValues(await openDataset(niftiReader, context('volume-v2.nii', nifti2()))),
    ).resolves.toEqual([1, 2, 3, 4])
  })

  it('applies NIfTI scaling across a coalesced multi-row plane', async () => {
    const bytes = scaledNifti1Plane(2, 3, [1, 2, 3, 4, 5, 6])
    const source = new TrackingSource(bytes)
    const document = await niftiReader.open({
      primary: { id: 'primary', name: 'scaled.nii', source },
    })
    source.reads.splice(0)
    const dataset = await document.openDataset('volume')
    await expect(planeValues(dataset)).resolves.toEqual([3, 5, 7, 9, 11, 13])
    expect(dataset.descriptor.sampleType).toBe('float64')
    expect(source.reads).toEqual([{ offset: 352, length: 12 }])
  })

  it('ignores scl_inter when scl_slope is zero in NIfTI-1 and NIfTI-2', async () => {
    const bytes = modifiedNifti1((view) => {
      view.setFloat32(112, 0, true)
      view.setFloat32(116, 9, true)
    })
    const dataset = await openDataset(niftiReader, context('unscaled.nii', bytes))
    await expect(planeValues(dataset)).resolves.toEqual([3, 7])
    expect(dataset.descriptor.metadata).toMatchObject({
      rawSlope: 0,
      rawIntercept: 9,
      slope: 1,
      intercept: 0,
    })

    const version2 = nifti2()
    const version2View = new DataView(version2.buffer)
    version2View.setFloat64(176, 0, true)
    version2View.setFloat64(184, 11, true)
    const version2Dataset = await openDataset(niftiReader, context('unscaled-v2.nii', version2))
    await expect(planeValues(version2Dataset)).resolves.toEqual([1, 2, 3, 4])
    expect(version2Dataset.descriptor.metadata).toMatchObject({
      rawSlope: 0,
      rawIntercept: 11,
      slope: 1,
      intercept: 0,
    })
  })

  it('maps axis-aligned NIfTI sform flips and permutations to signed world axes', async () => {
    const flipped = modifiedNifti1((view) => {
      view.setInt16(254, 1, true)
      const matrix = [-2, 0, 0, 1_000_000_000, 0, 3, 0, 20, 0, 0, 4, 30]
      matrix.forEach((value, index) => {
        view.setFloat32(280 + index * 4, value, true)
      })
    })
    const flippedDataset = await openDataset(niftiReader, context('flipped.nii', flipped))
    expect(flippedDataset.descriptor.axes.slice(0, 2)).toMatchObject([
      {
        id: 'x',
        unit: 'mm',
        coordinates: { type: 'linear', origin: 1_000_000_000, step: -2 },
      },
      { id: 'y', unit: 'mm', coordinates: { type: 'linear', origin: 20, step: 3 } },
    ])

    const permuted = modifiedNifti1((view) => {
      view.setInt16(254, 1, true)
      const matrix = [0, -3, 0, 10, 2, 0, 0, 20, 0, 0, 4, 30]
      matrix.forEach((value, index) => {
        view.setFloat32(280 + index * 4, value, true)
      })
    })
    const permutedDataset = await openDataset(niftiReader, context('permuted.nii', permuted))
    expect(permutedDataset.descriptor.axes.slice(0, 2)).toMatchObject([
      { id: 'y', coordinates: { type: 'linear', origin: 20, step: 2 } },
      { id: 'x', coordinates: { type: 'linear', origin: 10, step: -3 } },
    ])
  })

  it('uses qform when sform is absent and avoids separable claims for rotation or shear', async () => {
    const qform = modifiedNifti1((view) => {
      view.setInt16(252, 1, true)
      view.setFloat32(264, Math.SQRT1_2, true)
      view.setFloat32(268, 11, true)
      view.setFloat32(272, 12, true)
    })
    const qformDataset = await openDataset(niftiReader, context('qform.nii', qform))
    expect(qformDataset.descriptor.axes.slice(0, 2)).toMatchObject([
      { id: 'y', coordinates: { type: 'linear', origin: 12 } },
      { id: 'x', coordinates: { type: 'linear', origin: 11 } },
    ])
    const qformY = qformDataset.descriptor.axes[0]
    const qformX = qformDataset.descriptor.axes[1]
    expect(qformY?.coordinates.type === 'linear' ? qformY.coordinates.step : undefined).toBeCloseTo(
      0.5,
    )
    expect(qformX?.coordinates.type === 'linear' ? qformX.coordinates.step : undefined).toBeCloseTo(
      -2,
    )
    expect(qformDataset.descriptor.metadata).toMatchObject({ affine: { source: 'qform' } })

    const nonseparableCases: readonly (readonly [string, readonly number[]])[] = [
      ['rotated', [1, -1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0]],
      ['sheared', [1, 0.25, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]],
    ]
    for (const [name, matrix] of nonseparableCases) {
      const bytes = modifiedNifti1((view) => {
        view.setInt16(254, 1, true)
        matrix.forEach((value, index) => {
          view.setFloat32(280 + index * 4, value, true)
        })
      })
      const dataset = await openDataset(niftiReader, context(`${name}.nii`, bytes))
      expect(dataset.descriptor.axes.slice(0, 2)).toMatchObject([
        { id: 'voxel-x', kind: 'index', coordinates: { type: 'index' } },
        { id: 'voxel-y', kind: 'index', coordinates: { type: 'index' } },
      ])
      expect(dataset.descriptor.metadata).toMatchObject({
        affine: { source: 'sform', matrix },
        warnings: [{ code: 'non-separable-affine' }],
      })
    }
  })

  it('keeps incomplete NIfTI spatial calibration as raw metadata and index axes', async () => {
    const bytes = modifiedNifti1((view) => view.setFloat32(80, 0, true))
    const dataset = await openDataset(niftiReader, context('incomplete.nii', bytes))
    const xAxis = dataset.descriptor.axes[0]
    expect(xAxis).toMatchObject({ id: 'x', coordinates: { type: 'index' } })
    expect(xAxis).not.toHaveProperty('unit')
    expect(xAxis).not.toHaveProperty('calibration')
    expect(dataset.descriptor.metadata).toMatchObject({
      pixdim: expect.arrayContaining([0]),
      warnings: expect.arrayContaining([
        expect.objectContaining({ code: 'incomplete-axis-calibration' }),
      ]),
    })
  })

  it('classifies NIfTI affine columns relative to their own scale', async () => {
    const tinySteps = modifiedNifti1((view) => {
      view.setFloat32(80, 5e-7, true)
      view.setFloat32(84, 2e-6, true)
      view.setUint8(123, 1)
    })
    const tinyDataset = await openDataset(niftiReader, context('tiny-steps.nii', tinySteps))
    const tinyX = tinyDataset.descriptor.axes[0]
    const tinyY = tinyDataset.descriptor.axes[1]
    expect(tinyX).toMatchObject({ unit: 'm', coordinates: { type: 'linear' } })
    expect(tinyY).toMatchObject({ unit: 'm', coordinates: { type: 'linear' } })
    expect(tinyX?.coordinates.type === 'linear' ? tinyX.coordinates.step : undefined).toBeCloseTo(
      5e-7,
    )
    expect(tinyY?.coordinates.type === 'linear' ? tinyY.coordinates.step : undefined).toBeCloseTo(
      2e-6,
    )

    const anisotropic = modifiedNifti1((view) => {
      view.setInt16(254, 1, true)
      view.setUint8(123, 1)
      const matrix = [100, 1e-12, 0, 0, 0, 5e-5, 0, 0, 0, 0, 1, 0]
      matrix.forEach((value, index) => {
        view.setFloat32(280 + index * 4, value, true)
      })
    })
    const anisotropicDataset = await openDataset(
      niftiReader,
      context('anisotropic.nii', anisotropic),
    )
    expect(anisotropicDataset.descriptor.axes.slice(0, 2)).toMatchObject([
      { id: 'x', coordinates: { type: 'linear' } },
      { id: 'y', coordinates: { type: 'linear' } },
    ])
    const anisotropicX = anisotropicDataset.descriptor.axes[0]
    const anisotropicY = anisotropicDataset.descriptor.axes[1]
    expect(
      anisotropicX?.coordinates.type === 'linear' ? anisotropicX.coordinates.step : undefined,
    ).toBeCloseTo(100)
    expect(
      anisotropicY?.coordinates.type === 'linear' ? anisotropicY.coordinates.step : undefined,
    ).toBeCloseTo(5e-5)

    const smallShear = modifiedNifti1((view) => {
      view.setInt16(254, 1, true)
      const matrix = [100, 1e-3, 0, 0, 0, 5e-5, 0, 0, 0, 0, 1, 0]
      matrix.forEach((value, index) => {
        view.setFloat32(280 + index * 4, value, true)
      })
    })
    const smallShearDataset = await openDataset(niftiReader, context('small-shear.nii', smallShear))
    expect(smallShearDataset.descriptor.metadata).toMatchObject({
      warnings: [{ code: 'non-separable-affine' }],
    })
  })

  it('rejects non-finite NIfTI header fields explicitly', async () => {
    const cases = [
      ['unused-qform', (view: DataView) => view.setFloat32(256, Number.NaN, true)],
      [
        'selected-sform',
        (view: DataView) => {
          view.setInt16(254, 1, true)
          view.setFloat32(280, Number.NaN, true)
        },
      ],
      ['unused-pixdim', (view: DataView) => view.setFloat32(88, Number.NaN, true)],
    ] as const
    for (const [name, modify] of cases) {
      await expect(
        openDataset(niftiReader, context(`${name}.nii`, modifiedNifti1(modify))),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })

  it('exposes BLO navigator and diffraction frames in stored detector row order', async () => {
    const document = await blockfileReader.open(context('scan.blo', blockfile()))
    expect(document.datasets.map(({ id }) => id)).toEqual(['diffraction', 'navigator'])
    await expect(planeValues(await document.openDataset('navigator'))).resolves.toEqual([
      10, 20, 30, 40,
    ])
    await expect(
      planeValues(
        await document.openDataset('diffraction'),
        ['kx', 'ky'],
        [
          { axisId: 'scanX', index: 1 },
          { axisId: 'scanY', index: 0 },
        ],
      ),
    ).resolves.toEqual([5, 6, 7, 8])
    const diffraction = await document.openDataset('diffraction')
    const bottomRight: number[] = []
    for await (const block of diffraction.readPlane({
      displayAxes: ['kx', 'ky'],
      fixedIndices: [
        { axisId: 'scanX', index: 1 },
        { axisId: 'scanY', index: 0 },
      ],
      x: 1,
      y: 1,
      width: 1,
      height: 1,
    })) {
      bottomRight.push(...block.data)
      block.release?.()
    }
    expect(bottomRight).toEqual([8])
  })

  it('reads processed Merlin MIB frames and rejects packed raw R64 data', async () => {
    const dataset = await openDataset(mibReader, context('detector.mib', mib()))
    await expect(
      planeValues(dataset, ['kx', 'ky'], [{ axisId: 'frame', index: 0 }]),
    ).resolves.toEqual([3, 4, 1, 2])
    const raw = mib()
    raw.set(text('R64'), 'MQ1,1,384,1,2,2,'.length)
    await expect(mibReader.open(context('raw.mib', raw))).rejects.toThrow(/R64/u)
  })

  it('reads rectangular ANG and CTF orientation maps and rejects hexagonal ANG grids', async () => {
    const ang = text(`# GRID: SqrGrid
# XSTEP: 1
# YSTEP: 2
# NCOLS_ODD: 2
# NCOLS_EVEN: 2
# NROWS: 2
0.1 0.2 0.3 0 0 10 0.9 1
0.4 0.5 0.6 1 0 11 0.8 1
0.7 0.8 0.9 0 2 12 0.7 2
1.0 1.1 1.2 1 2 13 0.6 2
`)
    const angDataset = await openDataset(ebsdTextReader, context('map.ang', ang))
    expect(angDataset.descriptor.components.map(({ id }) => id)).toEqual([
      'euler1',
      'euler2',
      'euler3',
      'xPosition',
      'yPosition',
      'imageQuality',
      'confidenceIndex',
      'phase',
    ])
    expect((await planeValues(angDataset)).slice(0, 8)).toEqual([0.1, 0.2, 0.3, 0, 0, 10, 0.9, 1])

    const ctf = text(`Channel Text File
Prj test
XCells 2
YCells 1
XStep 0.5
YStep 1
Phases 0
Phase X Y Bands Error Euler1 Euler2 Euler3 MAD BC BS
1 0 0 8 0 10 20 30 0.5 100 20
1 0.5 0 8 0 11 21 31 0.6 101 21
`)
    const ctfDataset = await openDataset(ebsdTextReader, context('map.ctf', ctf))
    expect((await planeValues(ctfDataset)).slice(0, 11)).toEqual([
      1, 0, 0, 8, 0, 10, 20, 30, 0.5, 100, 20,
    ])

    const hex = new TextEncoder().encode(
      new TextDecoder().decode(ang).replace('SqrGrid', 'HexGrid'),
    )
    await expect(ebsdTextReader.open(context('hex.ang', hex))).rejects.toThrow(/Hexagonal/u)
  })

  it('keeps uncompressed NIfTI metadata and selected reads lazy across a sparse source', async () => {
    const sparse = new Uint8Array(1_000_004)
    sparse.set(nifti1().subarray(0, 348))
    const view = new DataView(sparse.buffer)
    view.setFloat32(108, 1_000_000, true)
    sparse.set(text('n+1\0'), 344)
    view.setInt16(1_000_000, 3, true)
    view.setInt16(1_000_002, 7, true)
    const source = new TrackingSource(sparse)
    const document = await niftiReader.open({
      primary: { id: 'sparse', name: 'sparse.nii', source },
    })
    expect(source.reads).toEqual([
      { offset: 0, length: 2 },
      { offset: 0, length: 540 },
    ])
    const dataset = await document.openDataset('volume')
    await expect(planeValues(dataset)).resolves.toEqual([7, 15])
    expect(source.reads.slice(2)).toEqual([{ offset: 1_000_000, length: 4 }])
  })

  it('resolves detached NRRD data and preserves the same descriptor and samples', async () => {
    const header = text(`NRRD0005
type: uchar
dimension: 2
sizes: 2 2
encoding: raw
data file: payload.raw
`)
    const raw = resource('raw', 'payload.raw', Uint8Array.from([4, 3, 2, 1]))
    const detached = await openDataset(
      nrrdReader,
      context('array.nhdr', header, { 'payload.raw': raw }),
    )
    await expect(planeValues(detached)).resolves.toEqual([4, 3, 2, 1])
    expect(detached.descriptor.axes.map(({ id, length }) => ({ id, length }))).toEqual([
      { id: 'axis0', length: 2 },
      { id: 'axis1', length: 2 },
    ])
  })

  it('enforces operation, element, compression, cancellation, and truncation limits', async () => {
    const operationLimited = createNpyReader({
      limits: { maxReadOperations: 1, rowsPerBlock: 1 },
    })
    const dataset = await openDataset(
      operationLimited,
      context('limited.npy', npy([2, 2], [1, 2, 3, 4])),
    )
    await expect(planeValues(dataset)).rejects.toThrow(/maxReadOperations/u)
    await expect(
      createNpyReader({ limits: { maxElements: 3 } }).open(
        context('too-many.npy', npy([2, 2], [1, 2, 3, 4])),
      ),
    ).rejects.toThrow(/element count/u)

    const corruptHeader = text(`NRRD0005
type: uchar
dimension: 2
sizes: 2 2
encoding: gzip

`)
    const corrupt = new Uint8Array(corruptHeader.byteLength + 4)
    corrupt.set(corruptHeader)
    corrupt.set([1, 2, 3, 4], corruptHeader.byteLength)
    await expect(nrrdReader.open(context('corrupt.nrrd', corrupt))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })

    const controller = new AbortController()
    controller.abort(new DOMException('cancelled', 'AbortError'))
    await expect(
      emsaReader.open({ ...context('cancelled.msa', text('unused')), signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })

    await expect(
      npyReader.open(context('truncated.npy', npy([2, 2], [1, 2, 3, 4]).slice(0, -1))),
    ).rejects.toThrow(/exactly one complete array/u)
    await expect(
      blockfileReader.open(context('truncated.blo', blockfile().slice(0, -1))),
    ).rejects.toThrow(/file size/u)
    await expect(mibReader.open(context('truncated.mib', mib().slice(0, -1)))).rejects.toThrow(
      /incomplete frame/u,
    )

    const detachedHeader = text(`NRRD0005
type: uchar
dimension: 1
sizes: 1
encoding: gzip
data file: oversized.raw
`)
    const detachedSource = new TrackingSource(new Uint8Array(16))
    await expect(
      createNrrdReader({ limits: { maxInputBytes: 8 } }).open({
        ...context('oversized.nhdr', detachedHeader),
        companions: {
          async resolve() {
            return { id: 'oversized', name: 'oversized.raw', source: detachedSource }
          },
        },
      }),
    ).rejects.toThrow(/maxInputBytes/u)
    expect(detachedSource.reads).toEqual([])

    const oversizedBlo = new Uint8Array(blockfile().byteLength + 2)
    oversizedBlo.set(blockfile().subarray(0, 240))
    oversizedBlo.set([1, 2], 240)
    oversizedBlo.set(blockfile().subarray(240), 242)
    const oversizedBloView = new DataView(oversizedBlo.buffer)
    oversizedBloView.setUint32(8, 242, true)
    oversizedBloView.setUint32(12, 246, true)
    await expect(
      createBlockfileReader({ limits: { maxHeaderBytes: 241 } }).open(
        context('oversized-header.blo', oversizedBlo),
      ),
    ).rejects.toThrow(/header exceeds/u)

    await expect(
      createEbsdTextReader({ limits: { maxDecodedBytes: 64 } }).open(
        context(
          'oversized.ang',
          text(`# GRID: SqrGrid
# XSTEP: 1
# YSTEP: 1
# NCOLS_ODD: 2
# NCOLS_EVEN: 2
# NROWS: 1
0 0 0 0 0 1 1 1
0 0 0 1 0 1 1 1
`),
        ),
      ),
    ).rejects.toThrow(/maxDecodedBytes/u)
  })
})

it.each([
  ['radar.pvol.h5', 'purejsimage/odim-h5'],
  ['velox-stream.emd', 'purejsimage/velox-emd'],
] as const)('leaves room for HDF5 metadata when detecting %s as scan.h5', async (file, id) => {
  const registry = new ScientificReaderRegistry(await loadCandidateScientificBrowserReaders())
  const bytes = readFileSync(`tests/fixtures/scientific-containers/${file}`)
  // Larger files can require three more 4 KiB pages in each of the two EMD probes.
  const detection = await registry.detect({
    primary: resource('primary', 'scan.h5', bytes),
    probeLimits: { maxTotalBytes: 40_960 },
  })
  expect(detection.reader.id).toBe(id)
})

it('detects a renamed NPY array within the default full-catalog budget', async () => {
  const registry = new ScientificReaderRegistry(
    await loadCandidateScientificBrowserReaders({ name: 'array.bin' }),
  )
  const input = context('array.bin', npy([256, 256], Array<number>(65536).fill(17)))
  expect((await registry.open(input)).reader.id).toBe('purejsimage/npy')
  await expect(
    registry.detect({ ...input, probeLimits: { maxTotalBytes: 32 } }),
  ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

it.each(['a.raw', 'a.bin'])(
  'opens an ENVI pair with %s in either order and rejects an ambiguous sibling',
  async (binary) => {
    const header = text(
      'ENVI\nsamples = 2\nlines = 1\nbands = 1\nfile type = ENVI Standard\ndata type = 1\ninterleave = bsq\nbyte order = 0\n',
    )
    const raw = Uint8Array.of(1, 101)
    const pair = {
      [binary]: resource('raw', binary, raw),
      'a.hdr': resource('hdr', 'a.hdr', header),
    }
    for (const name of ['a.hdr', binary]) {
      const registry = new ScientificReaderRegistry(
        await loadCandidateScientificBrowserReaders({ name }),
      )
      const doc = await registry.open(context(name, name === 'a.hdr' ? header : raw, pair))
      expect(
        await planeValues(
          await doc.openDataset('raster'),
          ['x', 'y'],
          [{ axisId: 'channel', index: 0 }],
        ),
      ).toEqual([1, 101])
      await expect(
        registry.open(
          context('a.hdr', header, { ...pair, 'a.dat': resource('dat', 'a.dat', raw) }),
        ),
      ).rejects.toThrow(/ambiguous/)
    }
  },
)
