import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { normalizeScientificMetadataObject } from '../../scientific/dataset.ts'
import { readExactly } from '../../source.ts'
import { type ChartPoint, chartRegistration } from './bsb-georeference.ts'
import { chartRows } from './bsb-rows.ts'
import type { GeoRasterDocument, GeoRasterReader } from './index.ts'
import { ascii } from './terrain-grid.ts'
import { tiledRasterDocument } from './tiled-raster.ts'

const descriptor = Object.freeze({
  id: 'purejsimage/geo/bsb',
  version: '1.0.0',
  format: 'BSB',
  extensions: Object.freeze(['kap']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ regionReads: true }),
})

function decimal(field: string | undefined) {
  if (!field || !/^[-+]?\d+(?:\.\d+)?$/u.test(field) || !Number.isFinite(Number(field)))
    throw invalidInput('Invalid BSB numeric field')
  return Number(field)
}

function integer(field: string | undefined) {
  const v = decimal(field)
  if (!Number.isSafeInteger(v) || v < 0) throw invalidInput('Expected nonnegative BSB integer')
  return v
}

function parameters(record: string) {
  const params = new Map<string, string>()
  for (const field of record.split(',')) {
    const equals = field.indexOf('=')
    if (equals < 1) continue
    const key = field.slice(0, equals).trim()
    if (params.has(key)) throw invalidInput('Ambiguous BSB parameter')
    params.set(key, field.slice(equals + 1).trim())
  }
  return params
}

function header(text: string, bits: number) {
  const records = new Map<string, string[]>()
  for (const line of text.replace(/\r?\n[ \t]+/gu, ',').split(/\r?\n/u)) {
    if (line[3] !== '/') continue
    const key = line.slice(0, 3)
    const entries = records.get(key) ?? []
    entries.push(line.slice(4).trim())
    records.set(key, entries)
  }
  const one = (key: string) => {
    const entries = records.get(key)
    if (entries && entries.length !== 1) throw invalidInput('Duplicate BSB header record')
    return entries?.[0] ?? ''
  }
  const version = one('VER')
  if ((version !== '2.0' && version !== '3.0') || (bits !== 3 && bits !== 7))
    throw unsupportedOperation('Expected BSB 2.0 or 3.0 with 3-bit or 7-bit indices')
  if (one('IFM') && integer(one('IFM')) !== bits) throw invalidInput('Inconsistent BSB index depth')
  const chart = one('BSB')
  if (chart.indexOf('RA=') !== chart.lastIndexOf('RA='))
    throw invalidInput('Ambiguous BSB dimensions')
  const size = /(?:^|,)RA=(\d+),(\d+)(?:,|$)/u.exec(chart)
  const width = integer(size?.[1]),
    height = integer(size?.[2])
  if (!width || !height) throw invalidInput('Empty BSB chart')
  if (width > 262144 || height > 262144)
    throw limitExceeded('BSB dimensions exceed the supported limit')
  const paletteRgba: number[] = []
  for (const entry of records.get('RGB') ?? []) {
    const fields = entry.split(',')
    const index = integer(fields[0])
    if (fields.length !== 4 || index !== 1 + paletteRgba.length / 4 || index >= 1 << bits)
      throw invalidInput('Expected consecutive BSB RGB entries')
    for (let i = 1; i <= 3; i++) {
      const component = integer(fields[i])
      if (component > 255) throw invalidInput('Invalid BSB RGB component')
      paletteRgba.push(component)
    }
    paletteRgba.push(255)
  }
  if (!paletteRgba.length) throw unsupportedOperation('Missing BSB RGB palette')
  const knp = parameters(one('KNP')),
    knq = parameters(one('KNQ'))
  const projection = knp.get('PR') ?? ''
  const datum = knp.get('GD') ?? ''
  const metadata = { version, bits, paletteRgba, projection, datum }
  if (['WPX', 'WPY', 'PWX', 'PWY', 'CPH'].some((k) => records.has(k)))
    throw unsupportedOperation('Unsupported BSB polynomial or longitude phase')
  const points: ChartPoint[] = []
  for (const entry of records.get('REF') ?? []) {
    const fields = entry.split(',')
    const id = integer(fields[0]),
      column = integer(fields[1]),
      row = integer(fields[2])
    if (
      fields.length !== 5 ||
      !id ||
      points.some((p) => p.id === id || (p.column === column && p.row === row))
    )
      throw invalidInput('Invalid BSB reference point')
    if (points.length === 4) throw unsupportedOperation('More than four BSB reference points')
    points.push({ id, column, row, latitude: decimal(fields[3]), longitude: decimal(fields[4]) })
  }
  if (!points.length) return { width, height, metadata, registration: undefined }
  const shift = records.has('DTM') ? one('DTM').split(',') : []
  const lambert = projection === 'LAMBERT CONFORMAL CONIC'
  if (
    (datum && datum !== 'WGS84') ||
    (shift.length !== 0 && (shift.length !== 2 || shift.some((v) => decimal(v) !== 0))) ||
    (lambert
      ? knq.get('PC') !== 'LE'
      : projection !== 'TRANSVERSE MERCATOR' ||
        datum !== 'WGS84' ||
        knp.get('UN') !== 'METERS' ||
        knq.get('PC') !== 'TC' ||
        decimal(knq.get('P2')) !== 1 ||
        decimal(knq.get('P3')) !== 0)
  )
    throw unsupportedOperation('Unsupported BSB projection, datum or grid parameters')
  const centralMeridian = decimal(knp.get('PP'))
  const parallels = lambert
    ? ([decimal(knq.get('P2')), decimal(knq.get('P3'))] as const)
    : undefined
  const registration = chartRegistration(points, centralMeridian, parallels)
  return {
    width,
    height,
    metadata: {
      ...metadata,
      centralMeridian,
      ...(parallels ? { standardParallels: parallels } : {}),
    },
    registration,
  }
}

const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    const { source } = context.primary
    const prefix = ascii(await readExactly(source, 0, Math.min(source.size, 1024), context))
    return { confidence: /(?:^|\n)BSB\//u.test(prefix) && /(?:^|\n)VER\//u.test(prefix) ? 0.98 : 0 }
  },
  async open(context) {
    const { source } = context.primary
    if (source.size > 0xffffffff) throw limitExceeded('BSB offsets are limited to 32 bits')
    let prefix = await readExactly(source, 0, Math.min(source.size, 4096), context)
    let end = prefix.indexOf(26)
    if ((end < 0 || end + 3 > prefix.length) && source.size > prefix.length) {
      prefix = await readExactly(source, 0, Math.min(source.size, 65536), context)
      end = prefix.indexOf(26)
    }
    if (end < 0 && source.size > 65536) throw limitExceeded('BSB header exceeds 64 KiB')
    const bits = prefix[end + 2]
    if (end < 0 || prefix[end + 1] !== 0 || bits === undefined)
      throw invalidInput('Invalid BSB header terminator')
    const { width, height, metadata, registration } = header(ascii(prefix.subarray(0, end)), bits)
    const rows = await chartRows(
      source,
      end + 3,
      width,
      height,
      bits,
      metadata.paletteRgba.length / 4,
      context,
    )
    const { transform, controlPoints, maxResidualMetres } = registration ?? {}
    return tiledRasterDocument(context, descriptor, 'bsb', {
      width,
      height,
      type: 'uint8',
      bands: ['palette'],
      tileWidth: width,
      tileHeight: 1,
      organization: 'stripped',
      noData: undefined,
      compression: 'RLE',
      transform,
      metadata: normalizeScientificMetadataObject({
        ...metadata,
        indexedRows: rows.indexed,
        ...(registration ? { controlPoints, maxResidualMetres, ellipsoid: 'WGS84' } : {}),
      }),
      diagnostics: registration
        ? [
            {
              severity: 'warning',
              code: 'bsb-affine-fit',
              message:
                'Approximate affine fitted to chart control points. Check the residual before use. Unsuitable for navigation.',
              metadata: { maxResidualMetres: registration.maxResidualMetres },
            },
          ]
        : [],
      readTile: rows.readTile,
    })
  },
}
export const bsbReader = Object.freeze(reader)

/** Expand a packed window of zero-based byte indices with the chart's default RGB table. */
export function renderBsbRgba(
  chart: GeoRasterDocument,
  indices: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const palette = chart.metadata.paletteRgba
  if (
    chart.reader.id !== descriptor.id ||
    !Array.isArray(palette) ||
    !palette.length ||
    palette.length > 508 ||
    palette.length % 4
  )
    throw invalidInput('Invalid BSB palette')
  if (indices.length > 16777216) throw limitExceeded('BSB render exceeds 16,777,216 pixels')
  const colors = new Uint8Array(palette.length)
  for (let i = 0; i < palette.length; i++) {
    const v: unknown = palette[i]
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 255)
      throw invalidInput('Invalid BSB palette component')
    colors[i] = v
  }
  const out = new Uint8Array(indices.length * 4)
  for (let i = 0, p = 0; i < indices.length; i++, p += 4) {
    const base = (indices[i] ?? 255) * 4
    if (base >= colors.length) throw invalidInput('Missing BSB color')
    out[p] = colors[base] ?? 0
    out[p + 1] = colors[base + 1] ?? 0
    out[p + 2] = colors[base + 2] ?? 0
    out[p + 3] = colors[base + 3] ?? 255
  }
  return out
}
