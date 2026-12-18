import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
} from '../dataset.ts'
import { readMeasurementAnnotation, readSafeManifest } from '../formats/sentinel1.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReader,
  type ScientificResource,
} from '../reader.ts'
import { xmlRootPrefix } from '../../xml-prefix.ts'
import { arrayDocument } from './shared.ts'
import { createTiffReader } from './tiff.ts'
import { getTiffScientificDocumentBridge } from './tiff-bridge.ts'

export const sentinel1ReaderDescriptor = Object.freeze({
  id: 'purejsimage/sentinel1',
  version: '1.0.0',
  format: 'Sentinel-1 SAFE',
  extensions: Object.freeze(['safe', 'xml']),
  mediaTypes: Object.freeze(['application/x-sentinel-1-safe']),
  capabilities: Object.freeze({ resources: 'companion-set', datasets: 'multiple', axes: 'xy' }),
})

// Full IW measurements can exceed 400 million pixels. Keep the TIFF decoder
// bounded by the working size of a strip or tile, including compressed COGs.
const measurements = createTiffReader({
  calibrationProfiles: [],
  limits: {
    maxPixels: 1_073_741_824,
    maxInputBytes: 2_147_483_648,
    maxEncodedSegmentBytes: 32 * 1024 * 1024,
    maxDecodedBytes: 64 * 1024 * 1024,
    maxFrames: 16,
  },
})

type Annotation = Awaited<ReturnType<typeof readMeasurementAnnotation>>

const distance = (
  axis: 'x' | 'y',
  length: number,
  step: number,
  resourceId: string,
  slant = false,
): ScientificAxisDescriptor => {
  const field = axis === 'x' ? 'rangePixelSpacing' : 'azimuthPixelSpacing'
  return {
    id: axis,
    name: axis === 'x' ? (slant ? 'Slant range' : 'Ground range') : 'Azimuth',
    length,
    kind: 'space',
    unit: 'm',
    coordinates: { type: 'linear', origin: 0, step },
    calibration: {
      kind: 'derived',
      resourceId,
      locator: `imageAnnotation.imageInformation.${field}`,
      formula: `index * ${field}`,
      note: 'Distance relative to the first image sample.',
    },
  }
}

const openMeasurement = async (
  context: ScientificOpenContext,
  header: Annotation,
  annotation: ScientificResource,
  measurement: ScientificResource,
  names: { measurement: string; annotation: string },
) => {
  const doc = await measurements.open({ ...context, primary: measurement })
  const complex = header.productType === 'SLC'
  const burst = header.burstLayout !== undefined
  const summary = doc.datasets[0]
  const page = getTiffScientificDocumentBridge(doc)?.datasets[0]?.pages[0]?.levels[0]?.directory
  if (
    !summary ||
    !page ||
    doc.datasets.length !== 1 ||
    summary.descriptor.axes.length !== 2 ||
    page.photometric !== 1 ||
    page.samplesPerPixel !== 1 ||
    page.bitsPerSample[0] !== (burst ? 64 : complex ? 32 : 16) ||
    (complex && page.sampleFormats[0] !== (burst ? 6 : 5)) ||
    (burst && page.compression !== 5) ||
    summary.descriptor.components.length !== (complex ? 2 : 1) ||
    summary.descriptor.sampleType !== (burst ? 'float32' : complex ? 'int16' : 'uint16')
  )
    throw unsupportedOperation(
      burst
        ? 'Sentinel-1 IW pair requires one LZW complex float32 TIFF'
        : complex
          ? 'Sentinel-1 SLC requires a single complex int16 TIFF measurement'
          : 'Sentinel-1 GRD requires a single grayscale uint16 TIFF measurement',
    )
  const orientation = await page.getTag(274, {
    maxBytes: 8,
    ...(context.signal ? { signal: context.signal } : {}),
  })
  if (
    orientation &&
    (orientation.kind !== 'numbers' ||
      orientation.values.length !== 1 ||
      orientation.values[0] !== 1)
  )
    throw unsupportedOperation('Sentinel-1 requires a top-left TIFF orientation')
  if (page.width !== header.width || page.height !== header.height)
    throw invalidInput('Sentinel-1 measurement dimensions differ from the annotation')
  const image = await doc.openDataset(summary.id)
  const { spatialReference, noDataValue } = image.descriptor
  // Overviews may be resampled. Expose only the full-resolution detector
  // values and use the original GeoTIFF model separately from sample spacing.
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      distance('x', header.width, header.rangePixelSpacing, annotation.id, complex),
      burst
        ? {
            id: 'y',
            name: 'Stored azimuth line',
            kind: 'space',
            length: header.height,
            coordinates: { type: 'index' },
          }
        : distance('y', header.height, header.azimuthPixelSpacing, annotation.id),
    ],
    sampleType: summary.descriptor.sampleType,
    components: complex
      ? image.descriptor.components
      : [{ id: 'dn', kind: 'intensity', name: 'Raw digital number', unit: 'DN' }],
    ...(spatialReference ? { spatialReference } : {}),
    ...(noDataValue === undefined ? {} : { noDataValue }),
    metadata: {
      ...header,
      ...names,
      valueDomain: burst
        ? 'stored complex samples'
        : complex
          ? 'raw complex samples'
          : 'raw digital numbers',
      calibrationApplied: false,
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const dataset: ScientificDataset = {
    descriptor,
    readPlane(request) {
      return image.readPlane(normalizeScientificPlaneReadRequest(descriptor, request))
    },
  }
  return {
    id: header.polarization,
    name: `${header.polarization} ${complex ? 'raw complex samples' : 'raw digital numbers'}`,
    dataset,
    resources: burst ? [annotation, measurement] : [context.primary, annotation, measurement],
  }
}

// A standalone burst subset can contain a rewritten TIFF and a full
// annotation, without the other measurements named in the SAFE manifest.
const iwName =
  /^(s1[a-z])-(iw[1-3])-slc-([vh]{2})-(\d{8}t\d{6})-(\d{8}t\d{6})-(\d{6})-([0-9a-f]{6})-(\d{3})\.xml$/u
const iwFile = (name?: string) => iwName.exec(name?.split('/').pop() ?? '')

async function openIwPair(context: ScientificOpenContext, match: RegExpExecArray) {
  const { primary, companions } = context
  const header = await readMeasurementAnnotation(primary, 'SLC', context, true)
  const stamp = (value: string) => value.slice(0, 19).replace(/[-:]/gu, '').toLowerCase()
  if (
    header.missionId !== match[1]?.toUpperCase() ||
    header.swath !== match[2]?.toUpperCase() ||
    header.polarization !== match[3]?.toUpperCase() ||
    stamp(header.startTime) !== match[4] ||
    stamp(header.stopTime) !== match[5] ||
    header.absoluteOrbitNumber !== Number(match[6]) ||
    header.missionDataTakeId !== Number.parseInt(match[7] ?? '', 16) ||
    header.imageNumber !== Number(match[8])
  )
    throw invalidInput('Sentinel-1 IW annotation disagrees with filename')
  const prefix = primary.name?.slice(0, primary.name.lastIndexOf('/') + 1) ?? ''
  const filename = `${match[0].slice(0, -4)}.tiff`
  const name = normalizeScientificRelativeName(prefix + filename)
  const image = await companions?.resolve({ kind: 'relative-name', name }, context)
  if (
    !image ||
    image.id === primary.id ||
    (image.name !== undefined && image.name !== name && image.name !== filename)
  )
    throw invalidInput('Missing or mismatched Sentinel-1 IW measurement')
  const entry = await openMeasurement(context, header, primary, image, {
    measurement: filename,
    annotation: match[0],
  })
  return arrayDocument(context, sentinel1ReaderDescriptor, [entry], {
    productType: 'SLC',
    mode: 'IW',
    swath: header.swath,
    missionId: header.missionId,
    valueDomain: 'stored complex samples',
    calibrationApplied: false,
    debursted: false,
  })
}

const manifestPrefix = (prefix: Uint8Array) => {
  const text = new TextDecoder().decode(prefix).trimStart()
  return (
    !text ||
    text.startsWith('<?') ||
    text.startsWith('<!--') ||
    /^<(?:[\w.-]+:)?(?:XFDU\s|product[\s>])/u.test(text)
  )
}

export const sentinel1Reader: ScientificReader = Object.freeze({
  descriptor: sentinel1ReaderDescriptor,
  matchesHeader: manifestPrefix,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { source } = context.primary
    const bytes = await readExactly(source, 0, Math.min(source.size, 1536), context)
    const text = xmlRootPrefix(new TextDecoder().decode(bytes))
    if (
      iwFile(context.primary.name) &&
      /^<product[\s>]/u.test(text) &&
      text.includes('<adsHeader>')
    )
      return { confidence: 0.99 }
    const root = /^<(?:[\w.-]+:)?XFDU\s[^<>]*>/u.exec(text)
    const version = /\sversion\s*=\s*["'][^"']*\/sentinel-1\/sar\/level-1\/(?:grd|slc)\//u
    return { confidence: root && version.test(root[0]) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { primary, companions } = context
    const iw = iwFile(primary.name)
    if (iw) return openIwPair(context, iw)
    const { productType, pairs, take, polarizations, missionId, startTime, stopTime } =
      await readSafeManifest(primary, context)
    if (!companions)
      throw invalidInput('Sentinel-1 SAFE requires the annotation and measurement files')
    const name = primary.name ?? ''
    const prefix = name.slice(0, name.lastIndexOf('/') + 1)
    const used = new Set([primary.id])
    const resolve = async (path: string) => {
      throwIfAborted(context.signal)
      const resource = await companions.resolve(
        { kind: 'relative-name', name: normalizeScientificRelativeName(prefix + path) },
        context.signal ? { signal: context.signal } : {},
      )
      if (!resource) throw invalidInput(`Missing Sentinel-1 companion ${path}`)
      if (used.has(resource.id)) throw invalidInput('Duplicate Sentinel-1 resource')
      used.add(resource.id)
      return resource
    }
    const entries = new Map<string, Awaited<ReturnType<typeof openMeasurement>>>()
    let first: Annotation | undefined
    for (const pair of pairs) {
      const annotation = await resolve(pair.annotation)
      const header = await readMeasurementAnnotation(annotation, productType, context)
      const { polarization } = header
      if (
        header.missionDataTakeId !== take ||
        header.missionId !== missionId ||
        header.startTime !== startTime ||
        header.stopTime !== stopTime ||
        !polarizations.includes(polarization) ||
        entries.has(polarization)
      )
        throw invalidInput(
          'Sentinel-1 annotation does not match the declared acquisition or polarization',
        )
      const stem = pair.annotation.slice('annotation/'.length, -4)
      const expected = /^(s1[a-z])-([^-]+)-(grd|slc)-(hh|hv|vh|vv)(?:-|$)/iu.exec(stem)
      if (
        (productType === 'SLC' && expected?.[2]?.toUpperCase() !== header.swath) ||
        (expected &&
          (expected[1]?.toUpperCase() !== header.missionId ||
            expected[3]?.toUpperCase() !== productType ||
            expected[4]?.toUpperCase() !== polarization))
      )
        throw invalidInput('Sentinel-1 filename disagrees with the annotation')
      if (
        first &&
        (first.width !== header.width ||
          first.height !== header.height ||
          first.mode !== header.mode ||
          first.swath !== header.swath ||
          first.pass !== header.pass ||
          first.absoluteOrbitNumber !== header.absoluteOrbitNumber ||
          first.rangePixelSpacing !== header.rangePixelSpacing ||
          first.azimuthPixelSpacing !== header.azimuthPixelSpacing)
      )
        throw unsupportedOperation('Sentinel-1 polarizations must share one acquisition grid')
      first ??= header
      const measurement = await resolve(pair.measurement)
      entries.set(
        polarization,
        await openMeasurement(context, header, annotation, measurement, pair),
      )
    }
    const ordered = polarizations.map((p) => {
      const entry = entries.get(p)
      if (!entry) throw invalidInput(`Missing Sentinel-1 polarization ${p}`)
      return entry
    })
    return arrayDocument(context, sentinel1ReaderDescriptor, ordered, {
      productType,
      missionId,
      startTime,
      stopTime,
      missionDataTakeId: take,
      polarizations,
      valueDomain: productType === 'SLC' ? 'raw complex samples' : 'raw digital numbers',
      calibrationApplied: false,
    })
  },
})
