import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { bcfReader } from '../src/scientific/readers/bcf.ts'
import { MemorySource } from '../src/source.ts'

const bytes = () => Uint8Array.from(readFileSync('tests/fixtures/scientific-containers/image.bcf'))
const context = (data: Uint8Array) => ({
  primary: { name: 'image.bcf', id: 'image', source: new MemorySource(data) },
})
const chunk = (index: number) => 312 + 4096 * index
const lengthField = chunk(4) + 512 + 4

// Wrap the same XML in two independently deflated AACS blocks.
const compressed = () => {
  const file = bytes()
  const fields = new DataView(file.buffer)
  fields.setFloat32(292, 2.8, true)
  const start = chunk(6)
  const xml = file.slice(start, start + fields.getUint32(lengthField, true))
  file.fill(0, start)
  file.set(new TextEncoder().encode('AACS'), start)
  fields.setUint32(start + 4, 512, true)
  fields.setUint32(start + 12, 2, true)
  let offset = start + 128
  for (const block of [xml.subarray(0, 512), xml.subarray(512)]) {
    const data = deflateSync(block)
    fields.setUint32(offset, data.length, true)
    fields.setUint32(offset + 4, block.length, true)
    fields.setUint32(offset + 12, data.length + 16, true)
    file.set(data, offset + 16)
    offset += 16 + data.length
  }
  fields.setUint32(lengthField, offset - start, true)
  return file
}

describe('Bruker BCF', () => {
  it.each([false, true])(
    'uses flagged previews only as a fallback (valid plane present: %s)',
    async (valid) => {
      const file = bytes()
      const fields = new DataView(file.buffer)
      const start = chunk(6)
      const xml = new TextDecoder().decode(
        file.subarray(start, start + fields.getUint32(lengthField, true)),
      )
      const flagged = '<Valid>0</Valid><LineCounter>1,1</LineCounter>'
      const modified = xml
        .replace('<Plane0>', `<Plane0>${flagged}`)
        .replace(
          '<Plane1><Valid>0</Valid></Plane1>',
          valid
            ? '<Plane1><Data>AQACAAMABAAFAAYA</Data><Size>12</Size></Plane1>'
            : '<Plane1><Valid>0</Valid></Plane1>',
        )
      const encoded = new TextEncoder().encode(modified)
      file.set(encoded, start)
      fields.setUint32(lengthField, encoded.length, true)
      const doc = await bcfReader.open(context(file))
      expect(doc.datasets.map((d) => d.id)).toEqual([
        valid ? 'image/1' : 'image/0',
        'SpectrumData0',
      ])
      if (!valid) expect(doc.datasets[0]?.name).toContain('vendor flagged invalid')
    },
  )

  it.each([
    ['plain', bytes],
    ['AACS', compressed],
  ] as const)('reads %s microscope regions and calibrated summed spectra', async (_, fixture) => {
    const doc = await new ScientificReaderRegistry([bcfReader]).open(context(fixture()))
    expect(doc.datasets.map((d) => d.id)).toEqual(['image/0', 'SpectrumData0'])
    expect(doc.datasets[0]?.name).toBe('BSE')
    const image = await doc.openDataset('image/0')
    expect(image.descriptor.sampleType).toBe('uint16')
    const pixels: number[] = []
    for await (const block of image.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x: 1,
      width: 2,
    })) {
      pixels.push(...block.data)
      block.release?.()
    }
    expect(pixels).toEqual([0, 2, 0, 3, 0, 5, 0, 6])
    const spectrum = await doc.openDataset('SpectrumData0')
    expect(spectrum.descriptor.axes[0]).toMatchObject({
      id: 'energy',
      length: 4,
      unit: 'keV',
      coordinates: { type: 'linear', origin: -0.5, step: 0.01 },
      calibration: { kind: 'embedded', resourceId: 'image' },
    })
    const counts: number[] = []
    if (!spectrum.readSeries) throw new Error('Missing BCF series')
    for await (const block of spectrum.readSeries({
      axisId: 'energy',
      fixedIndices: [],
      start: 1,
      length: 2,
    })) {
      expect(block.format.sampleType).toBe('uint32')
      counts.push(...block.data)
    }
    expect(counts).toEqual([0, 0, 0, 20, 0, 0, 0, 30])
    await doc.close?.()
  })
  it('follows an SFS directory link without treating chunk slack as an entry', async () => {
    const file = bytes()
    const fields = new DataView(file.buffer)
    fields.setUint32(316, 2, true)
    fields.setUint32(324, 8, true)
    fields.setUint32(chunk(4) - 32, 3, true)
    file.copyWithin(chunk(3), chunk(4) + 512, chunk(4) + 1024)
    file.fill(0, chunk(4) + 512, chunk(4) + 7 * 512)
    expect((await bcfReader.open(context(file))).datasets.length).toBeGreaterThan(0)
    fields.setUint32(chunk(4) - 32, 4, true)
    await expect(bcfReader.open(context(file))).rejects.toThrow('repeated BCF chunk')
  })
  it('rejects inconsistent directory counts and cyclic file pointers', async () => {
    const file = bytes()
    const view = new DataView(file.buffer)
    view.setUint32(316, 2, true)
    await expect(bcfReader.open(context(file))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    view.setUint32(316, 1, true)
    view.setUint32(chunk(5), 5, true)
    await expect(bcfReader.open(context(file))).rejects.toThrow('repeated BCF chunk')
  })
  it('checks both encoded and expanded header budgets before allocation', async () => {
    const file = bytes()
    new DataView(file.buffer).setUint32(lengthField, 16_777_217, true)
    await expect(bcfReader.open(context(file))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const aacs = compressed()
    const fields = new DataView(aacs.buffer)
    fields.setUint32(chunk(6) + 4, 16_777_217, true)
    fields.setUint32(chunk(6) + 132, 16_777_217, true)
    await expect(bcfReader.open(context(aacs))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
  it.each([
    ['<Width>3', '<Width>4'],
    ['<ChannelCount>4', '<ChannelCount>5'],
    ['<CalibLin>0.01', '<CalibLin>0.00'],
  ])('rejects inconsistent %s', async (from, to) => {
    const file = bytes()
    const offset = new TextDecoder().decode(file).indexOf(from)
    expect(offset).toBeGreaterThan(0)
    file.set(new TextEncoder().encode(to), offset)
    await expect(bcfReader.open(context(file))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
})
