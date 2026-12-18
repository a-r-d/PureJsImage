import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { xmlRootPrefix } from '../../xml-prefix.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
} from '../dataset.ts'
import {
  readIwCalibration,
  readMeasurementAnnotation,
  readSafeManifest,
  utcMicros,
} from '../formats/sentinel1.ts'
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
  calibration?: ScientificResource,
) => {
  const doc = await measurements.open({ ...context, primary: measurement })
  const complex = header.productType === 'SLC'
  const burst = header.burstLayout !== undefined
  const rewritten = burst && !calibration
  const summary = doc.datasets[0]
  const page = getTiffScientificDocumentBridge(doc)?.datasets[0]?.pages[0]?.levels[0]?.directory
  if (
    !summary ||
    !page ||
    doc.datasets.length !== 1 ||
    summary.descriptor.axes.length !== 2 ||
    page.photometric !== 1 ||
    page.samplesPerPixel !== 1 ||
    page.bitsPerSample[0] !== (rewritten ? 64 : complex ? 32 : 16) ||
    (complex && page.sampleFormats[0] !== (rewritten ? 6 : 5)) ||
    (rewritten && page.compression !== 5) ||
    (calibration && page.compression !== 1) ||
    summary.descriptor.components.length !== (complex ? 2 : 1) ||
    summary.descriptor.sampleType !== (rewritten ? 'float32' : complex ? 'int16' : 'uint16')
  )
    throw unsupportedOperation(
      rewritten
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
  const iw = calibration ? await iwState(header, calibration, context) : undefined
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
      ...(iw ? { deburstedHeight: iw.height, calibrationAvailable: true } : {}),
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
  if (iw) iwStates.set(dataset, iw)
  const id = iw ? `${header.swath}-${header.polarization}` : header.polarization
  return {
    id,
    name: `${id} ${complex ? 'raw complex samples' : 'raw digital numbers'}`,
    dataset,
    resources: calibration
      ? [context.primary, annotation, measurement, calibration]
      : burst
        ? [annotation, measurement]
        : [context.primary, annotation, measurement],
  }
}

// A standalone burst subset can contain a rewritten TIFF and a full
// annotation, without the other measurements named in the SAFE manifest.
const iwName =
  /^(s1[a-z])-(iw[1-3])-slc-([vh]{2})-(\d{8}t\d{6})-(\d{8}t\d{6})-(\d{6})-([0-9a-f]{6})-(\d{3})\.xml$/u
const iwFile = (name?: string) => iwName.exec(name?.split('/').pop() ?? '')

function verifyIwName(match: RegExpExecArray, header: Annotation) {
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
}
async function openIwPair(context: ScientificOpenContext, match: RegExpExecArray) {
  const { primary, companions } = context
  const header = await readMeasurementAnnotation(primary, 'SLC', context, true)
  verifyIwName(match, header)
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
    const {
      iw: fullIw,
      productType,
      pairs,
      take,
      polarizations,
      missionId,
      startTime,
      stopTime,
    } = await readSafeManifest(primary, context)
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
    const grids = new Map<string, Annotation>()
    let first: Annotation | undefined
    let earliest = Infinity,
      latest = -Infinity
    for (const pair of pairs) {
      const annotation = await resolve(pair.annotation)
      const header = await readMeasurementAnnotation(annotation, productType, context, fullIw)
      const { polarization } = header
      const id = fullIw ? `${header.swath}-${polarization}` : polarization
      if (fullIw) {
        const match = iwFile(pair.annotation)
        if (!match) throw invalidInput('Invalid Sentinel-1 IW annotation name')
        verifyIwName(match, header)
        earliest = Math.min(earliest, utcMicros(header.startTime))
        latest = Math.max(latest, utcMicros(header.stopTime))
      }
      if (
        header.missionDataTakeId !== take ||
        header.missionId !== missionId ||
        (!fullIw && (header.startTime !== startTime || header.stopTime !== stopTime)) ||
        !polarizations.includes(polarization) ||
        entries.has(id)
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
        (first.mode !== header.mode ||
          first.pass !== header.pass ||
          first.absoluteOrbitNumber !== header.absoluteOrbitNumber)
      )
        throw invalidInput('Inconsistent Sentinel-1 acquisition')
      const key = fullIw ? header.swath : 'single'
      const grid = grids.get(key)
      if (
        grid &&
        (grid.width !== header.width ||
          grid.height !== header.height ||
          grid.swath !== header.swath ||
          grid.rangePixelSpacing !== header.rangePixelSpacing ||
          grid.azimuthPixelSpacing !== header.azimuthPixelSpacing ||
          grid.startTime !== header.startTime ||
          grid.stopTime !== header.stopTime ||
          grid.azimuthTimeInterval !== header.azimuthTimeInterval ||
          grid.burstLayout?.linesPerBurst !== header.burstLayout?.linesPerBurst ||
          grid.burstLayout?.bursts.some(
            (b, i) => b.azimuthTime !== header.burstLayout?.bursts[i]?.azimuthTime,
          ))
      )
        throw unsupportedOperation('Sentinel-1 polarizations must share one acquisition grid')
      grids.set(key, header)
      first ??= header
      const measurement = await resolve(pair.measurement)
      const calibration = pair.lut ? await resolve(pair.lut) : undefined
      entries.set(
        id,
        await openMeasurement(context, header, annotation, measurement, pair, calibration),
      )
    }
    // The SAFE times in the June 2021 S1A acquisition differ from the
    // outer annotation endpoints by one microsecond.
    if (
      fullIw &&
      (Math.abs(earliest - utcMicros(startTime)) > 1 || Math.abs(latest - utcMicros(stopTime)) > 1)
    )
      throw invalidInput('IW measurement times disagree with the SAFE interval')
    const ids = fullIw
      ? ['IW1', 'IW2', 'IW3'].flatMap((s) => polarizations.map((p) => `${s}-${p}`))
      : polarizations
    const ordered = ids.map((p) => {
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
      ...(fullIw ? { mode: 'IW', debursted: false, calibrationAvailable: true } : {}),
      polarizations,
      valueDomain: productType === 'SLC' ? 'raw complex samples' : 'raw digital numbers',
      calibrationApplied: false,
    })
  },
})

async function iwState(
  header: Annotation,
  resource: ScientificResource,
  context: ScientificOpenContext,
) {
  const { burstLayout, azimuthTimeInterval } = header
  if (!burstLayout || !azimuthTimeInterval) throw invalidInput('Expected an IW burst grid')
  const { bursts, linesPerBurst } = burstLayout
  const start = utcMicros(header.startTime),
    dt = azimuthTimeInterval * 1e6
  const rows = await readIwCalibration(resource, header, context)
  for (const row of rows) row.time -= start
  let height = 0
  const spans = bursts.map((burst, i) => {
    const time = utcMicros(burst.azimuthTime) - start
    const offset = Math.round(time / dt)
    const overlap = height - offset
    if (
      (i === 0 && time !== 0) ||
      (i > 0 && (overlap <= 0 || overlap * 2 >= linesPerBurst)) ||
      time < (rows[0]?.time ?? Infinity) ||
      time + (linesPerBurst - 1) * dt > (rows.at(-1)?.time ?? -Infinity)
    )
      throw unsupportedOperation('Expected overlapping IW bursts within the calibration interval')
    const seam = offset + Math.ceil(overlap / 2)
    height = offset + linesPerBurst
    return { burst, offset, seam, time }
  })
  const last = spans.at(-1)
  if (
    !last ||
    Math.abs(utcMicros(header.stopTime) - start - last.time - (linesPerBurst - 1) * dt) > dt
  )
    throw invalidInput('IW burst duration disagrees with annotation')
  return { spans, dt, rows, width: header.width, height }
}
type IwState = Awaited<ReturnType<typeof iwState>>
const iwStates = new WeakMap<ScientificDataset, IwState>()

function bracket(xs: Float64Array, x: number) {
  let lo = 0,
    hi = xs.length - 1
  while (hi - lo > 1) {
    const mid = (hi + lo) >>> 1
    if ((xs[mid] ?? Infinity) <= x) lo = mid
    else hi = mid
  }
  return lo
}
function gain(values: Float64Array, index: number, weight: number) {
  return (values[index] ?? NaN) * (1 - weight) + (values[index + 1] ?? NaN) * weight
}

/** Deburst one native IW swath by nearest azimuth line, with a midpoint seam.
 * I/Q remain signed DNs. Power is linear and includes no thermal-noise correction. */
export async function readSentinel1IwRegion(
  dataset: ScientificDataset,
  request: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly signal?: AbortSignal
  },
) {
  const { x, y, width, height, signal } = request
  throwIfAborted(signal)
  const state = iwStates.get(dataset)
  if (!state)
    throw unsupportedOperation('Expected an original IW SAFE measurement with calibration')
  if (
    ![x, y, width, height].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1 ||
    x + width > state.width ||
    y + height > state.height
  )
    throw invalidInput('Invalid debursted IW window')
  const size = height * width
  if (size > 1048576) throw limitExceeded('IW window exceeds 1,048,576 pixels')
  const iq = new Int16Array(size * 2),
    valid = new Uint8Array(size),
    sourceLines = new Uint32Array(height)
  const sigma0 = new Float32Array(size).fill(NaN),
    beta0 = new Float32Array(size).fill(NaN),
    gamma0 = new Float32Array(size).fill(NaN)
  const { spans, dt, rows } = state
  let vector = 0,
    received = 0
  for (const [i, span] of spans.entries()) {
    const first = Math.max(y, span.seam),
      end = Math.min(y + height, spans[i + 1]?.seam ?? state.height)
    if (first >= end) continue
    const sy = span.burst.startLine + first - span.offset
    for (let j = first; j < end; j++) sourceLines[j - y] = sy + j - first
    for await (const block of dataset.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x,
      y: sy,
      width,
      height: end - first,
      ...(signal ? { signal } : {}),
    })) {
      try {
        throwIfAborted(signal)
        const bytes = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        for (let j = 0; j < block.height; j++) {
          const line = block.y + j - span.burst.startLine
          const left = span.burst.firstValidSample[line],
            right = span.burst.lastValidSample[line]
          if (left === undefined || right === undefined) throw invalidInput('Invalid IW line')
          const time = span.time + line * dt
          while (vector > 0 && time < (rows[vector]?.time ?? 0)) vector--
          while (vector + 2 < rows.length && time > (rows[vector + 1]?.time ?? Infinity)) vector++
          const a = rows[vector],
            b = rows[vector + 1]
          if (!a || !b) throw invalidInput('Missing IW calibration vector')
          const t = (time - a.time) / (b.time - a.time)
          let ai = bracket(a.x, block.x),
            bi = bracket(b.x, block.x)
          for (let col = 0; col < block.width; col++) {
            const pixel = block.x + col,
              output = (line + span.offset - y) * width + pixel - x
            if (pixel < left || pixel > right) continue
            while (ai + 2 < a.x.length && pixel > (a.x[ai + 1] ?? Infinity)) ai++
            while (bi + 2 < b.x.length && pixel > (b.x[bi + 1] ?? Infinity)) bi++
            const ax = a.x[ai] ?? NaN,
              bx = b.x[bi] ?? NaN
            const u = (pixel - ax) / ((a.x[ai + 1] ?? NaN) - ax),
              v = (pixel - bx) / ((b.x[bi + 1] ?? NaN) - bx)
            const pos = j * block.stride + col * 4
            const re = bytes.getInt16(pos),
              im = bytes.getInt16(pos + 2)
            iq[output * 2] = re
            iq[output * 2 + 1] = im
            valid[output] = 1
            const power = re * re + im * im
            const s = (1 - t) * gain(a.sigma0, ai, u) + t * gain(b.sigma0, bi, v)
            const be = (1 - t) * gain(a.beta0, ai, u) + t * gain(b.beta0, bi, v)
            const g = (1 - t) * gain(a.gamma0, ai, u) + t * gain(b.gamma0, bi, v)
            sigma0[output] = power / (s * s)
            beta0[output] = power / (be * be)
            gamma0[output] = power / (g * g)
          }
        }
        received += block.width * block.height
      } finally {
        block.release?.()
      }
    }
  }
  if (received !== size) throw invalidInput('Incomplete IW window')
  return { iq, valid, sourceLines, sigma0, beta0, gamma0 }
}
