import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, withSourceSession } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
} from '../dataset.ts'
import {
  collectDicomElements,
  decodeDicomDecimalStrings,
  decodeDicomText,
  requireUniqueDicomElement,
} from '../formats/dicom/elements.ts'
import { type DicomLimits, resolveDicomLimits } from '../formats/dicom/limits.ts'
import {
  createDicomTechnicalMetadata,
  type DicomImageOrientationPatient,
  type DicomImagePositionPatient,
} from '../formats/dicom/metadata.ts'
import { readDicomNativePlane } from '../formats/dicom/native-pixel.ts'
import { decodeDicomUid, dicomTag, parseDicomPart10 } from '../formats/dicom/parser.ts'
import { describeDicomPixels } from '../formats/dicom/pixel-description.ts'
import { dicomStoredValueTransformsEqual } from '../formats/dicom/presentation.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReader,
  type ScientificReaderDescriptor,
} from '../reader.ts'
import type { DicomReaderOptions } from './dicom.ts'
import { singleDatasetDocument } from './shared.ts'

export interface DicomSeriesReaderOptions extends DicomReaderOptions {
  /** Explicit relative names of the other instances. Exclude the primary file. */
  readonly fileNames: readonly string[]
}

const seriesTags = {
  imageType: 0x0008_0008,
  anatomicalOrientation: 0x0010_2210,
  echoTime: 0x0018_0081,
  echoNumbers: 0x0018_0086,
  spacingBetweenSlices: 0x0018_0088,
  study: 0x0020_000d,
  series: 0x0020_000e,
  temporalPosition: 0x0020_0100,
}

const readSlice = async (
  source: ImageSource,
  context: Readonly<ScientificOpenContext>,
  limits: Readonly<DicomLimits>,
  fileMetaConformance: DicomReaderOptions['fileMetaConformance'],
) => {
  const parsed = await parseDicomPart10(source, {
    limits,
    select: Object.values(seriesTags),
    ...(fileMetaConformance === undefined ? {} : { fileMetaConformance }),
    ...(context.signal === undefined ? {} : { signal: context.signal }),
  })
  if (parsed.transferSyntax.encapsulated)
    throw unsupportedOperation('DICOM series requires native uncompressed Pixel Data')
  const { dataset, pixelData, transferSyntax, fileMeta } = parsed
  const pixels = await describeDicomPixels(
    source,
    dataset,
    pixelData,
    transferSyntax,
    limits,
    context,
  )
  if (pixels.photometricInterpretation === 'PALETTE COLOR')
    throw unsupportedOperation('DICOM series require monochrome pixels')
  if (pixels.numberOfFrames !== 1)
    throw unsupportedOperation('DICOM series requires single-frame instances')
  const technical = createDicomTechnicalMetadata(fileMeta, dataset, pixels)
  const { modality, sopClassUid, sopInstanceUid, frameOfReferenceUid, storedValueTransform } =
    technical
  if (
    !(
      (modality === 'CT' && sopClassUid === '1.2.840.10008.5.1.4.1.1.2') ||
      (modality === 'MR' && sopClassUid === '1.2.840.10008.5.1.4.1.1.4')
    )
  )
    throw unsupportedOperation('DICOM series requires classic CT or MR Image Storage')
  if (!sopInstanceUid || !frameOfReferenceUid)
    throw invalidInput('DICOM series requires SOP Instance and Frame of Reference UIDs')

  const requiredUid = (tag: number, label: string) => {
    const bytes = requireUniqueDicomElement(dataset.elements, tag, label).value
    if (!bytes) throw invalidInput('Missing DICOM series identity')
    return decodeDicomUid(bytes, label)
  }
  const optional = (tag: number) => {
    const matches = collectDicomElements(dataset.elements, tag)
    const field = matches[0]
    if (!field) return undefined
    if (matches.length > 1 || !field.value || field.value.length > 256)
      throw invalidInput('Duplicate or invalid DICOM series attribute')
    return field.value
  }
  const text = (tag: number) => {
    const bytes = optional(tag)
    return bytes && decodeDicomText(bytes)
  }
  const anatomy = text(seriesTags.anatomicalOrientation)
  if (anatomy && anatomy !== 'BIPED')
    throw unsupportedOperation('DICOM series requires biped patient coordinates')
  const imageType = text(seriesTags.imageType)
  if (imageType?.split('\\').includes('MOSAIC'))
    throw unsupportedOperation('DICOM mosaic instances are unsupported')
  if (!optional(dicomTag.imagePositionPatient) || !optional(dicomTag.imageOrientationPatient))
    throw invalidInput('DICOM series requires patient positions and orientations')
  const {
    imagePositionPatient: position,
    imageOrientationPatient: orientation,
    pixelSpacingMm: spacing,
  } = technical
  if (!position || !orientation || !spacing || spacing.column <= 0 || spacing.row <= 0)
    throw invalidInput(
      'DICOM series requires consistent patient geometry and positive Pixel Spacing',
    )
  const between = optional(seriesTags.spacingBetweenSlices)
  const distances = between && decodeDicomDecimalStrings(between, 'Spacing Between Slices')
  const step = distances?.[0]
  if (distances && (distances.length !== 1 || step === undefined || step <= 0))
    throw invalidInput('DICOM Spacing Between Slices must be a positive number')
  // Echo Numbers are optional in classic MR. A different Echo Time can
  // distinguish acquisitions even when all spatial fields agree.
  const echoBytes = modality === 'MR' ? optional(seriesTags.echoTime) : undefined
  const echoTimes = echoBytes?.length
    ? decodeDicomDecimalStrings(echoBytes, 'Echo Time')
    : undefined
  if (echoTimes && (echoTimes.length !== 1 || echoTimes[0] === undefined || echoTimes[0] < 0))
    throw invalidInput('DICOM Echo Time must be a single nonnegative number')

  // These optional attributes must not disappear under a parser limit or occur twice.
  optional(dicomTag.rescaleSlope)
  optional(dicomTag.rescaleIntercept)
  optional(dicomTag.rescaleType)
  if (technical.storedValueTransformConflict || storedValueTransform?.slope === 0)
    throw invalidInput('DICOM series has an invalid rescale transform')
  return {
    source,
    pixels,
    position,
    orientation,
    spacing,
    step,
    modality,
    sopInstanceUid,
    frameOfReferenceUid,
    storedValueTransform,
    study: requiredUid(seriesTags.study, 'Study Instance UID'),
    series: requiredUid(seriesTags.series, 'Series Instance UID'),
    imageType,
    echo: text(seriesTags.echoNumbers),
    echoTime: echoTimes?.[0],
    time: text(seriesTags.temporalPosition),
    metadataBytes: parsed.stats.sourceBytesRead,
  }
}

type Slice = Awaited<ReturnType<typeof readSlice>>
type Vector = DicomImagePositionPatient

const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

const sliceNormal = (orientation: DicomImageOrientationPatient): Vector => {
  const [a, b, c, d, e, f] = orientation
  const x: Vector = [a, b, c]
  const y: Vector = [d, e, f]
  if (
    Math.abs(dot(x, x) - 1) > 1e-5 ||
    Math.abs(dot(y, y) - 1) > 1e-5 ||
    Math.abs(dot(x, y)) > 1e-5
  )
    throw invalidInput('DICOM Image Orientation Patient must contain orthonormal directions')
  const normal: Vector = [b * f - c * e, c * d - a * f, a * e - b * d]
  const length = Math.hypot(...normal)
  return [normal[0] / length, normal[1] / length, normal[2] / length]
}

const checkCompatible = (a: Slice, b: Slice) => {
  if (
    a.study !== b.study ||
    a.series !== b.series ||
    a.frameOfReferenceUid !== b.frameOfReferenceUid ||
    a.modality !== b.modality ||
    a.echo !== b.echo ||
    a.echoTime !== b.echoTime ||
    a.time !== b.time ||
    a.imageType !== b.imageType
  )
    throw invalidInput(
      'DICOM instances belong to different series, frames of reference or acquisitions',
    )
  const x = a.pixels
  const y = b.pixels
  if (
    x.rows !== y.rows ||
    x.columns !== y.columns ||
    x.sampleType !== y.sampleType ||
    x.bitsStored !== y.bitsStored ||
    x.photometricInterpretation !== y.photometricInterpretation
  )
    throw invalidInput('DICOM series has inconsistent pixel geometry or sample types')
  const left = a.storedValueTransform
  const right = b.storedValueTransform
  if (left && right ? !dicomStoredValueTransformsEqual(left, right) : left !== right)
    throw invalidInput('DICOM series has inconsistent rescale transforms')
  if (
    a.spacing.row !== b.spacing.row ||
    a.spacing.column !== b.spacing.column ||
    a.orientation.some((v, i) => Math.abs(v - (b.orientation[i] ?? 0)) > 1e-6)
  )
    throw invalidInput('DICOM series has inconsistent Pixel Spacing or patient orientation')
}

const orderSlices = (slices: Slice[], normal: Vector) => {
  // DICOM positions are pixel centers in patient coordinates. Instance Number
  // is unrelated to increasing distance along the slice normal.
  const distance = (a: Slice, b: Slice) =>
    normal[0] * (a.position[0] - b.position[0]) +
    normal[1] * (a.position[1] - b.position[1]) +
    normal[2] * (a.position[2] - b.position[2])
  slices.sort(distance)
  const first = slices[0]
  const last = slices.at(-1)
  if (!first || !last || slices.length < 2)
    throw invalidInput('DICOM series requires two or more instances')
  const step = distance(last, first) / (slices.length - 1)
  if (!Number.isFinite(step) || step <= 0)
    throw invalidInput('DICOM series has duplicate or invalid slice positions')
  // Allow decimal-string rounding in millimeters, capped at 1% of a slice.
  const tolerance = Math.min(step * 0.01, Math.max(1e-4, step * 1e-5))
  const inPlaneTolerance = Math.min(first.spacing.column, first.spacing.row) * 0.001
  let previous = 0
  let irregular = false
  const origin = first.position
  for (const [index, slice] of slices.entries()) {
    const offset = distance(slice, first)
    const gap = offset - previous
    if (index && gap <= tolerance) throw invalidInput('Duplicate DICOM slice position')
    if (
      (index && Math.abs(gap - step) > tolerance) ||
      Math.abs(offset - index * step) > tolerance ||
      (slice.step !== undefined && Math.abs(slice.step - step) > tolerance)
    )
      irregular = true
    const [x, y, z] = slice.position
    const drift = Math.hypot(
      x - origin[0] - offset * normal[0],
      y - origin[1] - offset * normal[1],
      z - origin[2] - offset * normal[2],
    )
    if (!(drift <= inPlaneTolerance))
      throw unsupportedOperation('Tilted or shifted DICOM series grid')
    previous = offset
  }
  if (irregular) throw invalidInput('DICOM series has a gap or inconsistent slice spacing')
  return { first, step }
}

const volumeDataset = (slices: Slice[], limits: Readonly<DicomLimits>) => {
  const primary = slices[0]
  if (!primary) throw invalidInput('DICOM series has no images')
  const normal = sliceNormal(primary.orientation)
  const { first, step } = orderSlices(slices, normal)
  const { position, pixels, orientation, spacing, storedValueTransform: transform } = first
  const [a, b, c, d, e, f] = orientation
  const { column: sx, row: sy } = spacing
  const presentation = {
    photometricInterpretation: pixels.photometricInterpretation,
    monochromeInverted: pixels.photometricInterpretation === 'MONOCHROME1',
    ...(transform
      ? {
          storedValueTransform: {
            kind: 'linear',
            slope: transform.slope,
            intercept: transform.intercept,
            ...(transform.type === 'HU' ? { type: 'HU' } : {}),
          },
        }
      : {}),
  }
  const metadata = normalizeScientificMetadataObject({
    modality: first.modality,
    rows: pixels.rows,
    columns: pixels.columns,
    slices: slices.length,
    bitsAllocated: pixels.bitsAllocated,
    bitsStored: pixels.bitsStored,
    pixelRepresentation: pixels.pixelRepresentation,
    pixelSpacingMm: spacing,
    spacingBetweenSlicesMm: step,
    imageOrientationPatient: orientation,
    imagePositionPatient: position,
    // Row-major affine on zero-based (column, row, slice) pixel centers.
    indexToPatientLpsMm: [
      a * sx,
      d * sy,
      normal[0] * step,
      position[0],
      b * sx,
      e * sy,
      normal[1] * step,
      position[1],
      c * sx,
      f * sy,
      normal[2] * step,
      position[2],
      0,
      0,
      0,
      1,
    ],
    ...presentation,
  })
  const axis = (
    id: string,
    length: number,
    pitch: number,
    locator: string,
  ): ScientificAxisDescriptor => ({
    id,
    name: id.toUpperCase(),
    kind: 'space',
    length,
    unit: 'mm',
    coordinates: { type: 'linear', origin: 0, step: pitch },
    calibration:
      id === 'z'
        ? [0, slices.length - 1].map((index) => ({
            kind: 'derived' as const,
            resourceId: `slice/${index}`,
            locator,
            formula: 'dicom-slice-normal-projection-mm-v1',
          }))
        : { kind: 'embedded', resourceId: 'slice/0', locator },
  })
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      axis('z', slices.length, step, 'dicom:(0020,0032),(0020,0037)'),
      axis('y', pixels.rows, sy, 'dicom:(0028,0030)[0]'),
      axis('x', pixels.columns, sx, 'dicom:(0028,0030)[1]'),
    ],
    sampleType: pixels.sampleType,
    components: [{ id: 'intensity', name: 'Stored intensity', kind: 'intensity' }],
    metadata: { ...presentation, 'purejsimage:dicom': metadata },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: {
        kind: 'ordered-axis-pairs',
        pairs: [
          ['x', 'y'],
          ['x', 'z'],
          ['y', 'z'],
        ],
      },
    },
  })
  const planes = slices.map(({ source, pixels }) => ({ source, pixels }))
  const dataset: ScientificDataset = {
    descriptor,
    async *readPlane(request) {
      const r = normalizeScientificPlaneReadRequest(descriptor, request)
      const [horizontal, vertical] = r.displayAxes
      const fixed = r.fixedIndices[0]?.index
      if (fixed === undefined) throw invalidInput('DICOM volume requires one fixed axis')
      const xy = vertical === 'y'
      const column = horizontal === 'y'
      const start = xy ? fixed : r.y
      const end = start + (xy ? 1 : r.height)
      for (let z = start; z < end; z++) {
        throwIfAborted(r.signal)
        const plane = planes[z]
        if (!plane) throw invalidInput('DICOM slice is outside the volume')
        const region = readDicomNativePlane(plane.source, plane.pixels, {
          frame: 0,
          x: column ? fixed : r.x,
          y: xy ? r.y : column ? r.x : fixed,
          width: column ? 1 : r.width,
          height: xy ? r.height : column ? r.width : 1,
          rowsPerBlock: 32,
          maxRegionBytes: limits.maxDecodedFrameBytes,
          ...(r.signal === undefined ? {} : { signal: r.signal }),
        })
        for await (const block of region) {
          // A contiguous one-column block is a row segment of the YZ plane.
          if (xy) yield block
          else
            yield {
              ...block,
              x: column ? block.y : block.x,
              y: z,
              width: column ? block.height : block.width,
              height: 1,
              stride: block.data.length,
            }
        }
      }
    },
  }
  // Use opaque session identities for the volume. File paths, URLs and even
  // caller-provided resource IDs can contain identifying information.
  const resources = planes.map(({ source }, i) => ({
    id: `slice/${i}`,
    source: { size: source.size, read: source.read.bind(source) },
  }))
  return { dataset, metadata, resources }
}

export const dicomSeriesReader = (
  base: ScientificReaderDescriptor,
  options: Readonly<DicomSeriesReaderOptions>,
): ScientificReader => {
  const { fileMetaConformance } = options
  const limits = resolveDicomLimits(options.limits)
  if (!Array.isArray(options.fileNames) || options.fileNames.length === 0)
    throw invalidInput('DICOM series requires additional file names')
  if (options.fileNames.length >= limits.maxFrames)
    throw limitExceeded('DICOM series exceeds maxFrames')
  const names = Array.from(options.fileNames, normalizeScientificRelativeName)
  if (new Set(names).size !== names.length) throw invalidInput('Duplicate DICOM series file name')
  const descriptor = Object.freeze({
    ...base,
    capabilities: Object.freeze({ ...base.capabilities, resources: 'companions' }),
  })
  return Object.freeze({
    descriptor,
    async probe() {
      return { confidence: 0, reason: 'DICOM series requires explicit reader selection' }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      throwIfAborted(context.signal)
      if (!context.companions) throw invalidInput('DICOM series requires a companion resolver')
      const seen = new Set<string>()
      const slices: Slice[] = []
      let remaining = limits.maxMetadataBytes
      const add = async (source: ImageSource) => {
        if (remaining <= 0) throw limitExceeded('DICOM series exceeds maxMetadataBytes')
        const slice = await withSourceSession(source, () =>
          readSlice(
            source,
            context,
            { ...limits, maxMetadataBytes: remaining },
            fileMetaConformance,
          ),
        )
        remaining -= slice.metadataBytes
        if (seen.has(slice.sopInstanceUid)) throw invalidInput('Duplicate DICOM SOP Instance UID')
        seen.add(slice.sopInstanceUid)
        if (slices[0]) checkCompatible(slices[0], slice)
        slices.push(slice)
      }
      await add(context.primary.source)
      for (const name of names) {
        throwIfAborted(context.signal)
        const file = await context.companions.resolve({ kind: 'relative-name', name }, context)
        if (!file) throw invalidInput('Missing DICOM series companion')
        await add(file.source)
      }
      return singleDatasetDocument({
        context,
        reader: descriptor,
        datasetId: 'volume',
        datasetName: 'Volume',
        ...volumeDataset(slices, limits),
      })
    },
  })
}
