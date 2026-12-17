import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { rasterSampleBytes } from '../src/raster.ts'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { type ScientificOpenContext, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createPds4Reader, pds4Reader } from '../src/scientific/readers/pds4.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const folder = 'tests/fixtures/scientific-containers/'
const xml = readFileSync(`${folder}mars.xml`, 'utf8')
const img = readFileSync(`${folder}mars.img`)
const raw = new ScientificReaderRegistry([pds4Reader])
const physical = new ScientificReaderRegistry([createPds4Reader({ values: 'physical' })])

const context = (
  text = xml,
  files: Readonly<Record<string, ImageSource>> = { 'mars.img': new MemorySource(img) },
): ScientificOpenContext => ({
  primary: {
    id: 'label',
    name: 'sol/mars.xml',
    source: new MemorySource(new TextEncoder().encode(text)),
  },
  companions: {
    async resolve(request) {
      if (request.kind !== 'relative-name' || !request.name.startsWith('sol/')) return undefined
      const name = request.name.slice(4)
      const source = files[name]
      return source ? { id: name, name: request.name, source } : undefined
    },
  },
})

const read = async (
  dataset: ScientificDataset,
  band?: number,
  x = 0,
  y = 0,
  width = 3,
  height = 2,
) => {
  const result: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: band === undefined ? [] : [{ axisId: 'band', index: band }],
    x,
    y,
    width,
    height,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const type = block.format.sampleType
    expect(type).toBe(dataset.descriptor.sampleType)
    for (let i = 0; i < view.byteLength; i += rasterSampleBytes(type))
      result.push(readRasterSample(block.data, view, i, type))
    block.release?.()
  }
  return result
}

type Axis = 'Sample' | 'Line' | 'Band'
const image = (
  id: string,
  dataType: string,
  order: readonly Axis[],
  offset = 0,
  calibration = '',
  special = '',
) => {
  const tag = order.length === 3 ? 'Array_3D_Image' : 'Array_2D_Image'
  const axes = order.map(
    (axis, index) => `<Axis_Array>
    <axis_name>${axis}</axis_name><elements>${axis === 'Sample' ? 3 : 2}</elements>
    <sequence_number>${index + 1}</sequence_number></Axis_Array>`,
  )
  return `<${tag}><local_identifier>${id}</local_identifier>
    <offset unit="byte">${offset}</offset><axes>${order.length}</axes>
    <axis_index_order>Last Index Fastest</axis_index_order>
    <Element_Array><data_type>${dataType}</data_type>${calibration}</Element_Array>
    ${axes.join('')}${special}</${tag}>`
}

const area = (name: string, arrays: string) => `<File_Area_Observational>
  <File><file_name>${name}</file_name></File>${arrays}</File_Area_Observational>`
const label = (areas: string) =>
  `<Product_Observational xmlns="http://pds.nasa.gov/pds4/pds/v1">${areas}</Product_Observational>`

describe('NASA PDS4 detached image arrays', () => {
  it('resolves the named companion and reads only two off-center row segments', async () => {
    // Independent check: gdal_translate -of XYZ -b 2 -srcwin 1 1 2 2 mars.xml /vsistdout/
    const reads: number[][] = []
    const doc = await raw.open(
      context(xml, {
        'mars.img': {
          size: img.length,
          async read(offset, length) {
            reads.push([offset, length])
            return img.subarray(offset, offset + length)
          },
        },
      }),
    )
    expect(doc.metadata.pds4).toMatchObject({
      title: 'Synthetic two-band Mars image',
      instruments: ['Example camera'],
      targets: ['Mars'],
      processingLevel: 'Calibrated',
      logicalIdentifier: 'urn:example:pds:synthetic:data:mars',
    })
    expect(doc.datasets[0]?.identity.resources.map((r) => r.id)).toEqual(['label', 'mars.img'])
    const data = await doc.openDataset('image')
    expect(data.descriptor.axes.map((a) => [a.id, a.kind, a.length])).toEqual([
      ['x', 'space', 4],
      ['y', 'space', 3],
      ['band', 'channel', 2],
    ])
    expect(data.descriptor).toMatchObject({
      sampleType: 'int16',
      noDataValue: -32768,
      metadata: {
        pds4: {
          fileName: 'mars.img',
          offset: 16,
          dataType: 'SignedMSB2',
          scalingFactor: 0.5,
          valueOffset: -10,
          specialConstants: { missing_constant: -32768, invalid_constant: -32767 },
          unit: 'K',
          values: 'raw',
        },
      },
    })
    expect(data.descriptor.components[0]?.unit).toBeUndefined()
    expect(reads).toEqual([])
    expect(await read(data, 1, 1, 1, 2, 2)).toEqual([111, -32768, 121, 122])
    expect(reads).toEqual([
      [50, 4],
      [58, 4],
    ])
    expect(await read(data, 0)).toEqual([-32767, 1, 2, 10, 11, 12])
    await expect(read(data, 2)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(read(data)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('masks special codes before scaling, retaining physical units and a separate cache identity', async () => {
    const doc = await physical.open(context())
    expect(doc.reader.version).not.toBe((await raw.open(context())).reader.version)
    const data = await doc.openDataset('image')
    expect(data.descriptor).toMatchObject({
      sampleType: 'float64',
      noDataValue: NaN,
      components: [{ unit: 'K' }],
    })
    expect(await read(data, 1, 1, 1, 2, 2)).toEqual([45.5, NaN, 50.5, 51])
    expect(await read(data, 0)).toEqual([NaN, -9.5, -9, -5, -4.5, -4])
    const zeroScale = await physical.open(context(xml.replace('>0.5<', '>0<')))
    expect(await read(await zeroScale.openDataset('image'), 1, 1, 1, 2, 2)).toEqual([
      -10,
      NaN,
      -10,
      -10,
    ])
  })

  it('uses sequence numbers for line- and pixel-interleaved bands with little-endian data', async () => {
    const byLine = image('line', 'UnsignedLSB2', ['Line', 'Band', 'Sample'])
    const byPixel = image('pixel', 'UnsignedLSB2', ['Line', 'Sample', 'Band'], 24)
    const samples = [
      1, 2, 3, 401, 402, 403, 4, 5, 6, 404, 405, 406, 1, 401, 2, 402, 3, 403, 4, 404, 5, 405, 6,
      406,
    ]
    const bytes = new Uint8Array(48)
    const view = new DataView(bytes.buffer)
    for (const [i, v] of samples.entries()) view.setUint16(2 * i, v, true)
    const reordered = byPixel.replace(
      /(<Axis_Array>.*?<\/Axis_Array>)(<Axis_Array>.*?<\/Axis_Array>)/s,
      '$2$1',
    )
    const doc = await raw.open(
      context(label(area('mixed.bin', byLine + reordered)), {
        'mixed.bin': new MemorySource(bytes),
      }),
    )
    for (const id of ['line', 'pixel']) {
      const data = await doc.openDataset(id)
      expect(await read(data, 0)).toEqual([1, 2, 3, 4, 5, 6])
      expect(await read(data, 1, 1, 0, 2, 2)).toEqual([402, 403, 405, 406])
    }
  })

  it('keeps file identities and offsets separate for transposed and ordinary 2D arrays', async () => {
    const first = image('a', 'UnsignedByte', ['Sample', 'Line'], 1, '<unit>DN</unit>')
    const second = image('b', 'SignedByte', ['Line', 'Sample'])
    const text = label(area('a.img', first) + area('b.img', second))
    const doc = await raw.open(
      context(text, {
        'a.img': new MemorySource(Uint8Array.of(99, 1, 4, 2, 5, 3, 6)),
        'b.img': new MemorySource(Uint8Array.of(255, 2, 3, 4, 5, 6)),
      }),
    )
    expect(doc.datasets.map((d) => d.identity.resources.map((r) => r.id))).toEqual([
      ['a.img', 'label'],
      ['b.img', 'label'],
    ])
    const a = await doc.openDataset('a')
    expect(a.descriptor.components[0]?.unit).toBe('DN')
    expect(await read(a)).toEqual([1, 2, 3, 4, 5, 6])
    expect(await read(await doc.openDataset('b'))).toEqual([-1, 2, 3, 4, 5, 6])
    await expect(
      raw.open({
        ...context(text),
        companions: {
          async resolve() {
            return { id: 'same', source: new MemorySource(img) }
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('rounds decimal float32 sentinels in storage precision and keeps the valid endpoints', async () => {
    const calibration = '<scaling_factor>-2e0</scaling_factor><value_offset>0.5</value_offset>'
    const special = `<Special_Constants>
      <saturated_constant>0.1</saturated_constant><valid_minimum>0</valid_minimum>
      <valid_maximum>1</valid_maximum></Special_Constants>`
    const array = image('a', 'IEEE754LSBSingle', ['Line', 'Sample'], 0, calibration, special)
    const bytes = new Uint8Array(24)
    const view = new DataView(bytes.buffer)
    for (const [i, v] of [-1, 0, 0.1, 0.5, 1, 2].entries()) view.setFloat32(4 * i, v, true)
    const files = { 'f.img': new MemorySource(bytes) }
    const doc = await physical.open(context(label(area('f.img', array)), files))
    expect(await read(await doc.openDataset('a'))).toEqual([NaN, 0.5, NaN, -0.5, -1.5, NaN])
    const unmasked = await physical.open(
      context(label(area('f.img', array.replace(special, ''))), files),
    )
    expect(await read(await unmasked.openDataset('a'))).toEqual([
      2.5,
      0.5,
      0.5 - 2 * Math.fround(0.1),
      -0.5,
      -1.5,
      -3.5,
    ])
  })

  it('declines unrelated XML and rejects unsupported layouts explicitly', async () => {
    expect((await pds4Reader.probe(context('<root/>'))).confidence).toBe(0)
    for (const text of [
      xml.replace('SignedMSB2', 'ComplexMSB8'),
      xml.replace('Last Index Fastest', 'First Index Fastest'),
      xml.replaceAll('Array_3D_Image', 'Encoded_Image'),
      xml.replace('>Band<', '>Time<'),
      xml.replace('unit="byte">16</offset>', 'unit="bit">16</offset>'),
    ])
      await expect(raw.open(context(text))).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it('rejects unsafe names, missing or truncated companions and conflicting label fields', async () => {
    for (const text of [
      xml.replace('mars.img', '../mars.img'),
      xml.replace('mars.img', 'https://example.org/mars.img'),
      xml.replace('mars.img', 'absent.img'),
      xml.replace('</file_name>', '</file_name><file_size unit="byte">62</file_size>'),
      xml.replace('>3</axes>', '>2</axes>'),
      xml.replace('>3</sequence_number>', '>1</sequence_number>'),
      xml.replace('>Line<', '>Sample<'),
      xml.replace('>4</elements>', '>0</elements>'),
      xml.replace('0.5', 'NaN'),
      xml.replace('-32768', '-32769'),
      xml.replace('</value_offset>', '</value_offset><value_offset>1</value_offset>'),
      xml.replace(
        '</Special_Constants>',
        '<valid_minimum>1</valid_minimum><valid_maximum>0</valid_maximum></Special_Constants>',
      ),
    ])
      await expect(raw.open(context(text))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      raw.open(context(xml, { 'mars.img': new MemorySource(img.subarray(0, -1)) })),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('limits labels and unsafe array dimensions before any image payload read', async () => {
    await expect(
      pds4Reader.open({
        primary: {
          id: 'label',
          source: {
            size: 4_194_305,
            async read() {
              throw new Error('Unexpected read')
            },
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const enormous = xml.replace('>4</elements>', '>9007199254740991</elements>')
    await expect(raw.open(context(enormous))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})
