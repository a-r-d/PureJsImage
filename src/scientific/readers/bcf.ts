import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { MemorySource } from '../../source.ts'
import { xmlChild, type XmlElement } from '../../xml.ts'
import { isBcfContainer, readBcfDatabase } from '../formats/bcf.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { indexAxis, microscopyLimits } from './microscopy-shared.ts'
import { arrayDocument, resourceHasHint } from './shared.ts'

export const bcfReaderDescriptor = Object.freeze({
  id: 'purejsimage/bcf',
  version: '1.0.0',
  format: 'Bruker BCF',
  extensions: Object.freeze(['bcf']),
  mediaTypes: Object.freeze(['application/x-bruker-bcf']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

const required = (node: XmlElement, key: string) => {
  const value = xmlChild(node, key)?.text.trim()
  if (!value) throw invalidInput(`Missing BCF ${key}`)
  return value
}
const integer = (node: XmlElement, key: string) => {
  const value = Number(required(node, key))
  if (!Number.isSafeInteger(value) || value < 0) throw invalidInput(`Invalid BCF ${key}`)
  return value
}
const planeData = (plane: XmlElement, expected: number) => {
  const encoded = required(plane, 'Data')
  if (integer(plane, 'Size') !== expected || encoded.length !== Math.ceil(expected / 3) * 4)
    throw invalidInput('Inconsistent BCF plane size')
  let binary: string
  try {
    binary = atob(encoded)
  } catch {
    throw invalidInput('Invalid BCF image encoding')
  }
  if (binary.length !== expected) throw invalidInput('Truncated BCF plane')
  const bytes = new Uint8Array(expected)
  for (let i = 0; i < expected; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

const images = (image: XmlElement) => {
  if (integer(image, 'ItemSize') !== 2 || integer(image, 'MultiImage') !== 0)
    throw unsupportedOperation('BCF requires single uint16 microscope images')
  const width = integer(image, 'Width')
  const height = integer(image, 'Height')
  const length = width * height * 2
  if (!Number.isSafeInteger(length) || length === 0) throw invalidInput('Invalid BCF image shape')
  const count = integer(image, 'PlaneCount')
  if (count > 256) throw limitExceeded('BCF exceeds 256 image planes')
  const result = []
  for (let i = 0; i < count; i++) {
    const plane = xmlChild(image, `Plane${i}`)
    if (!plane) throw invalidInput('Missing BCF plane')
    if (xmlChild(plane, 'Valid')?.text.trim() === '0') continue
    const id = `image/${i}`
    const dataset = createContiguousArrayDataset({
      source: new MemorySource(planeData(plane, length)),
      dataOffset: 0,
      sourceSampleType: 'uint16',
      sourceLittleEndian: true,
      axes: [indexAxis('x', width, 'space'), indexAxis('y', height, 'space')],
      components: [{ id: 'value', kind: 'intensity' }],
      limits: microscopyLimits,
    })
    result.push({ id, name: xmlChild(plane, 'Description')?.text.trim() || id, dataset })
  }
  return result
}

const instance = (node: XmlElement, type: string) =>
  node.children.find((c) => c.name === 'ClassInstance' && c.attributes.Type === type)

const summedSpectrum = (node: XmlElement, resourceId: string) => {
  const spectrum = instance(node, 'TRTSpectrum')
  const header = spectrum && instance(spectrum, 'TRTSpectrumHeader')
  if (!spectrum || !header) throw unsupportedOperation('BCF requires an embedded spectrum header')
  const length = integer(header, 'ChannelCount')
  if (length > 65536) throw limitExceeded('BCF spectrum exceeds 65536 channels')
  const origin = Number(required(header, 'CalibAbs').replace(',', '.'))
  const step = Number(required(header, 'CalibLin').replace(',', '.'))
  if (!Number.isFinite(origin) || !Number.isFinite(step) || step <= 0)
    throw invalidInput('Invalid BCF energy calibration')
  const counts = required(spectrum, 'Channels').split(',', length + 1)
  if (counts.length !== length) throw invalidInput('Inconsistent BCF spectrum channel count')
  const bytes = new Uint8Array(length * 4)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < length; i++) {
    const text = counts[i]?.trim()
    const value = Number(text)
    if (!text || !Number.isSafeInteger(value) || value < 0 || value > 0xffffffff)
      throw unsupportedOperation('BCF spectrum requires unsigned 32-bit counts')
    view.setUint32(i * 4, value)
  }
  const dataset = createContiguousArrayDataset({
    source: new MemorySource(bytes),
    dataOffset: 0,
    sourceSampleType: 'uint32',
    sourceLittleEndian: false,
    axes: [
      {
        id: 'energy',
        kind: 'spectral',
        unit: 'keV',
        length,
        coordinates: { type: 'linear', origin, step },
        calibration: {
          kind: 'embedded',
          resourceId,
          locator: `${node.name}/TRTSpectrumHeader/CalibAbs,CalibLin`,
        },
      },
    ],
    components: [{ id: 'counts', kind: 'intensity', unit: 'counts' }],
    limits: microscopyLimits,
  })
  return {
    id: node.name,
    name: `Summed EDS spectrum ${node.name.slice('SpectrumData'.length)}`,
    dataset,
  }
}

export const bcfReader: ScientificReader = Object.freeze({
  descriptor: bcfReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { extensions, mediaTypes } = bcfReaderDescriptor
    if (!resourceHasHint(context.primary, extensions, mediaTypes)) return { confidence: 0 }
    return {
      confidence: isBcfContainer(await context.primary.source.read(0, 288, context)) ? 0.95 : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const db = await readBcfDatabase(context)
    // Named TRTImageData stores auxiliary arrays such as Counter or PixelTimes.
    const arrays = []
    for (const node of db.children) {
      if (
        node.name === 'ClassInstance' &&
        node.attributes.Type === 'TRTImageData' &&
        !node.attributes.Name
      )
        arrays.push(...images(node))
      if (/^SpectrumData\d+$/.test(node.name)) arrays.push(summedSpectrum(node, context.primary.id))
    }
    if (!arrays.length) throw unsupportedOperation('No BCF microscope images or summed spectra')
    return arrayDocument(context, bcfReaderDescriptor, arrays)
  },
})
