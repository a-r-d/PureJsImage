import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
} from '../dataset.ts'
import { readGrdAnnotation, readSafeManifest } from '../formats/sentinel1.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReader,
  type ScientificResource,
} from '../reader.ts'
import { arrayDocument } from './shared.ts'
import { createTiffReader } from './tiff.ts'
import { getTiffScientificDocumentBridge } from './tiff-bridge.ts'

export const sentinel1ReaderDescriptor = Object.freeze({
  id: 'purejsimage/sentinel1',
  version: '1.0.0',
  format: 'Sentinel-1 SAFE',
  extensions: Object.freeze(['safe']),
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

type Annotation = Awaited<ReturnType<typeof readGrdAnnotation>>

const distance = (
  axis: 'x' | 'y',
  length: number,
  step: number,
  resourceId: string,
): ScientificAxisDescriptor => {
  const field = axis === 'x' ? 'rangePixelSpacing' : 'azimuthPixelSpacing'
  return {
    id: axis,
    name: axis === 'x' ? 'Ground range' : 'Azimuth',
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
  const summary = doc.datasets[0]
  const page = getTiffScientificDocumentBridge(doc)?.datasets[0]?.pages[0]?.levels[0]?.directory
  if (
    !summary ||
    !page ||
    doc.datasets.length !== 1 ||
    summary.descriptor.axes.length !== 2 ||
    page.photometric !== 1 ||
    page.samplesPerPixel !== 1 ||
    page.bitsPerSample[0] !== 16 ||
    summary.descriptor.sampleType !== 'uint16'
  )
    throw unsupportedOperation('Sentinel-1 GRD requires a single grayscale uint16 TIFF measurement')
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
    throw unsupportedOperation('Sentinel-1 GRD requires a top-left TIFF orientation')
  if (page.width !== header.width || page.height !== header.height)
    throw invalidInput('Sentinel-1 measurement dimensions differ from the annotation')
  const image = await doc.openDataset(summary.id)
  const { spatialReference, noDataValue } = image.descriptor
  // Overviews may be resampled. Expose only the full-resolution detector
  // values and use the original GeoTIFF model separately from sample spacing.
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      distance('x', header.width, header.rangePixelSpacing, annotation.id),
      distance('y', header.height, header.azimuthPixelSpacing, annotation.id),
    ],
    sampleType: 'uint16',
    components: [{ id: 'dn', kind: 'intensity', name: 'Raw digital number', unit: 'DN' }],
    ...(spatialReference ? { spatialReference } : {}),
    ...(noDataValue === undefined ? {} : { noDataValue }),
    metadata: {
      ...header,
      ...names,
      valueDomain: 'raw digital numbers',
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
    name: `${header.polarization} raw digital numbers`,
    dataset,
    resources: [context.primary, annotation, measurement],
  }
}

const manifestPrefix = (prefix: Uint8Array) => {
  const text = new TextDecoder().decode(prefix).trimStart()
  return (
    !text ||
    text.startsWith('<?xml') ||
    text.startsWith('<!--') ||
    /^<(?:[\w.-]+:)?XFDU\s/u.test(text)
  )
}

export const sentinel1Reader: ScientificReader = Object.freeze({
  descriptor: sentinel1ReaderDescriptor,
  matchesHeader: manifestPrefix,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { source } = context.primary
    const bytes = await readExactly(source, 0, Math.min(source.size, 1536), context)
    const text = new TextDecoder().decode(bytes).replaceAll(/<!--[\s\S]*?-->/gu, '')
    const root = /^\s*(?:<\?xml\s[^>]*>\s*)?<(?:[\w.-]+:)?XFDU\s[^>]*>/u.exec(text)
    const version = /\sversion\s*=\s*["'][^"']*\/sentinel-1\/sar\/level-1\/grd\//u
    return { confidence: root && version.test(root[0]) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { primary, companions } = context
    const { pairs, take, polarizations, missionId, startTime, stopTime } = await readSafeManifest(
      primary,
      context,
    )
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
      const header = await readGrdAnnotation(annotation, context)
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
      const expected = /^(s1[a-z])-[^-]+-grd-(hh|hv|vh|vv)(?:-|$)/iu.exec(stem)
      if (
        expected &&
        (expected[1]?.toUpperCase() !== header.missionId ||
          expected[2]?.toUpperCase() !== polarization)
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
      productType: 'GRD',
      missionId,
      startTime,
      stopTime,
      missionDataTakeId: take,
      polarizations,
      valueDomain: 'raw digital numbers',
      calibrationApplied: false,
    })
  },
})
