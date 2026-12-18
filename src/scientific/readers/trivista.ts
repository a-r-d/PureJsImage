import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { parseXmlDocument, xmlChild } from '../../xml.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { elements, hasRoot, instrumentXml, numbers, numeric } from './instrument-xml.ts'
import { indexAxis } from './microscopy-shared.ts'

export const trivistaReaderDescriptor = instrument('trivista', 'TriVista spectra', ['tvf'])
function scanAxes(info: string) {
  const axes: ScientificAxisDescriptor[] = []
  if (!info) return axes
  for (const group of elements(parseXmlDocument(info), 'Group')) {
    const label = xmlChild(group, 'Name')?.text.trim()
    if (label !== 'X-Axis' && label !== 'Y-Axis') continue
    const fields = new Map(
      group.children
        .flatMap((child) => child.children)
        .map((item) => [xmlChild(item, 'Name')?.text.trim(), xmlChild(item, 'Value')?.text]),
    )
    const length = sampleCount(numeric(fields.get('Points')))
    const origin = numeric(fields.get('From'))
    const step = numeric(fields.get('Step'))
    if (length > 1)
      axes.push({
        ...indexAxis(label === 'X-Axis' ? 'x' : 'y', length, 'space'),
        coordinates: { type: 'linear', origin, step },
      })
  }
  return axes
}

export const trivistaReader = arrayReader(trivistaReaderDescriptor, hasRoot('XmlMain'), (bytes) => {
  const root = instrumentXml(bytes, 'XmlMain')
  const docs = xmlChild(root, 'Documents')?.children
  const doc = docs?.[0]
  if (!doc || docs?.length !== 1 || doc.name !== 'Document' || doc.attributes.DocType !== 'Spectra')
    throw unsupportedOperation('Expected one TriVista spectral document')
  const x = xmlChild(doc, 'xDim')
  const width = sampleCount(numeric(x?.attributes.Length))
  const depth = sampleCount(numeric(xmlChild(doc, 'zDim')?.attributes.Length))
  const size = sampleCount(width, depth)
  const cal = x && xmlChild(x, 'Calibration')
  const frames = xmlChild(doc, 'Data')?.children
  if (
    cal?.attributes.Unit !== 'Nanometer' ||
    !frames ||
    frames.length !== depth ||
    xmlChild(doc, 'yDim')?.attributes.Length !== '1'
  )
    throw unsupportedOperation('Expected calibrated one-row TriVista frames')
  const [count, ...values] = numbers(cal.attributes.ValueArray ?? '', '|', width + 1)
  if (count !== width) throw invalidInput('Inconsistent TriVista wavelength count')
  const axes: ScientificAxisDescriptor[] = [
    {
      ...indexAxis('wavelength', width, 'spectral'),
      unit: 'nm',
      coordinates: { type: 'lookup', values },
    },
  ]
  const spatial = scanAxes(doc.attributes.InfoSerialized ?? '')
  if (spatial.length) {
    spatial.sort((a, b) => a.id.localeCompare(b.id))
    if (spatial.length > 2 || sampleCount(...spatial.map((axis) => axis.length)) !== depth)
      throw unsupportedOperation('Incomplete TriVista grid')
    axes.push(...spatial)
  } else if (depth > 1) {
    const times = frames.map((frame) => frame.attributes.TimeStamp)
    if (
      times.every((t) => t !== undefined && /^\d{1,19}$/u.test(t)) &&
      new Set(times).size === depth
    ) {
      const start = BigInt(times[0] ?? '0')
      axes.push({
        ...indexAxis('time', depth, 'time'),
        unit: 's',
        coordinates: {
          type: 'lookup',
          values: times.map((t) => Number(BigInt(t ?? '0') - start) / 1e7),
        },
      })
    } else axes.push(indexAxis('time', depth, 'time'))
  }
  const data = new Float64Array(size)
  for (const [i, frame] of frames.entries()) {
    if (
      frame.name !== 'Frame' ||
      numeric(frame.attributes.xDim) !== width ||
      frame.attributes.yDim !== '1'
    )
      throw invalidInput('Invalid TriVista frame geometry')
    if (frame.attributes.Type === 'Position') {
      const position = numbers(frame.attributes.ValuePosition ?? '', ';', 3)
      for (const axis of spatial) {
        const idx =
          axis.id === 'x'
            ? i % axis.length
            : Math.floor(i / (spatial[0]?.id === 'x' ? spatial[0].length : 1))
        const coords = axis.coordinates
        if (
          coords.type === 'linear' &&
          Math.abs(
            (position[axis.id === 'x' ? 0 : 1] ?? 0) / 1000 - (coords.origin + coords.step * idx),
          ) > 1e-6
        )
          throw unsupportedOperation('Irregular TriVista scan order')
      }
    }
    data.set(numbers(frame.text, ';', width), i * width)
  }
  return { axes, type: 'float64', data }
})
