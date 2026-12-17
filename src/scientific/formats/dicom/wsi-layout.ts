import { invalidInput, limitExceeded, unsupportedOperation } from '../../../errors.ts'
import { dicomTag, formatDicomTag } from './constants.ts'
import {
  type DicomElement,
  decodeDicomDecimalStrings,
  decodeDicomIntegerString,
  decodeDicomText,
  findDicomElement,
  requireUniqueDicomElement,
} from './elements.ts'
import { dicomPixelSpacingEqual, parseDicomPixelSpacing } from './functional-groups.ts'
import type { DicomLimits } from './limits.ts'
import { dicomIdentity } from './metadata.ts'
import type { DicomParsedPart10 } from './parser.ts'

const wsiClass = '1.2.840.10008.5.1.4.1.1.77.1.6'
const tags = {
  imageType: 0x0008_0008,
  spacingBetweenSlices: 0x0018_0088,
  organization: 0x0020_9311,
  xOffset: 0x0040_072a,
  yOffset: 0x0040_073a,
  zOffset: 0x0040_074a,
  matrixColumns: 0x0048_0006,
  matrixRows: 0x0048_0007,
  origin: 0x0048_0008,
  orientation: 0x0048_0102,
  paths: 0x0048_0105,
  pathId: 0x0048_0106,
  pathCount: 0x0048_0302,
  focalPlanes: 0x0048_0303,
}
export const wsiSelectedTags = Object.values(tags)

type Elements = readonly DicomElement[]
const required = (elements: Elements, tag: number, vr: string) => {
  const element = requireUniqueDicomElement(elements, tag, formatDicomTag(tag))
  if (element.vr !== vr || !element.value)
    throw invalidInput(`Invalid DICOM WSI attribute ${formatDicomTag(tag)}`)
  return element.value
}
const singleItem = (elements: Elements, tag: number) => {
  const items = requireUniqueDicomElement(elements, tag, formatDicomTag(tag)).sequence?.items
  if (items?.length !== 1 || !items[0])
    throw invalidInput('Expected a single DICOM WSI sequence item')
  return items[0].elements
}
const integer = (elements: Elements, tag: number, vr: 'US' | 'UL' = 'US') => {
  const value = required(elements, tag, vr)
  if (value.length !== (vr === 'US' ? 2 : 4)) throw invalidInput('Invalid DICOM WSI integer length')
  const view = new DataView(value.buffer, value.byteOffset, value.byteLength)
  return vr === 'US' ? view.getUint16(0, true) : view.getUint32(0, true)
}
const decimal = (elements: Elements, tag: number) => {
  const numbers = decodeDicomDecimalStrings(required(elements, tag, 'DS'), formatDicomTag(tag))
  if (numbers.length !== 1 || numbers[0] === undefined)
    throw invalidInput('Expected one DICOM WSI decimal')
  return numbers[0]
}

// Existing single-channel images, including monochrome microscopy, keep
// their frame-oriented behavior. Only route VL WSI color SOP instances here.
export const isWholeSlideColor = (parsed: DicomParsedPart10) => {
  const { elements } = parsed.dataset
  const sop = findDicomElement(elements, dicomTag.sopClassUid)?.value
  if (
    parsed.fileMeta.mediaStorageSopClassUid !== wsiClass &&
    (!sop || decodeDicomText(sop) !== wsiClass)
  )
    return false
  const samples = findDicomElement(elements, dicomTag.samplesPerPixel)?.value
  return samples?.length === 2 && samples[0] === 3 && samples[1] === 0
}

const geometry = (elements: Elements, focalPlanes: number) => {
  const shared = singleItem(elements, dicomTag.sharedFunctionalGroupsSequence)
  const measures = singleItem(shared, dicomTag.pixelMeasuresSequence)
  const spacing = parseDicomPixelSpacing(measures)
  const top = parseDicomPixelSpacing(elements)
  if (
    !spacing ||
    spacing.row <= 0 ||
    spacing.column <= 0 ||
    (top && !dicomPixelSpacingEqual(top, spacing))
  )
    throw invalidInput('Missing or inconsistent DICOM WSI pixel spacing')
  const zStep = findDicomElement(measures, tags.spacingBetweenSlices)
    ? decimal(measures, tags.spacingBetweenSlices)
    : null
  if ((zStep !== null && zStep <= 0) || (focalPlanes > 1 && zStep === null))
    throw invalidInput('Invalid DICOM WSI focal plane spacing')
  const origin = singleItem(elements, tags.origin)
  const xMm = decimal(origin, tags.xOffset),
    yMm = decimal(origin, tags.yOffset)
  const zMicrometers = findDicomElement(origin, tags.zOffset) ? decimal(origin, tags.zOffset) : null
  const orientation = decodeDicomDecimalStrings(
    required(elements, tags.orientation, 'DS'),
    'Image Orientation (Slide)',
  )
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = orientation
  if (
    orientation.length !== 6 ||
    Math.abs(Math.hypot(a, b, c) - 1) > 1e-4 ||
    Math.abs(Math.hypot(d, e, f) - 1) > 1e-4 ||
    Math.abs(a * d + b * e + c * f) > 1e-4
  )
    throw invalidInput('Invalid DICOM WSI orientation')
  return {
    pixelSpacingMm: { row: spacing.row, column: spacing.column },
    zStepMm: zStep,
    origin: { xMm, yMm, zMicrometers },
    orientation,
  }
}

const opticalPaths = (elements: Elements) => {
  const count = integer(elements, tags.pathCount, 'UL')
  const items = requireUniqueDicomElement(elements, tags.paths, 'Optical Path Sequence').sequence
    ?.items
  if (!count || items?.length !== count)
    throw invalidInput('DICOM WSI optical path count disagrees with its sequence')
  const identifiers = new Set<string>()
  return items.map((item) => {
    const id = decodeDicomText(required(item.elements, tags.pathId, 'SH'))
    if (!id.trim() || id.length > 16 || id.includes('\\') || identifiers.has(id))
      throw invalidInput('Invalid or duplicate DICOM WSI optical path')
    identifiers.add(id)
    return { id, hasIccProfile: findDicomElement(item.elements, 0x0028_2000) !== undefined }
  })
}

export const describeWsi = (parsed: DicomParsedPart10, limits: DicomLimits) => {
  const { dataset, fileMeta, transferSyntax } = parsed
  const { elements } = dataset
  const { sopClassUid, sopInstanceUid } = dicomIdentity(fileMeta, dataset)
  if (sopClassUid !== wsiClass) throw invalidInput('DICOM WSI storage class mismatch')
  const jpeg = transferSyntax.kind === 'jpeg-baseline-8bit'
  if (!jpeg && transferSyntax.kind !== 'explicit-vr-little-endian')
    throw unsupportedOperation('DICOM WSI requires native RGB or baseline JPEG')
  const type = decodeDicomText(required(elements, tags.imageType, 'CS')).split('\\')
  if (
    type[2] !== 'VOLUME' ||
    decodeDicomText(required(elements, tags.organization, 'CS')) !== 'TILED_FULL'
  )
    throw unsupportedOperation('DICOM WSI requires a TILED_FULL VOLUME')
  if (
    findDicomElement(elements, 0x0020_9161) ||
    findDicomElement(elements, 0x0020_9228) ||
    findDicomElement(elements, dicomTag.perFrameFunctionalGroupsSequence)
  )
    throw unsupportedOperation('DICOM WSI concatenations and per-frame placement are unsupported')
  const photometricInterpretation = decodeDicomText(
    required(elements, dicomTag.photometricInterpretation, 'CS'),
  )
  if (
    photometricInterpretation !== (jpeg ? 'YBR_FULL_422' : 'RGB') ||
    integer(elements, dicomTag.samplesPerPixel) !== 3 ||
    integer(elements, dicomTag.planarConfiguration) !== 0 ||
    integer(elements, dicomTag.bitsAllocated) !== 8 ||
    integer(elements, dicomTag.bitsStored) !== 8 ||
    integer(elements, dicomTag.highBit) !== 7 ||
    integer(elements, dicomTag.pixelRepresentation) !== 0
  )
    throw unsupportedOperation('DICOM WSI requires unsigned 8-bit interleaved color')
  const rows = integer(elements, dicomTag.rows),
    columns = integer(elements, dicomTag.columns)
  const width = integer(elements, tags.matrixColumns, 'UL'),
    height = integer(elements, tags.matrixRows, 'UL')
  const focalPlanes = integer(elements, tags.focalPlanes, 'UL')
  const numberOfFrames = decodeDicomIntegerString(
    required(elements, dicomTag.numberOfFrames, 'IS'),
    'Number of Frames',
  )
  if (!rows || !columns || !width || !height || !focalPlanes || numberOfFrames <= 0)
    throw invalidInput('Invalid DICOM WSI dimensions')
  const frameBytes = rows * columns * 3
  if (
    rows > limits.maxRows ||
    columns > limits.maxColumns ||
    frameBytes > limits.maxDecodedFrameBytes ||
    numberOfFrames > limits.maxFrames
  )
    throw limitExceeded('DICOM WSI tile dimensions or frame count exceed limits')
  const paths = opticalPaths(elements)
  const across = Math.ceil(width / columns),
    down = Math.ceil(height / rows)
  const framesPerPlane = across * down
  if (framesPerPlane * focalPlanes * paths.length !== numberOfFrames)
    throw invalidInput('DICOM WSI frame count disagrees with the total pixel matrix')
  const { pixelSpacingMm, ...spatial } = geometry(elements, focalPlanes)
  const metadata = {
    sopClassUid,
    sopInstanceUid,
    transferSyntaxUid: fileMeta.transferSyntaxUid,
    rows,
    columns,
    numberOfFrames,
    samplesPerPixel: 3,
    photometricInterpretation,
    pixelSpacingMm,
    bitsAllocated: 8,
    bitsStored: 8,
    highBit: 7,
    pixelRepresentation: 'unsigned',
    monochromeInverted: false,
    wsi: {
      dimensionOrganizationType: 'TILED_FULL',
      totalPixelMatrixColumns: width,
      totalPixelMatrixRows: height,
      totalPixelMatrixFocalPlanes: focalPlanes,
      opticalPaths: paths,
      ...spatial,
    },
  }
  return {
    metadata,
    rows,
    columns,
    width,
    height,
    across,
    focalPlanes,
    paths,
    framesPerPlane,
    frameBytes,
    numberOfFrames,
    jpeg,
  }
}
