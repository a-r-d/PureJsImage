import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { parseXmlDocument, type XmlElement, xmlChildren } from '../../xml.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReader,
} from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits } from './microscopy-shared.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export const empadReaderDescriptor = Object.freeze({
  id: 'purejsimage/empad',
  version: '1.0.0',
  format: 'EMPAD XML + RAW',
  extensions: Object.freeze(['xml']),
  mediaTypes: Object.freeze(['application/x-empad+xml']),
  capabilities: Object.freeze({ resources: 'companion-pair', datasets: 'single', axes: '4d-stem' }),
})

const headerLimit = 1_048_576
const detectorSize = 128
// An EMPAD record ends with two rows of metadata. These affect frame
// addresses but are never part of a detector pattern or a reduction.
const storedRows = 130
const frameSamples = detectorSize * storedRows

const field = (node: XmlElement, key: string) => {
  const matches = xmlChildren(node, key)
  if (matches.length > 1) throw invalidInput(`Duplicate EMPAD ${key}`)
  return matches[0]
}

const dimension = (value: string | undefined, label: string) => {
  const n = Number(value)
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 1)
    throw invalidInput(`Invalid EMPAD ${label}`)
  return n
}

const navigation = (root: XmlElement, filename: string) => {
  const type = field(root, 'type')?.text.trim()
  const x = field(root, 'pix_x')
  const y = field(root, 'pix_y')
  const count = field(root, 'count')
  const params = xmlChildren(root, 'scan_parameters')
  const namedScan = /(?:^|\/)scan_x(\d+)_y(\d+)\.raw$/i.exec(filename)
  const namedSeries = /(?:^|\/)series_x(\d+)\.raw$/i.exec(filename)
  if (type === 'series') {
    if (x || y || namedScan) throw invalidInput('Conflicting EMPAD series and scan dimensions')
    const frames = dimension(count?.text.trim(), 'series count')
    if (namedSeries && Number(namedSeries[1]) !== frames)
      throw invalidInput('EMPAD series filename disagrees with count')
    for (const p of params) {
      const series = field(p, 'series_count')
      if (series && dimension(series.text.trim(), 'series_count') !== frames)
        throw invalidInput('Inconsistent EMPAD series count')
    }
    return { kind: 'series' as const, frames }
  }
  if ((type !== undefined && type !== 'scan') || count)
    throw unsupportedOperation('EMPAD requires a scan or series')
  // Older software records the actual scan separately from the search
  // and acquire presets. Newer files can omit the type and pix_x/pix_y.
  if (namedSeries) throw invalidInput('Conflicting EMPAD series and scan dimensions')
  let width: number
  let height: number
  if (x || y) {
    width = dimension(x?.text.trim(), 'pix_x')
    height = dimension(y?.text.trim(), 'pix_y')
  } else {
    const acquire = params.filter((p) => p.attributes.mode === 'acquire')
    const settings = acquire[0]
    if (!settings || acquire.length !== 1 || !namedScan)
      throw unsupportedOperation('EMPAD scan dimensions are unavailable or ambiguous')
    width = dimension(field(settings, 'scan_resolution_x')?.text.trim(), 'scan_resolution_x')
    height = dimension(field(settings, 'scan_resolution_y')?.text.trim(), 'scan_resolution_y')
  }
  if (namedScan && (Number(namedScan[1]) !== width || Number(namedScan[2]) !== height))
    throw invalidInput('EMPAD scan filename disagrees with XML dimensions')
  return { kind: 'scan' as const, width, height, frames: width * height }
}

export const empadReader: ScientificReader = Object.freeze({
  descriptor: empadReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { primary } = context
    const { extensions, mediaTypes } = empadReaderDescriptor
    if (!resourceHasHint(primary, extensions, mediaTypes)) return { confidence: 0 }
    const prefix = new TextDecoder().decode(
      await primary.source.read(0, Math.min(4096, primary.source.size), context),
    )
    const match =
      /<root[\s>]/.test(prefix) &&
      /<raw_file\s[^>]*filename\s*=\s*["'][^"']+\.raw["']/i.test(prefix) &&
      ((/<pix_x>/.test(prefix) && /<pix_y>/.test(prefix)) ||
        (/<type>\s*series\s*<\/type>/.test(prefix) && /<count>/.test(prefix)) ||
        (/scan_x\d+_y\d+\.raw["']/i.test(prefix) &&
          /<(?:scan_parameters|software_version)[\s>]/.test(prefix)))
    return { confidence: match ? 0.95 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { primary, companions, signal } = context
    throwIfAborted(signal)
    if (primary.source.size > headerLimit) throw limitExceeded('EMPAD XML exceeds 1 MiB')
    const bytes = await readExactly(primary.source, 0, primary.source.size, context)
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw invalidInput('EMPAD header must be UTF-8 XML')
    }
    const root = parseXmlDocument(text, { maxCharacters: headerLimit, maxElements: 16384 })
    if (root.name !== 'root') throw invalidInput('Expected EMPAD acquisition XML')
    const filename = normalizeScientificRelativeName(field(root, 'raw_file')?.attributes.filename)
    if (!filename.toLowerCase().endsWith('.raw'))
      throw unsupportedOperation('EMPAD requires a .raw companion')
    const nav = navigation(root, filename)
    const expected = nav.frames * frameSamples * 4
    if (!Number.isSafeInteger(expected))
      throw limitExceeded('EMPAD acquisition size exceeds safe integers')
    const prefix = primary.name?.slice(0, primary.name.lastIndexOf('/') + 1) ?? ''
    const name = normalizeScientificRelativeName(prefix + filename)
    const raw = await companions?.resolve({ kind: 'relative-name', name }, context)
    throwIfAborted(signal)
    if (!raw || raw.id === primary.id) throw invalidInput(`Missing EMPAD RAW companion ${name}`)
    if (raw.source.size !== expected)
      throw invalidInput(
        'EMPAD RAW size must match 128 by 130 float32 records in the XML acquisition',
      )
    const axes: ScientificAxisDescriptor[] = [
      {
        id: 'kx',
        name: 'Detector X',
        kind: 'reciprocal-space',
        length: detectorSize,
        coordinates: { type: 'index' },
      },
      {
        id: 'ky',
        name: 'Detector Y',
        kind: 'reciprocal-space',
        length: detectorSize,
        coordinates: { type: 'index' },
      },
    ]
    const axisStrides = [1, detectorSize, frameSamples]
    if (nav.kind === 'scan') {
      axes.push(
        {
          id: 'scanX',
          name: 'Scan X',
          kind: 'space',
          length: nav.width,
          coordinates: { type: 'index' },
        },
        {
          id: 'scanY',
          name: 'Scan Y',
          kind: 'space',
          length: nav.height,
          coordinates: { type: 'index' },
        },
      )
      axisStrides.push(frameSamples * nav.width)
    } else {
      axes.push({
        id: 'frame',
        name: 'Frame',
        kind: 'index',
        length: nav.frames,
        coordinates: { type: 'index' },
      })
    }
    const metadata = {
      empad: {
        ...nav,
        filename,
        storedRows,
        softwareVersion: field(root, 'software_version')?.text.trim() ?? null,
      },
    }
    const dataset = createContiguousArrayDataset({
      source: raw.source,
      dataOffset: 0,
      sourceSampleType: 'float32',
      sourceLittleEndian: true,
      axes,
      axisStrides,
      components: [{ id: 'intensity', name: 'Diffraction intensity', kind: 'intensity' }],
      metadata,
      limits: microscopyLimits,
    })
    return singleDatasetDocument({
      context,
      reader: empadReaderDescriptor,
      metadata,
      dataset,
      datasetId: 'diffraction',
      datasetName: root.attributes.name?.trim() || 'Diffraction patterns',
      resources: [primary, raw],
    })
  },
})
