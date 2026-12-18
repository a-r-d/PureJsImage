import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { parseXmlDocument, type XmlElement, xmlChildren, xmlLocalName } from '../../xml.ts'
import { normalizeScientificRelativeName, type ScientificResource } from '../reader.ts'

const productSchema = 's1Level1ProductSchema'
const calibrationSchema = 's1Level1CalibrationSchema'
const measurementSchema = 's1Level1MeasurementSchema'

const readXml = async (resource: ScientificResource, limit: number, options: AbortOptions) => {
  throwIfAborted(options.signal)
  const { source } = resource
  if (source.size > limit) throw limitExceeded('Sentinel-1 XML exceeds its metadata budget')
  const bytes = await readExactly(source, 0, source.size, options)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw invalidInput('Invalid UTF-8 in Sentinel-1 XML')
  }
  return parseXmlDocument(text, { maxCharacters: limit, maxElements: 100000 })
}

const child = (parent: XmlElement, key: string) => {
  const entries = xmlChildren(parent, key)
  const first = entries[0]
  if (!first || entries.length !== 1) throw invalidInput(`Expected one Sentinel-1 ${key} element`)
  return first
}

const field = (parent: XmlElement, key: string) => {
  const node = child(parent, key)
  const value = node.text.trim()
  if (node.children.length || !value || value.length > 128)
    throw invalidInput(`Invalid Sentinel-1 ${key}`)
  return value
}

const positive = (parent: XmlElement, key: string, integer = false) => {
  const raw = field(parent, key)
  const numeric = integer ? /^\d+$/u : /^\+?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/u
  if (!numeric.test(raw)) throw invalidInput(`Invalid Sentinel-1 ${key}`)
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0 || (integer && !Number.isSafeInteger(n)))
    throw invalidInput(`Invalid Sentinel-1 ${key}`)
  return n
}

const records = (parent: XmlElement, kind: string) => {
  const byId = new Map<string, XmlElement>()
  for (const item of xmlChildren(parent, kind)) {
    const id = item.attributes.ID
    if (!id || byId.has(id)) throw invalidInput(`Missing or duplicate Sentinel-1 ${kind} ID`)
    byId.set(id, item)
  }
  return byId
}

const contents = (record: XmlElement) => child(child(record, 'metadataWrap'), 'xmlData')

const location = (object: XmlElement) => {
  const href = child(child(object, 'byteStream'), 'fileLocation').attributes.href
  const name = normalizeScientificRelativeName(href?.replace(/^\.\//u, ''))
  const allowed =
    object.attributes.repID === productSchema
      ? /^annotation\/[a-z0-9_.-]+\.xml$/iu
      : /^measurement\/[a-z0-9_.-]+\.tiff?$/iu
  if (!allowed.test(name)) throw invalidInput('Invalid Sentinel-1 object location')
  return name
}

const referencedObject = (record: XmlElement, objects: ReadonlyMap<string, XmlElement>) => {
  const id = child(record, 'dataObjectPointer').attributes.dataObjectID
  const object = id && objects.get(id)
  if (!object) throw invalidInput('Unknown Sentinel-1 data object')
  return object
}

export const readSafeManifest = async (primary: ScientificResource, options: AbortOptions) => {
  const root = await readXml(primary, 1048576, options)
  if (
    xmlLocalName(root.name) !== 'XFDU' ||
    !/\/sentinel-1\/sar\/level-1\/(?:grd|slc)\//u.test(root.attributes.version ?? '')
  )
    throw unsupportedOperation('Expected a Sentinel-1 Level-1 GRD or SLC SAFE manifest')
  const metadata = records(child(root, 'metadataSection'), 'metadataObject')
  const objects = records(child(root, 'dataObjectSection'), 'dataObject')
  const general = metadata.get('generalProductInformation')
  const source = metadata.get('platform')
  const period = metadata.get('acquisitionPeriod')
  if (!general || !source || !period) throw invalidInput('Missing Sentinel-1 product metadata')
  const platform = child(contents(source), 'platform')
  if (field(platform, 'familyName') !== 'SENTINEL-1')
    throw unsupportedOperation('Expected a Sentinel-1 platform')
  const acquisition = child(contents(period), 'acquisitionPeriod')
  const missionId = `S1${field(platform, 'number')}`
  const startTime = field(acquisition, 'startTime')
  const stopTime = field(acquisition, 'stopTime')
  const info = child(contents(general), 'standAloneProductInformation')
  const productType = field(info, 'productType')
  if (
    (productType !== 'GRD' && productType !== 'SLC') ||
    !root.attributes.version?.includes(`/sentinel-1/sar/level-1/${productType.toLowerCase()}/`)
  )
    throw unsupportedOperation('Inconsistent Sentinel-1 product type')
  const take = positive(info, 'missionDataTakeID', true)
  const polarizations = xmlChildren(info, 'transmitterReceiverPolarisation').map((p) =>
    p.text.trim(),
  )
  if (
    polarizations.length < 1 ||
    polarizations.length > 2 ||
    polarizations.some((p) => !/^[HV]{2}$/u.test(p) || p[0] !== polarizations[0]?.[0]) ||
    new Set(polarizations).size !== polarizations.length
  )
    throw invalidInput('Invalid Sentinel-1 polarization list')
  const container = child(child(root, 'informationPackageMap'), 'contentUnit')
  const iw = productType === 'SLC' && /\/slc\/standard\/iw[ds]p$/u.test(root.attributes.version)
  const expected = polarizations.length * (iw ? 3 : 1)
  const pairs = []
  const seen = new Set<string>()
  // The content unit points to a measurement and references several metadata
  // records by ID. Follow product and IW calibration references by ID. File order is unrelated to polarization.
  for (const unit of xmlChildren(container, 'contentUnit')) {
    if (unit.attributes.repID !== measurementSchema) continue
    if (pairs.length >= expected)
      throw unsupportedOperation('Multiple Sentinel-1 measurements per polarization')
    const image = referencedObject(unit, objects)
    if (image.attributes.repID !== measurementSchema)
      throw invalidInput('Invalid Sentinel-1 measurement link')
    let product: XmlElement | undefined, calibration: XmlElement | undefined
    for (const id of unit.attributes.dmdID?.trim().split(/\s+/u) ?? []) {
      const record = metadata.get(id)
      if (!record) throw invalidInput('Unknown Sentinel-1 annotation record')
      const ref = referencedObject(record, objects)
      if (iw && ref.attributes.repID === calibrationSchema) {
        if (calibration) throw invalidInput('Ambiguous IW calibration')
        calibration = ref
      }
      if (ref.attributes.repID !== productSchema) continue
      if (product) throw invalidInput('Ambiguous Sentinel-1 product annotation')
      product = ref
    }
    if (!product) throw invalidInput('Missing Sentinel-1 product annotation')
    const measurement = location(image)
    const annotation = location(product)
    const stem = annotation.slice('annotation/'.length, -4)
    if (measurement.slice('measurement/'.length, measurement.lastIndexOf('.')) !== stem)
      throw invalidInput('Sentinel-1 annotation and measurement stems differ')
    if (seen.has(measurement) || seen.has(annotation))
      throw invalidInput('Repeated Sentinel-1 measurement or annotation')
    seen.add(measurement)
    seen.add(annotation)
    let lut: string | undefined
    if (iw) {
      if (!calibration) throw invalidInput('Missing IW calibration')
      const path = child(child(calibration, 'byteStream'), 'fileLocation').attributes.href
      lut = normalizeScientificRelativeName(path?.replace(/^\.\//u, ''))
      if (lut !== `annotation/calibration/calibration-${stem}.xml`)
        throw invalidInput('IW calibration and measurement stems differ')
    }
    pairs.push({ measurement, annotation, ...(lut ? { lut } : {}) })
  }
  const count = Array.from(objects.values()).filter(
    (item) => item.attributes.repID === measurementSchema,
  ).length
  if (pairs.length !== expected || count !== pairs.length)
    throw unsupportedOperation(
      iw
        ? 'Expected three IW swaths per polarization'
        : 'Sentinel-1 requires one measurement per polarization',
    )
  return { iw, productType, take, polarizations, pairs, missionId, startTime, stopTime } as const
}

function readBursts(root: XmlElement, width: number, height: number) {
  const timing = child(root, 'swathTiming')
  const lines = positive(timing, 'linesPerBurst', true)
  const list = child(timing, 'burstList')
  const entries = xmlChildren(list, 'burst')
  if (
    !entries.length ||
    entries.length > 128 ||
    height > 200000 ||
    lines * entries.length !== height ||
    String(entries.length) !== list.attributes.count ||
    positive(timing, 'samplesPerBurst', true) !== width
  )
    throw invalidInput('Invalid Sentinel-1 burst dimensions')
  let previous = ''
  return {
    linesPerBurst: lines,
    bursts: entries.map((entry, index) => {
      const azimuthTime = field(entry, 'azimuthTime')
      if (
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}$/u.test(azimuthTime) ||
        !Number.isFinite(Date.parse(`${azimuthTime}Z`)) ||
        azimuthTime <= previous
      )
        throw invalidInput('Invalid Sentinel-1 burst time')
      previous = azimuthTime
      function bounds(key: string) {
        const element = child(entry, key)
        const text = element.text.trim()
        if (
          element.children.length ||
          element.attributes.count !== String(lines) ||
          text.length > lines * 16
        )
          throw invalidInput('Invalid Sentinel-1 burst sample list')
        const values = text.split(/\s+/u)
        if (values.length !== lines) throw invalidInput('Wrong Sentinel-1 burst sample count')
        return values.map((v) => {
          if (!/^(?:-1|\d+)$/u.test(v) || Number(v) >= width)
            throw invalidInput('Invalid Sentinel-1 burst sample')
          return Number(v)
        })
      }
      const firstValidSample = bounds('firstValidSample'),
        lastValidSample = bounds('lastValidSample')
      for (let i = 0; i < lines; i++) {
        const a = firstValidSample[i],
          b = lastValidSample[i]
        if (a === undefined || b === undefined || (a === -1) !== (b === -1) || a > b)
          throw invalidInput('Inconsistent Sentinel-1 burst sample bounds')
      }
      return { azimuthTime, startLine: index * lines, firstValidSample, lastValidSample }
    }),
  }
}

export const readMeasurementAnnotation = async (
  resource: ScientificResource,
  productType: 'GRD' | 'SLC',
  options: AbortOptions,
  iwPair = false,
) => {
  const root = await readXml(resource, 8 * 1024 * 1024, options)
  if (xmlLocalName(root.name) !== 'product')
    throw invalidInput('Expected a Sentinel-1 annotation product')
  const ads = child(root, 'adsHeader')
  const info = child(child(root, 'generalAnnotation'), 'productInformation')
  const pixels = child(child(root, 'imageAnnotation'), 'imageInformation')
  const missionId = field(ads, 'missionId')
  const mode = field(ads, 'mode'),
    swath = field(ads, 'swath')
  const complex = productType === 'SLC'
  if (iwPair && (!complex || mode !== 'IW' || !/^IW[1-3]$/u.test(swath)))
    throw unsupportedOperation('Expected Sentinel-1 IW SLC annotation')
  if (!iwPair && complex && (mode !== 'SM' || !/^S[1-6]$/u.test(swath)))
    throw unsupportedOperation('Sentinel-1 SLC requires one stripmap swath')
  if (
    !/^S1[A-Z]$/u.test(missionId) ||
    field(ads, 'productType') !== productType ||
    field(info, 'projection') !== (complex ? 'Slant Range' : 'Ground Range') ||
    field(pixels, 'pixelValue') !== (complex ? 'Complex' : 'Detected') ||
    field(pixels, 'outputPixels') !==
      (complex ? '16 bit Signed Integer' : '16 bit Unsigned Integer')
  )
    throw unsupportedOperation(`Invalid Sentinel-1 ${productType} measurement description`)
  const incidenceAngle = positive(pixels, 'incidenceAngleMidSwath')
  if (incidenceAngle > 90) throw invalidInput('Invalid Sentinel-1 incidence angle')
  const width = positive(pixels, 'numberOfSamples', true),
    height = positive(pixels, 'numberOfLines', true)
  return {
    ...(iwPair
      ? {
          burstLayout: readBursts(root, width, height),
          azimuthTimeInterval: positive(pixels, 'azimuthTimeInterval'),
          imageNumber: positive(ads, 'imageNumber', true),
        }
      : {}),
    missionId,
    productType,
    mode,
    swath,
    polarization: field(ads, 'polarisation'),
    startTime: field(ads, 'startTime'),
    stopTime: field(ads, 'stopTime'),
    absoluteOrbitNumber: positive(ads, 'absoluteOrbitNumber', true),
    missionDataTakeId: positive(ads, 'missionDataTakeId', true),
    pass: field(info, 'pass'),
    width,
    height,
    rangePixelSpacing: positive(pixels, 'rangePixelSpacing'),
    azimuthPixelSpacing: positive(pixels, 'azimuthPixelSpacing'),
    incidenceAngleMidSwath: incidenceAngle,
  }
}

export function utcMicros(value: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}$/u.test(value))
    throw invalidInput('Expected a Sentinel-1 UTC time')
  const ms = Date.parse(`${value}Z`)
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 23) !== value.slice(0, 23))
    throw invalidInput('Invalid Sentinel-1 UTC time')
  return ms * 1000 + Number(value.slice(-3))
}

function vector(entry: XmlElement, key: string, length?: number) {
  const node = child(entry, key)
  const raw = node.text.trim().split(/\s+/u)
  if (
    node.children.length ||
    raw.length < 2 ||
    raw.length > 16384 ||
    node.attributes.count !== String(raw.length) ||
    (length !== undefined && length !== raw.length)
  )
    throw invalidInput('Invalid Sentinel-1 calibration vector length')
  const values = new Float64Array(raw.length)
  for (let i = 0; i < raw.length; i++) {
    const token = raw[i] ?? ''
    const v = Number(token)
    if (
      !/^\+?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?$/u.test(token) ||
      !Number.isFinite(v) ||
      (length === undefined
        ? !Number.isSafeInteger(v) || v <= (values[i - 1] ?? -1)
        : !(v >= 1e-12 && v <= 1e12))
    )
      throw invalidInput('Invalid Sentinel-1 calibration value')
    values[i] = v
  }
  return values
}

export async function readIwCalibration(
  resource: ScientificResource,
  header: Awaited<ReturnType<typeof readMeasurementAnnotation>>,
  options: AbortOptions,
) {
  const root = await readXml(resource, 8 * 1024 * 1024, options)
  if (xmlLocalName(root.name) !== 'calibration')
    throw invalidInput('Expected Sentinel-1 calibration XML')
  const ads = child(root, 'adsHeader')
  if (
    field(ads, 'missionId') !== header.missionId ||
    field(ads, 'productType') !== 'SLC' ||
    field(ads, 'mode') !== 'IW' ||
    field(ads, 'swath') !== header.swath ||
    field(ads, 'polarisation') !== header.polarization ||
    field(ads, 'startTime') !== header.startTime ||
    field(ads, 'stopTime') !== header.stopTime ||
    positive(ads, 'absoluteOrbitNumber', true) !== header.absoluteOrbitNumber ||
    positive(ads, 'missionDataTakeId', true) !== header.missionDataTakeId ||
    positive(ads, 'imageNumber', true) !== header.imageNumber
  )
    throw invalidInput('Calibration header disagrees with IW annotation')
  const list = child(root, 'calibrationVectorList')
  const rows = xmlChildren(list, 'calibrationVector')
  if (rows.length < 2 || rows.length > 512 || list.attributes.count !== String(rows.length))
    throw invalidInput('Invalid calibration vector count')
  let prev = -Infinity,
    lastLine = -Infinity
  return rows.map((row) => {
    const time = utcMicros(field(row, 'azimuthTime'))
    const raw = field(row, 'line')
    const line = Number(raw)
    if (!/^-?\d+$/u.test(raw) || !Number.isSafeInteger(line) || line <= lastLine || time <= prev)
      throw invalidInput('Unordered calibration vectors')
    prev = time
    lastLine = line
    const x = vector(row, 'pixel')
    if (x[0] !== 0 || x[x.length - 1] !== header.width - 1)
      throw invalidInput('Calibration must span the IW range')
    return {
      time,
      x,
      sigma0: vector(row, 'sigmaNought', x.length),
      beta0: vector(row, 'betaNought', x.length),
      gamma0: vector(row, 'gamma', x.length),
    }
  })
}
