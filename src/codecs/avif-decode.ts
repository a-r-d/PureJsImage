import { throwIfAborted, waitForPromise } from '../abort.ts'
import type {
  DecodeRequest,
  DecoderOptions,
  ImageAnimationDecoder,
  ImageDecoder,
  ImageMetadata,
} from '../codec.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import { gainMapHeadroomWeight } from '../gain-map-math.ts'
import { type ImageLimits, validateAnimationPixels, validateImageDimensions } from '../limits.ts'
import type { PixelBlock } from '../pixel.ts'
import type { AvifDecodeWorker } from '../runtime.ts'
import type { ImageSource } from '../source.ts'
import {
  type Av1Obu,
  type Av1SequenceHeader,
  av1ObuType,
  obuBelongsToOperatingPoint,
} from './av1.ts'
import { applyAv1FilmGrain } from './av1-film-grain.ts'
import {
  type Av1Frame,
  type Av1FrameHeader,
  inspectAv1FrameHeader,
  parseAv1AnimationFrame,
  parseAv1FrameObus,
} from './av1-frame.ts'
import { av1MotionBytesPerCell, av1MotionWorkingBytes } from './av1-inter.ts'
import {
  type Av1AnimationReference,
  type Av1DecodedFrame,
  type Av1DeferredRestoration,
  type Av1EarlyFilter,
  type Av1TileBands,
  av1AnimationContextBytes,
  av1ToRgbaRegion,
  decodeAv1FilteredRows,
  decodeRestrictedAv1Intra,
  decodeRestrictedAv1IntraRows,
  estimateAv1FilteredRowWorkingBytes,
  estimateRestrictedAv1RowWorkingBytes,
  estimateRestrictedAv1WorkingBytes,
  supportsAv1FilteredRows,
  supportsRestrictedAv1IntraRows,
} from './av1-intra.ts'
import { type Av1FilterPlane, createAv1RestorationBandFilter } from './av1-post-filter.ts'
import {
  type AvifAlphaAssociation,
  type AvifBitstreamInspection,
  type AvifCodedImageInspection,
  type AvifGainMapInspection,
  type AvifGainMapMetadata,
  type AvifGridDescription,
  type AvifItemLayout,
  childBoxes,
  describeAvifItems,
  inspectAvifInput,
  inspectAvifItems,
  isHdrTransfer,
  type NclxColor,
  nclxSrgbTransform,
  type PixelRegion,
  parseMeta,
  rationalValue,
  readAvifItems,
  readItemPayload,
} from './avif-metadata.ts'
import {
  type AvifPlayback,
  type AvifReferenceFrame,
  decodeAvifReference,
  readAvifTrackFrame,
} from './avif-track-decode.ts'
import {
  MAX_BOUNDED_AVIF_WORKING_BYTES,
  validateAvifFrameDimensions,
  validateAvifWorkingBytes,
} from './avif-validation.ts'
import {
  ColorManagedDecoder,
  ColorManagedDecoder16,
  createNclxHdrToneMap,
  linearToSrgb,
  type NclxHdrToneMap,
  nclxToLinear,
} from './icc.ts'
import { checkedAdd } from './isobmff.ts'

type BandFilter = ReturnType<typeof createAv1RestorationBandFilter>
export type AvifRestorationFilterFactory = (reference: () => BandFilter) => BandFilter

type PrepareAvifRestoration = (
  restoration: Av1DeferredRestoration,
  availableBytes: number,
) => Promise<AvifRestorationFilterFactory | undefined>

type PrepareAvifEarlyFilter = (
  frame: Av1Frame,
  availableBytes: number,
) => Promise<Av1EarlyFilter | undefined>

export type AvifPreparedTiles = Av1TileBands & {
  readonly filtered?: {
    readonly create: (
      aperture: PixelRegion,
      color: NclxColor | undefined,
      crop: typeof decodeRegion,
      render?: (frame: Av1DecodedFrame, region: PixelRegion) => Uint8Array,
    ) => ImageDecoder
    readonly workingBytes: number
  }
}

export type PrepareAvifTiles = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  availableBytes: number,
  filteredBudget: number,
) => Promise<AvifPreparedTiles | undefined>

const gainMapWeight = (metadata: AvifGainMapMetadata, hdrHeadroom = 0): number => {
  const base = rationalValue(metadata.baseHdrHeadroom)
  const alternate = rationalValue(metadata.alternateHdrHeadroom)
  return gainMapHeadroomWeight(base, alternate, 2 ** hdrHeadroom)
}

const validateHdrNclxMatrix = (color: NclxColor): void => {
  if (![0, 1, 5, 6, 9, 10, 12].includes(color.matrixCoefficients)) {
    throw unsupportedOperation(
      `HDR AVIF NCLX matrix coefficients ${color.matrixCoefficients} are not supported`,
    )
  }
  if (color.matrixCoefficients === 10 && color.primaries !== 9) {
    throw unsupportedOperation('HDR AVIF NCLX matrix coefficients 10 require color primaries 9')
  }
}

const nclxHdrToneMap = (color: NclxColor | undefined): NclxHdrToneMap | undefined => {
  if (!color || !isHdrTransfer(color.transferCharacteristics)) return undefined
  if (![1, 9, 12].includes(color.primaries)) {
    throw unsupportedOperation(`HDR AVIF NCLX color primaries ${color.primaries} are not supported`)
  }
  validateHdrNclxMatrix(color)
  const transfer = color.transferCharacteristics
  if (transfer !== 16 && transfer !== 18) return undefined
  return createNclxHdrToneMap(color.primaries, transfer)
}

const av1CicpIsAllUnspecified = (sequence: Av1SequenceHeader): boolean =>
  sequence.colorPrimaries === 2 &&
  sequence.transferCharacteristics === 2 &&
  sequence.matrixCoefficients === 2

const validateHdrCicpConsistency = (
  images: readonly AvifCodedImageInspection[],
  color: NclxColor,
): void => {
  for (const image of images) {
    const sequence = image.sequence
    if (av1CicpIsAllUnspecified(sequence)) continue
    if (
      sequence.colorPrimaries !== color.primaries ||
      sequence.transferCharacteristics !== color.transferCharacteristics ||
      sequence.matrixCoefficients !== color.matrixCoefficients ||
      sequence.fullRange !== color.fullRange
    ) {
      throw invalidInput('AVIF HDR container and AV1 color signaling do not match')
    }
  }
}

const validateSdrPixelDecode = (inspection: AvifBitstreamInspection): void => {
  const colorImages = inspection.codedImages.filter((image) => image.role === 'color')
  const hdrImages = colorImages.filter((image) =>
    isHdrTransfer(image.sequence.transferCharacteristics),
  )
  const color = inspection.nclx
  const containerHdr = isHdrTransfer(color?.transferCharacteristics ?? 0)
  const hdr = containerHdr || hdrImages.length !== 0
  if (color?.matrixCoefficients === 10 && color.transferCharacteristics !== 16) {
    throw unsupportedOperation(
      'AVIF NCLX matrix coefficients 10 are supported only with PQ transfer characteristics 16',
    )
  }
  if (containerHdr && color && color.matrixCoefficients !== 2) validateHdrNclxMatrix(color)
  if (hdr && color) {
    validateHdrCicpConsistency(colorImages, color)
  }
  const gainMapApplies =
    inspection.gainMap !== undefined && gainMapWeight(inspection.gainMap.metadata) !== 0
  if (hdr && gainMapApplies) {
    if (
      !inspection.gainMap ||
      isHdrTransfer(inspection.gainMap.alternateColor.transferCharacteristics)
    ) {
      throw unsupportedOperation('HDR AVIF gain-map alternate must use an SDR transfer')
    }
    return
  }
  if (hdr) {
    if (!color || !containerHdr) {
      throw unsupportedOperation('HDR AVIF pixel decode requires explicit HDR NCLX color signaling')
    }
    nclxHdrToneMap(color)
    return
  }
  if (
    color &&
    color.primaries !== 2 &&
    color.transferCharacteristics !== 2 &&
    color.primaries !== 1 &&
    !nclxSrgbTransform(color)
  ) {
    throw unsupportedOperation('AVIF NCLX color conversion is not supported')
  }
}

export const decodeRegion = (
  width: number,
  height: number,
  request: DecodeRequest,
): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } => {
  const x = request.x ?? 0
  const y = request.y ?? 0
  const outputWidth = request.width ?? width - x
  const outputHeight = request.height ?? height - y
  if (
    !Number.isSafeInteger(x) ||
    !Number.isSafeInteger(y) ||
    !Number.isSafeInteger(outputWidth) ||
    !Number.isSafeInteger(outputHeight) ||
    x < 0 ||
    y < 0 ||
    outputWidth < 1 ||
    outputHeight < 1 ||
    x + outputWidth > width ||
    y + outputHeight > height
  ) {
    throw invalidInput('AVIF decode region is invalid')
  }
  return { x, y, width: outputWidth, height: outputHeight }
}

const decodeScaleDenominator = (request: DecodeRequest): 1 | 2 | 4 | 8 => {
  const scale = request.scaleDenominator ?? 1
  if (scale !== 1 && scale !== 2 && scale !== 4 && scale !== 8) {
    throw invalidInput('AVIF decode scale denominator must be 1, 2, 4, or 8')
  }
  return scale
}

const scaledBandRange = (
  sourceY: number,
  outputHeight: number,
  scale: number,
  bandY: number,
  bandHeight: number,
): { readonly start: number; readonly end: number } => ({
  start: Math.max(0, Math.ceil((bandY - sourceY) / scale)),
  end: Math.min(outputHeight, Math.ceil((bandY + bandHeight - sourceY) / scale)),
})

export interface AvifAlphaFrame {
  readonly coded: AvifCodedImageInspection
  readonly frame: Av1DecodedFrame
}

// Keep the chroma interpolation halo between adjacent RGBA blocks. Restoration reads
// the original CDEF planes; each reader owns its scratch, including interleaved crops.
const restoredFrameRows = (
  frame: Av1DecodedFrame,
  restoration: Av1DeferredRestoration,
  region: PixelRegion,
  restoreBand = createAv1RestorationBandFilter(
    restoration.deblocked,
    restoration.cdef,
    restoration.header,
    restoration.state,
    32,
  ),
) => {
  const { cdef, state } = restoration
  const strip = (plane: Av1FilterPlane, shift: number): Av1FilterPlane => ({
    ...plane,
    data: new Uint8Array(plane.stride * Math.min(plane.height, 72 >> shift)),
  })
  const strips = [
    strip(cdef[0], 0),
    strip(cdef[1], state.chromaShiftY),
    strip(cdef[2], state.chromaShiftY),
  ] as const
  const left = Math.max(0, region.x - 2)
  const right = region.x + region.width + 2
  let origin = Math.max(0, Math.floor((region.y - 2) / 8) * 8)
  let nextBand = origin
  const regionEnd = 8 * Math.ceil(Math.min(frame.height, region.y + region.height + 2) / 8)
  return (y: number, height: number): Av1DecodedFrame => {
    const first = Math.max(0, Math.floor((y - 2) / 8) * 8)
    const end = Math.min(frame.height, y + height + 2)
    if (first !== origin) {
      for (const [index, plane] of strips.entries()) {
        const shift = index === 0 ? 0 : state.chromaShiftY
        plane.data.copyWithin(
          0,
          ((first - origin) >> shift) * plane.stride,
          ((nextBand - origin) >> shift) * plane.stride,
        )
      }
      origin = first
    }
    const band = (plane: Av1FilterPlane, shift: number, rows: number): Av1FilterPlane => {
      const offset = ((nextBand - origin) >> shift) * plane.stride
      return {
        ...plane,
        data: plane.data.subarray(offset, offset + (rows >> shift) * plane.stride),
      }
    }
    // End the lookahead on a restoration band boundary. The next RGBA block
    // can then restore a whole band instead of gathering two overlapping halos.
    const alignedEnd = Math.min(regionEnd, 32 * Math.ceil((end + 8) / 32) - 8)
    while (nextBand < alignedEnd) {
      // AV1 restoration stripes start at -8 and advance by 64 luma samples.
      // Splitting on the intervening 32-row boundary also respects every unit row.
      const rows = Math.min(alignedEnd - nextBand, 32 - ((nextBand + 8) % 32))
      restoreBand(
        nextBand,
        [
          band(strips[0], 0, rows),
          band(strips[1], state.chromaShiftY, rows),
          band(strips[2], state.chromaShiftY, rows),
        ],
        left,
        right,
        rows,
      )
      nextBand += rows
    }
    return {
      ...frame,
      yOrigin: origin,
      chromaYOrigin: origin >> state.chromaShiftY,
      y: strips[0].data,
      u: strips[1].data,
      v: strips[2].data,
    }
  }
}

type AvifPixelFormat = 'rgba8' | 'rgba16'
const pixelBytes = (format: AvifPixelFormat) => (format === 'rgba16' ? 8 : 4)

class AvifFrameDecoder implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly opaqueRgba8: boolean
  readonly pixelFormat: AvifPixelFormat
  readonly capabilities = Object.freeze({
    sequential: true,
    regionDecode: true,
    scaledDecode: false,
    progressive: false,
  })
  readonly #restoration: Av1DeferredRestoration | undefined
  readonly #alpha: AvifAlphaFrame | undefined
  readonly #coded: AvifCodedImageInspection
  readonly #color: NclxColor | undefined
  readonly #displayRegion: PixelRegion
  readonly #frame: Av1DecodedFrame
  readonly #premultipliedAlpha: boolean
  readonly #toneMap: NclxHdrToneMap | undefined

  constructor(
    coded: AvifCodedImageInspection,
    frame: Av1DecodedFrame,
    displayRegion: PixelRegion,
    color: NclxColor | undefined,
    alpha: AvifAlphaFrame | undefined,
    premultipliedAlpha: boolean,
    toneMap?: NclxHdrToneMap,
    restoration?: Av1DeferredRestoration,
    pixelFormat: AvifPixelFormat = 'rgba8',
  ) {
    this.pixelFormat = pixelFormat
    this.width = displayRegion.width
    this.height = displayRegion.height
    this.#restoration = restoration
    this.#coded = coded
    this.#frame = frame
    this.#displayRegion = displayRegion
    this.#color = color
    this.opaqueRgba8 = alpha === undefined && pixelFormat === 'rgba8'
    this.#alpha = alpha
    this.#premultipliedAlpha = premultipliedAlpha
    this.#toneMap = toneMap
    if (alpha) validateAlphaFrame(frame.width, frame.height, alpha)
  }

  async withRestoration(
    prepare: PrepareAvifRestoration,
    availableBytes: number,
  ): Promise<ImageDecoder> {
    const restoration = this.#restoration
    if (!restoration) return this
    const accelerate = await prepare(restoration, availableBytes)
    if (!accelerate) return this
    const { deblocked, cdef, header, state } = restoration
    const reference = () => createAv1RestorationBandFilter(deblocked, cdef, header, state, 32)
    const readRows: typeof restoredFrameRows = (frame, filters, region) =>
      restoredFrameRows(frame, filters, region, accelerate(reference))
    return { ...this, decode: (request) => this.decode(request, readRows) }
  }

  async *decode(
    request: DecodeRequest = {},
    readRestoredRows = restoredFrameRows,
  ): AsyncGenerator<PixelBlock> {
    const region = decodeRegion(this.width, this.height, request)
    const sourceX = this.#displayRegion.x + region.x
    const rowsPerBlock = 32
    const firstY = this.#displayRegion.y + region.y
    const readRows = this.#restoration
      ? readRestoredRows(this.#frame, this.#restoration, {
          x: sourceX,
          y: firstY,
          width: region.width,
          height: region.height,
        })
      : undefined
    const stride = region.width * pixelBytes(this.pixelFormat)
    let reusable: Uint8Array | undefined
    for (let rowStart = 0; rowStart < region.height; rowStart += rowsPerBlock) {
      const blockHeight = Math.min(rowsPerBlock, region.height - rowStart)
      const sourceY = this.#displayRegion.y + region.y + rowStart
      throwIfAborted(request.signal)
      const bytes = stride * blockHeight
      const band = reusable && reusable.length !== bytes ? reusable.subarray(0, bytes) : reusable
      const data = av1ToRgbaRegion(
        this.#coded.sequence,
        readRows?.(sourceY, blockHeight) ?? this.#frame,
        { x: sourceX, y: sourceY, width: region.width, height: blockHeight },
        this.#color,
        1,
        this.#toneMap,
        band ? { data: band, offset: 0, stride } : undefined,
        this.pixelFormat,
      )
      if (this.#alpha) {
        const merge = this.pixelFormat === 'rgba16' ? applyAlpha16Region : applyAlphaRegion
        merge(
          data,
          { x: sourceX, y: sourceY, width: region.width, height: blockHeight },
          this.#alpha,
          this.#premultipliedAlpha,
        )
      }
      // A consumer may retain a block after advancing the iterator. Only
      // recycle its storage when it explicitly releases it before advancing.
      let released = false
      yield {
        x: 0,
        y: rowStart,
        width: region.width,
        height: blockHeight,
        stride,
        format: this.pixelFormat,
        data,
        release: () => {
          released = true
        },
      }
      reusable = released ? data : undefined
    }
  }
}

interface Av1FrameUnit {
  readonly obus: readonly Av1Obu[]
  readonly spatialId: number
  readonly temporalId: number
  readonly temporalUnit: number
}

const av1FrameUnits = (obus: readonly Av1Obu[]): readonly Av1FrameUnit[] => {
  const units: Av1FrameUnit[] = []
  let splitFrame: Av1Obu[] | undefined
  let temporalUnit = 0
  const commitSplitFrame = (): void => {
    if (!splitFrame) return
    const header = splitFrame[0]
    if (!header) throw invalidInput('AV1 split frame has no frame header')
    units.push({
      temporalUnit,
      obus: splitFrame,
      spatialId: header.spatialId,
      temporalId: header.temporalId,
    })
    splitFrame = undefined
  }
  for (const obu of obus) {
    if (obu.type === av1ObuType.frame) {
      commitSplitFrame()
      units.push({
        temporalUnit,
        obus: [obu],
        spatialId: obu.spatialId,
        temporalId: obu.temporalId,
      })
    } else if (obu.type === av1ObuType.frameHeader) {
      commitSplitFrame()
      splitFrame = [obu]
    } else if (obu.type === av1ObuType.tileGroup) {
      const header = splitFrame?.[0]
      if (!splitFrame || !header) {
        throw invalidInput('AV1 tile-group OBU has no preceding frame header')
      }
      if (obu.spatialId !== header.spatialId || obu.temporalId !== header.temporalId) {
        throw invalidInput('AV1 tile-group OBU does not match its frame-header layer')
      }
      splitFrame.push(obu)
    } else if (obu.type === av1ObuType.temporalDelimiter) {
      commitSplitFrame()
      temporalUnit++
    }
  }
  commitSplitFrame()
  return units
}

const validateLayerIndexing = (
  coded: AvifCodedImageInspection,
  units: readonly Av1FrameUnit[],
): void => {
  if (!coded.layerSizes) return
  // Early layered AVIFs wrote cumulative end offsets instead of lengths.
  // Accept that layout only if every internal boundary is exactly between
  // two complete frame OBUs. Neither interpretation changes the OBU ranges.
  if (
    coded.layerSizes.length + 1 === units.length &&
    coded.layerSizes.every((offset, index) => {
      const last = units[index]?.obus.at(-1)
      const next = units[index + 1]?.obus[0]
      return last && last.offset + last.totalBytes === offset && next?.offset === offset
    })
  )
    return
  const boundaries: number[] = []
  let end = 0
  for (const size of coded.layerSizes) {
    end = checkedAdd(end, size, `AVIF item ${coded.itemId} a1lx layer sizes overflow`)
    boundaries.push(end)
  }
  boundaries.push(coded.payloadBytes)
  let start = 0
  for (const boundary of boundaries) {
    const layerUnits = units.filter((unit) => {
      const first = unit.obus[0]
      const last = unit.obus[unit.obus.length - 1]
      if (!first || !last) return false
      return first.offset >= start && last.offset + last.totalBytes <= boundary
    })
    if (layerUnits.length !== 1) {
      throw invalidInput(`AVIF item ${coded.itemId} a1lx range does not contain one complete frame`)
    }
    start = boundary
  }
  if (boundaries.length !== units.length) {
    throw invalidInput(`AVIF item ${coded.itemId} a1lx layer count does not match its AV1 frames`)
  }
}

interface AvifStillFrame extends Av1Frame {
  readonly lowerLayers?: readonly Av1Frame[]
}

const parseStillFrame = (coded: AvifCodedImageInspection, limits: ImageLimits): AvifStillFrame => {
  validateImageDimensions(coded.width, coded.height, 1, limits)
  const operatingPointIndex = coded.operatingPointIndex ?? 0
  const operatingPoint = coded.sequence.operatingPoints[operatingPointIndex]
  if (!operatingPoint) {
    throw invalidInput(`AVIF item ${coded.itemId} selects a missing AV1 operating point`)
  }
  const units = av1FrameUnits(coded.obus)
  if (units.length === 0) {
    throw unsupportedOperation(
      'AVIF decode requires one complete AV1 frame OBU or one frame-header OBU followed by tile groups',
    )
  }
  validateLayerIndexing(coded, units)
  const eligible = units.filter((unit) => obuBelongsToOperatingPoint(unit, operatingPoint.idc))
  if (eligible.length === 0) {
    throw invalidInput(`AVIF item ${coded.itemId} has no frame in its selected operating point`)
  }
  const selectedSpatialId =
    coded.layerSelector === undefined || coded.layerSelector === 0xffff
      ? eligible.reduce((highest, unit) => Math.max(highest, unit.spatialId), 0)
      : coded.layerSelector
  const selected = eligible.findLast((unit) => unit.spatialId === selectedSpatialId)
  if (!selected) {
    throw invalidInput(
      `AVIF item ${coded.itemId} has no output frame for selected spatial layer ${selectedSpatialId}`,
    )
  }
  const frameHeaderObu = selected.obus.find(
    (obu) => obu.type === av1ObuType.frame || obu.type === av1ObuType.frameHeader,
  )
  if (!frameHeaderObu) {
    throw invalidInput(`AVIF item ${coded.itemId} selected frame has no frame header`)
  }
  const frameHeader = inspectAv1FrameHeader(coded.sequence, frameHeaderObu.payload)
  if (frameHeader.kind === 'show-existing') {
    throw unsupportedOperation('AV1 show-existing-frame decode is not supported')
  }
  if (frameHeader.kind === 'switch' || (frameHeader.kind === 'inter' && !selectedSpatialId))
    throw unsupportedOperation(`AV1 ${frameHeader.kind} frame decode is not supported`)
  if (frameHeader.kind !== 'inter') {
    const frame = parseAv1FrameObus(coded.sequence, selected.obus)
    validateAvifFrameDimensions(coded, frame)
    return frame
  }

  // Decode just the selected operating point's prefix. Parse every required
  // header and validate its geometry before allocating any reference planes.
  const slots: (Av1FrameHeader | undefined)[] = []
  const lowerLayers: Av1Frame[] = []
  let previous = -1
  for (const unit of eligible) {
    if (
      unit.temporalUnit !== selected.temporalUnit ||
      unit.temporalId !== selected.temporalId ||
      unit.spatialId <= previous
    )
      throw invalidInput('AVIF spatial layers must be in increasing order within one temporal unit')
    const frame = parseAv1AnimationFrame(coded.sequence, unit.obus, slots)
    if ('showExisting' in frame || !frame.header.showFrame)
      throw unsupportedOperation('AVIF spatial layers require shown AV1 frames')
    const { header } = frame
    validateImageDimensions(header.upscaledWidth, header.frameHeight, 1, limits)
    if (unit === selected) {
      validateAvifFrameDimensions(coded, frame)
      return { ...frame, lowerLayers }
    }
    for (let slot = 0; slot < 8; slot++) {
      if (header.invalidSlots & (1 << slot)) slots[slot] = undefined
      if (header.refreshFrameFlags & (1 << slot)) slots[slot] = header
    }
    lowerLayers.push(frame)
    previous = unit.spatialId
  }
  throw invalidInput('Missing selected AVIF spatial layer')
}

// Gain-map cells and acceleration hooks decode one independent image.
export const parseCodedImageFrame = (
  coded: AvifCodedImageInspection,
  limits: ImageLimits,
): Av1Frame => {
  const frame = parseStillFrame(coded, limits)
  if (frame.lowerLayers)
    throw unsupportedOperation('This AVIF operation requires independent spatial layers')
  return frame
}

const decodeStillFrame = (
  coded: AvifCodedImageInspection,
  frame: AvifStillFrame,
  occupied: number,
  outputBytesPerPixel: number,
): Av1DecodedFrame => {
  if (frame.lowerLayers) {
    const slots: (Av1AnimationReference | undefined)[] = []
    for (const lower of frame.lowerLayers)
      decodeAvifReference(coded.sequence, lower, slots, occupied, 0)
    const { decoded } = decodeAvifReference(
      coded.sequence,
      frame,
      slots,
      occupied,
      outputBytesPerPixel,
    )
    // The selected layer is the last display and its slots will not be reused.
    if (frame.header.filmGrain) applyAv1FilmGrain(coded.sequence, decoded, frame.header.filmGrain)
    return decoded
  }
  validateAvifWorkingBytes(
    occupied + estimateRestrictedAv1WorkingBytes(coded.sequence, frame, false, outputBytesPerPixel),
  )
  return decodeRestrictedAv1Intra(coded.sequence, frame)
}

const decodeCodedImage = (coded: AvifCodedImageInspection, limits: ImageLimits): Av1DecodedFrame =>
  decodeStillFrame(coded, parseStillFrame(coded, limits), 0, 0)

class AvifRowDecoder implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat: AvifPixelFormat
  readonly capabilities: ImageDecoder['capabilities']
  readonly #coded: AvifCodedImageInspection
  readonly #color: NclxColor | undefined
  readonly #displayRegion: PixelRegion
  readonly #tileBands: Av1TileBands | undefined
  readonly #frame: Av1Frame
  readonly #toneMap: NclxHdrToneMap | undefined

  constructor(
    coded: AvifCodedImageInspection,
    frame: Av1Frame,
    displayRegion: PixelRegion,
    color: NclxColor | undefined,
    toneMap?: NclxHdrToneMap,
    tileBands?: Av1TileBands,
    pixelFormat: AvifPixelFormat = 'rgba8',
  ) {
    this.pixelFormat = pixelFormat
    const scaledDecode =
      pixelFormat === 'rgba8' &&
      displayRegion.x === 0 &&
      displayRegion.y === 0 &&
      displayRegion.width === frame.header.upscaledWidth &&
      displayRegion.height === frame.header.frameHeight
    this.capabilities = Object.freeze({
      sequential: true,
      regionDecode: false,
      scaledDecode,
      progressive: false,
    })
    this.width = displayRegion.width
    this.height = displayRegion.height
    this.#coded = coded
    this.#frame = frame
    this.#tileBands = tileBands
    this.#displayRegion = displayRegion
    this.#color = color
    this.#toneMap = toneMap
  }

  async *decode(request: DecodeRequest = {}): AsyncGenerator<PixelBlock> {
    const scale = decodeScaleDenominator(request)
    if (scale !== 1 && !this.capabilities.scaledDecode) {
      throw unsupportedOperation('Scaled AVIF decode requires a full coded image aperture')
    }
    const scaledWidth = Math.ceil(this.width / scale)
    const scaledHeight = Math.ceil(this.height / scale)
    const region = decodeRegion(scaledWidth, scaledHeight, request)
    const sourceX = this.#displayRegion.x + region.x * scale
    const sourceY = this.#displayRegion.y + region.y * scale
    for (const band of decodeRestrictedAv1IntraRows(
      this.#coded.sequence,
      this.#frame,
      this.#tileBands,
    )) {
      const range = scaledBandRange(sourceY, region.height, scale, band.y, band.height)
      for (let outputY = range.start; outputY < range.end; outputY += 32) {
        const blockHeight = Math.min(32, range.end - outputY)
        yield {
          x: 0,
          y: outputY,
          width: region.width,
          height: blockHeight,
          stride: region.width * pixelBytes(this.pixelFormat),
          format: this.pixelFormat,
          data: av1ToRgbaRegion(
            this.#coded.sequence,
            band.frame,
            {
              x: sourceX,
              y: sourceY + outputY * scale,
              width: region.width,
              height: blockHeight,
            },
            this.#color,
            scale,
            this.#toneMap,
            undefined,
            this.pixelFormat,
          ),
        }
      }
    }
  }
}

const unpremultiplyRgba = (pixels: Uint8Array): void => {
  for (let offset = 0; offset < pixels.byteLength; offset += 4) {
    const alpha = pixels[offset + 3] ?? 0
    if (alpha === 255) continue
    if (alpha === 0) {
      pixels[offset] = 0
      pixels[offset + 1] = 0
      pixels[offset + 2] = 0
      continue
    }
    pixels[offset] = Math.min(255, Math.round(((pixels[offset] ?? 0) * 255) / alpha))
    pixels[offset + 1] = Math.min(255, Math.round(((pixels[offset + 1] ?? 0) * 255) / alpha))
    pixels[offset + 2] = Math.min(255, Math.round(((pixels[offset + 2] ?? 0) * 255) / alpha))
  }
}

export const validateAlphaCoding = (
  width: number,
  height: number,
  alpha: AvifCodedImageInspection,
): void => {
  if (!alpha.sequence.monochrome || alpha.sequence.chromaSubsampling !== '400') {
    throw unsupportedOperation('AVIF alpha must use a monochrome AV1 sequence')
  }
  if (alpha.width !== width || alpha.height !== height) {
    throw invalidInput('AVIF alpha dimensions do not align with the color item')
  }
}

const validateAlphaFrame = (width: number, height: number, alpha: AvifAlphaFrame): void => {
  validateAlphaCoding(width, height, alpha.coded)
  if (alpha.frame.width !== alpha.coded.width || alpha.frame.height !== alpha.coded.height) {
    throw invalidInput('AVIF alpha frame dimensions do not match its coded item')
  }
}

export const applyAlphaRegion = (
  pixels: Uint8Array,
  region: PixelRegion,
  alpha: AvifAlphaFrame,
  premultiplied: boolean,
  scaleDenominator: 1 | 2 | 4 | 8 = 1,
): void => {
  writeAlphaSamples(pixels, region, alpha, scaleDenominator, 0, region.width * 4)
  if (premultiplied) unpremultiplyRgba(pixels)
}

// The three AV1 depths, two ranges and two output depths together use
// at most 42 KiB. Each entry preserves the rounded integer range expansion.
const alphaTables = new Map<number, Uint16Array>()
const alphaCoverage = (
  { bitDepth, fullRange }: Av1SequenceHeader,
  maximum: 255 | 65535,
): Uint16Array => {
  const key = bitDepth * 4 + Number(fullRange) * 2 + Number(maximum === 65535)
  const cached = alphaTables.get(key)
  if (cached) return cached
  const scale = 1 << (bitDepth - 8)
  const bias = fullRange ? 0 : 16 * scale
  const range = fullRange ? (1 << bitDepth) - 1 : 219 * scale
  const table = new Uint16Array(1 << bitDepth)
  for (let i = 0; i < table.length; i++) {
    table[i] = Math.max(0, Math.min(maximum, Math.round(((i - bias) * maximum) / range)))
  }
  alphaTables.set(key, table)
  return table
}

const applyAlpha16Region = (
  pixels: Uint8Array,
  region: PixelRegion,
  alpha: { coded: Pick<AvifCodedImageInspection, 'sequence'>; frame: Av1DecodedFrame },
  premultiplied: boolean,
  scaleDenominator: 1 | 2 | 4 | 8 = 1,
  offset = 0,
  stride = region.width * 8,
): void => {
  if (scaleDenominator !== 1)
    throw unsupportedOperation('16-bit AVIF alpha requires unscaled samples')
  const table = alphaCoverage(alpha.coded.sequence, 65535)
  const { y, yOrigin = 0, yStride } = alpha.frame
  const words = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength)
  for (let row = 0; row < region.height; row++) {
    let target = offset + row * stride
    let source = (region.y + row - yOrigin) * yStride + region.x
    for (let x = 0; x < region.width; x++, target += 8) {
      const coverage = table[y[source++] ?? 0] ?? 0
      words.setUint16(target + 6, coverage)
      if (!premultiplied || coverage === 65535) continue
      const factor = coverage === 0 ? 0 : 65535 / coverage
      for (let c = target; c < target + 6; c += 2) {
        words.setUint16(c, Math.min(65535, Math.round(words.getUint16(c) * factor)))
      }
    }
  }
}

const writeAlphaSamples = (
  pixels: Uint8Array,
  region: PixelRegion,
  alpha: { coded: Pick<AvifCodedImageInspection, 'sequence'>; frame: Av1DecodedFrame },
  scaleDenominator: 1 | 2 | 4 | 8,
  offset: number,
  stride: number,
): void => {
  const { y, yStride, yOrigin = 0, height } = alpha.frame
  const table = alphaCoverage(alpha.coded.sequence, 255)
  for (let localY = 0; localY < region.height; localY++) {
    const sourceY = region.y + localY * scaleDenominator
    let target = offset + localY * stride + 3
    if (scaleDenominator === 1) {
      let source = (sourceY - yOrigin) * yStride + region.x
      for (let x = 0; x < region.width; x++, target += 4) {
        pixels[target] = table[y[source++] ?? 0] ?? 0
      }
      continue
    }
    for (let x = 0; x < region.width; x++, target += 4) {
      const sourceX = region.x + x * scaleDenominator
      let sum = 0
      for (let dy = 0; dy < scaleDenominator; dy++) {
        const row = (Math.min(height - 1, sourceY + dy) - yOrigin) * yStride
        for (let dx = 0; dx < scaleDenominator; dx++) {
          sum += y[row + Math.min(alpha.frame.width - 1, sourceX + dx)] ?? 0
        }
      }
      pixels[target] = table[Math.round(sum / (scaleDenominator * scaleDenominator))] ?? 0
    }
  }
}

export interface AvifAlphaBands {
  readonly color: Av1TileBands
  readonly alpha: Av1TileBands
  readonly merge: typeof applyAlphaRegion
}

export class AvifAlphaRowDecoder implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat: AvifPixelFormat
  readonly capabilities: ImageDecoder['capabilities']
  readonly #alphaCoded: AvifCodedImageInspection
  readonly #alphaFrame: Av1Frame
  readonly #coded: AvifCodedImageInspection
  readonly #color: NclxColor | undefined
  readonly #displayRegion: PixelRegion
  readonly #frame: Av1Frame
  readonly #premultipliedAlpha: boolean
  readonly #toneMap: NclxHdrToneMap | undefined

  readonly #native: AvifAlphaBands | undefined

  constructor(
    coded: AvifCodedImageInspection,
    frame: Av1Frame,
    displayRegion: PixelRegion,
    color: NclxColor | undefined,
    alphaCoded: AvifCodedImageInspection,
    alphaFrame: Av1Frame,
    premultipliedAlpha: boolean,
    toneMap?: NclxHdrToneMap,
    native?: AvifAlphaBands,
    pixelFormat: AvifPixelFormat = 'rgba8',
  ) {
    this.pixelFormat = pixelFormat
    const scaledDecode =
      pixelFormat === 'rgba8' &&
      displayRegion.x === 0 &&
      displayRegion.y === 0 &&
      displayRegion.width === frame.header.frameWidth &&
      displayRegion.height === frame.header.frameHeight
    this.capabilities = Object.freeze({
      sequential: true,
      regionDecode: false,
      scaledDecode,
      progressive: false,
    })
    this.width = displayRegion.width
    this.height = displayRegion.height
    this.#coded = coded
    this.#frame = frame
    this.#displayRegion = displayRegion
    this.#color = color
    this.#alphaCoded = alphaCoded
    this.#alphaFrame = alphaFrame
    this.#premultipliedAlpha = premultipliedAlpha
    this.#toneMap = toneMap
    this.#native = native
  }

  async *decode(request: DecodeRequest = {}): AsyncGenerator<PixelBlock> {
    const scale = decodeScaleDenominator(request)
    const scaledWidth = Math.ceil(this.width / scale)
    const scaledHeight = Math.ceil(this.height / scale)
    if (scale !== 1 && !this.capabilities.scaledDecode) {
      throw unsupportedOperation('Scaled AVIF decode requires a full coded image aperture')
    }
    const region = decodeRegion(scaledWidth, scaledHeight, request)
    const sourceX = this.#displayRegion.x + region.x * scale
    const sourceY = this.#displayRegion.y + region.y * scale
    const alphaBands = decodeRestrictedAv1IntraRows(
      this.#alphaCoded.sequence,
      this.#alphaFrame,
      this.#native?.alpha,
    )[Symbol.iterator]()
    let alphaBand = alphaBands.next()
    for (const colorBand of decodeRestrictedAv1IntraRows(
      this.#coded.sequence,
      this.#frame,
      this.#native?.color,
    )) {
      const range = scaledBandRange(sourceY, region.height, scale, colorBand.y, colorBand.height)
      for (let outputY = range.start; outputY < range.end; outputY += 32) {
        const blockHeight = Math.min(32, range.end - outputY)
        const blockSourceY = sourceY + outputY * scale
        const blockSourceEndY = blockSourceY + (blockHeight - 1) * scale
        while (!alphaBand.done && blockSourceY >= alphaBand.value.y + alphaBand.value.height) {
          alphaBand = alphaBands.next()
        }
        if (
          alphaBand.done ||
          blockSourceY < alphaBand.value.y ||
          blockSourceEndY >= alphaBand.value.y + alphaBand.value.height
        ) {
          throw invalidInput('AVIF alpha row bands do not align with the color item')
        }
        const data = av1ToRgbaRegion(
          this.#coded.sequence,
          colorBand.frame,
          {
            x: sourceX,
            y: blockSourceY,
            width: region.width,
            height: blockHeight,
          },
          this.#color,
          scale,
          this.#toneMap,
          undefined,
          this.pixelFormat,
        )
        const merge =
          this.pixelFormat === 'rgba16'
            ? applyAlpha16Region
            : (this.#native?.merge ?? applyAlphaRegion)
        merge(
          data,
          { x: sourceX, y: blockSourceY, width: region.width, height: blockHeight },
          { coded: this.#alphaCoded, frame: alphaBand.value.frame },
          this.#premultipliedAlpha,
          scale,
        )
        yield {
          x: 0,
          y: outputY,
          width: region.width,
          height: blockHeight,
          stride: region.width * pixelBytes(this.pixelFormat),
          format: this.pixelFormat,
          data,
        }
      }
    }
  }
}
// A crop can start or end exactly on a cell boundary. Centered 4:2:0
// interpolation needs one chroma sample on the far side, including the
// diagonal at a corner. Keep two 32-line strips while exchanging those
// samples, so the previous cell row can be discarded before reading the next.
// A 16-bit 4:2:2 strip with alpha needs at most six bytes per luma pixel.
export const gridStripBytes = (width: number, chroma: Av1SequenceHeader['chromaSubsampling']) =>
  chroma === '420' || chroma === '422' ? 2 * (width + 4) * 32 * 6 : 0

export const createGridStrips = (
  grid: AvifGridDescription,
  cellWidth: number,
  cellHeight: number,
  crop: PixelRegion,
  chroma: Av1SequenceHeader['chromaSubsampling'],
  color: NclxColor | undefined,
  premultiplied: boolean,
  pixelFormat: AvifPixelFormat = 'rgba8',
  toneMap?: NclxHdrToneMap,
) => {
  if (chroma !== '420' && chroma !== '422') return undefined
  const sy = chroma === '420' ? 1 : 0
  if ((grid.columns > 1 && cellWidth % 2) || (sy && grid.rows > 1 && cellHeight % 2))
    throw invalidInput('AVIF grid cells must align with the chroma sample grid')
  const right = crop.x + crop.width
  const bottom = crop.y + crop.height
  // Interior crops can use direct conversion, including native WASM RGBA.
  const interior = (start: number, end: number, step: number, extent: number) =>
    end < extent && Math.floor(Math.max(0, start - 1) / step) === Math.floor(end / step)
  if (
    interior(crop.x, right, cellWidth, grid.width) &&
    (!sy || interior(crop.y, bottom, cellHeight, grid.height))
  )
    return undefined
  // Horizontal bounds are even so that the packed samples retain their phase.
  const left = Math.max(0, (crop.x - 1) & ~1)
  const width = Math.min(grid.width, (right + 2) & ~1) - left
  const top = sy && crop.y && crop.y % cellHeight === 0 ? crop.y - 1 : crop.y
  const extra = sy && bottom < grid.height && bottom % cellHeight === 0 ? 1 : 0
  const cw = Math.ceil(width / 2)
  const ch = Math.ceil(grid.height / (1 << sy))
  const allocate = (sequence: Av1SequenceHeader) => {
    const Samples = sequence.bitDepth === 8 ? Uint8Array : Uint16Array
    const size = cw * (sy ? 18 : 32)
    const parts: { sequence: Av1SequenceHeader; x: number; width: number }[] = []
    return {
      y: new Samples(width * 32),
      u: new Samples(size),
      v: new Samples(size),
      alpha: new Uint16Array(0),
      parts,
      start: 0,
      end: 0,
      uvStart: 0,
      sequence,
    }
  }
  type Strip = ReturnType<typeof allocate>
  let current: Strip | undefined
  let pending: Strip | undefined
  const pool: Strip[] = []
  const render = (strip: Strip): PixelBlock => {
    const { start, end, uvStart, sequence, y, u, v } = strip
    const height = end - start
    const frame = {
      width,
      height: grid.height,
      y,
      u,
      v,
      yStride: width,
      yOrigin: start,
      chromaWidth: cw,
      chromaHeight: ch,
      chromaStride: cw,
      chromaYOrigin: uvStart,
    }
    const x = crop.x - left
    const data = av1ToRgbaRegion(
      sequence,
      frame,
      { x, y: start, width: crop.width, height },
      color,
      1,
      toneMap,
      undefined,
      pixelFormat,
    )
    const bytes = pixelBytes(pixelFormat)
    const stride = crop.width * bytes
    if (strip.parts.length) {
      const alphaFrame = { ...frame, y: strip.alpha }
      for (const part of strip.parts) {
        const alpha = { coded: part, frame: alphaFrame }
        const area = { x: part.x, y: start, width: part.width, height }
        const offset = (part.x - x) * bytes
        if (pixelFormat === 'rgba16')
          applyAlpha16Region(data, area, alpha, premultiplied, 1, offset, stride)
        else writeAlphaSamples(data, area, alpha, 1, offset, stride)
      }
      if (premultiplied && pixelFormat === 'rgba8') unpremultiplyRgba(data)
    }
    return { x: 0, y: start - crop.y, width: crop.width, height, stride, format: pixelFormat, data }
  }
  return {
    region: { x: left, y: top, width, height: bottom + extra - top },
    add(
      column: number,
      row: number,
      frame: Av1DecodedFrame,
      area: PixelRegion,
      sequence: Av1SequenceHeader,
      alpha = false,
    ) {
      const x = column * cellWidth + area.x
      const y = row * cellHeight + area.y
      if (!current) {
        current = pool.pop() ?? allocate(sequence)
        current.parts.length = 0
        current.start = y
        current.end = y + area.height
        current.uvStart = Math.max(0, (y - sy) >> sy)
      }
      const strip = current
      if (
        !alpha &&
        (sequence.chromaSubsampling !== chroma || sequence.bitDepth !== strip.sequence.bitDepth)
      )
        throw invalidInput('AVIF grid cells must use matching pixel formats')
      const start = Math.max(x, crop.x)
      const end = Math.min(x + area.width, crop.x + crop.width)
      if (start < end && y >= crop.y && y < bottom) {
        if (alpha) {
          if (!strip.alpha.length) strip.alpha = new Uint16Array(width * 32)
          strip.parts.push({ sequence, x: start - left, width: end - start })
        }
        const target = alpha ? strip.alpha : strip.y
        let source = (area.y - (frame.yOrigin ?? 0)) * frame.yStride + area.x + start - x
        for (let r = 0; r < area.height; r++, source += frame.yStride)
          target.set(frame.y.subarray(source, source + end - start), r * width + start - left)
      }
      if (alpha) return
      const uvTop = (row * cellHeight) >> sy
      const uvEnd = Math.min(ch, (strip.end + 2 * sy) >> sy, uvTop + frame.chromaHeight)
      const count = Math.ceil(area.width / 2)
      for (let uv = Math.max(strip.uvStart, uvTop); uv < uvEnd; uv++) {
        const source =
          (uv - uvTop - (frame.chromaYOrigin ?? 0)) * frame.chromaStride + (area.x >> 1)
        const dest = (uv - strip.uvStart) * cw + ((x - left) >> 1)
        strip.u.set(frame.u.subarray(source, source + count), dest)
        strip.v.set(frame.v.subarray(source, source + count), dest)
      }
    },
    *finish() {
      const strip = current
      if (!strip) throw invalidInput('Missing AVIF grid samples')
      current = undefined
      if (pending) {
        // Exchange the last chroma row above the seam and the first below.
        // A one-line neighbor outside the crop contributes only chroma.
        const last = ((strip.start >> 1) - pending.uvStart) * cw
        for (const plane of ['u', 'v'] as const) {
          strip[plane].set(pending[plane].subarray(last - cw, last))
          pending[plane].set(strip[plane].subarray(cw, 2 * cw), last)
        }
        if (pending.start >= crop.y) yield render(pending)
        pool.push(pending)
        pending = undefined
      }
      if (sy && strip.end < grid.height && strip.end % cellHeight === 0) pending = strip
      else {
        if (strip.start < bottom) yield render(strip)
        pool.push(strip)
      }
    },
  }
}

interface AvifGridDecoderSource {
  readonly pixelFormat?: AvifPixelFormat
  readonly alphaAssociations: readonly AvifAlphaAssociation[]
  readonly codedImages: readonly AvifCodedImageInspection[]
  readonly color: NclxColor | undefined
  readonly mirroring: number
  readonly displayRegion: PixelRegion
  readonly grid: AvifGridDescription
  readonly itemIds: readonly number[]
  readonly rotation: number
  readonly premultipliedAlpha: boolean
  readonly toneMap?: NclxHdrToneMap
}

export interface AvifGridCells {
  readonly grid: AvifGridDescription
  readonly columns: number
  readonly colors: readonly AvifCodedImageInspection[]
  readonly alphas: readonly (AvifCodedImageInspection | undefined)[]
  readonly displayRegion: PixelRegion
  readonly nclx: NclxColor | undefined
  readonly premultipliedAlpha: boolean
}

type PrepareAvifGrid = (
  cells: AvifGridCells,
  limits: ImageLimits,
) => Promise<AvifDecoderWorkingSet | undefined>

// Only the reconstructed planes of each completed cell survive to the next
// decode. Round up to the AV1 reconstruction alignment, including for superres.
const gridCellBytes = (sequence: Av1SequenceHeader, width: number, height: number): number => {
  const luma = Math.ceil(width / 8) * Math.ceil(height / 8) * 64
  const chroma = sequence.chromaSubsampling
  const samples = sequence.monochrome ? 1 : chroma === '444' ? 3 : chroma === '422' ? 2 : 1.5
  return luma * samples * (sequence.bitDepth === 8 ? 1 : 2)
}

const gridTiles = <
  T extends Pick<
    AvifCodedImageInspection,
    'height' | 'width' | 'role' | 'rotation' | 'mirroring' | 'itemId'
  >,
>(
  source: Pick<
    AvifGridDecoderSource,
    'grid' | 'itemIds' | 'alphaAssociations' | 'rotation' | 'mirroring'
  >,
  images: ReadonlyMap<number, T>,
) => {
  const grid = source.grid
  if (source.itemIds.length !== grid.rows * grid.columns) {
    throw invalidInput('AVIF grid item count does not match its dimensions')
  }
  const alphaIds = new Map(
    source.alphaAssociations.map((pair) => [pair.colorItemId, pair.alphaItemId]),
  )
  const tiles = source.itemIds.map((itemId) => {
    const coded = images.get(itemId)
    if (!coded) throw invalidInput(`AVIF grid tile ${itemId} is not coded`)
    if (coded.rotation !== source.rotation || coded.mirroring !== source.mirroring) {
      throw unsupportedOperation(
        'Phase B2 does not support independently transformed AVIF grid tiles',
      )
    }
    return coded
  })
  const alphaTiles = source.itemIds.map((colorItemId) => {
    const id = alphaIds.get(colorItemId)
    if (id === undefined) return undefined
    const alpha = images.get(id)
    if (alpha?.role !== 'alpha') throw invalidInput(`AVIF grid alpha tile ${id} is not coded`)
    return alpha
  })
  const first = tiles[0]
  if (!first) throw invalidInput('AVIF grid has no coded tiles')
  for (const tile of tiles) {
    if (tile.width !== first.width || tile.height !== first.height) {
      throw invalidInput('AVIF grid tiles have inconsistent dimensions')
    }
  }
  for (let index = 0; index < tiles.length; index += 1) {
    const alpha = alphaTiles[index]
    if (alpha && (alpha.width !== first.width || alpha.height !== first.height))
      throw invalidInput('AVIF alpha dimensions do not align with the color item')
  }
  if (
    grid.width <= (grid.columns - 1) * first.width ||
    grid.width > grid.columns * first.width ||
    grid.height <= (grid.rows - 1) * first.height ||
    grid.height > grid.rows * first.height
  ) {
    throw invalidInput('AVIF grid output dimensions do not match its tile geometry')
  }
  return { tiles, alphaTiles, first }
}

const emptyGridPixels = new Uint8Array(0)

class AvifGridDecoder implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat: AvifPixelFormat
  readonly capabilities = Object.freeze({
    sequential: true,
    regionDecode: true,
    scaledDecode: false,
    progressive: false,
  })
  readonly estimatedWorkingBytes: number
  readonly workerBytes: number
  readonly #alphaTiles: readonly (AvifCodedImageInspection | undefined)[]
  readonly #color: NclxColor | undefined
  readonly #displayRegion: PixelRegion
  readonly #grid: NonNullable<AvifBitstreamInspection['grid']>
  readonly #limits: ImageLimits
  readonly #premultipliedAlpha: boolean
  readonly #tileHeight: number
  readonly #tiles: readonly AvifCodedImageInspection[]
  readonly #tileWidth: number
  readonly #toneMap: NclxHdrToneMap | undefined

  constructor(source: AvifGridDecoderSource, limits: ImageLimits) {
    const grid = source.grid
    this.pixelFormat = source.pixelFormat ?? 'rgba8'
    const { tiles, alphaTiles, first } = gridTiles(
      source,
      new Map(source.codedImages.map((image) => [image.itemId, image])),
    )
    for (const alpha of alphaTiles) if (alpha) validateAlphaCoding(first.width, first.height, alpha)
    let payloadBytes = 0
    for (const image of source.codedImages) payloadBytes += image.payloadBytes
    let maximumWorkingBytes = 0
    let colorBytes = 0
    let alphaBytes = 0
    let independent = true
    const includeCell = (retained: number, cell: AvifCodedImageInspection) => {
      const frame = parseStillFrame(cell, limits)
      const { sequence } = cell
      let bytes = estimateRestrictedAv1WorkingBytes(sequence, frame)
      if (frame.lowerLayers) {
        independent = false
        // A cell can retain up to three lower spatial layers. Include the
        // previous layers' planes, CDFs and temporal motion vectors until
        // the selected frame has been reconstructed.
        let references = 0
        for (const layer of frame.lowerLayers) {
          const { header } = layer
          maximumWorkingBytes = Math.max(
            maximumWorkingBytes,
            retained +
              references +
              av1MotionWorkingBytes(header) +
              estimateRestrictedAv1WorkingBytes(sequence, layer, false, 0),
          )
          references +=
            gridCellBytes(sequence, header.upscaledWidth, header.frameHeight) +
            av1AnimationContextBytes
          if (header.inter)
            references +=
              Math.ceil(header.frameWidth / 8) *
              Math.ceil(header.frameHeight / 8) *
              av1MotionBytesPerCell
        }
        bytes += references + av1MotionWorkingBytes(frame.header)
      }
      if (cell.role === 'alpha') alphaBytes = Math.max(alphaBytes, bytes + cell.payloadBytes)
      else colorBytes = Math.max(colorBytes, bytes + cell.payloadBytes)
      maximumWorkingBytes = Math.max(maximumWorkingBytes, retained + bytes)
      return retained + gridCellBytes(sequence, cell.width, cell.height)
    }
    for (let row = 0; row < grid.rows; row += 1) {
      let workingBytes =
        payloadBytes +
        gridStripBytes(source.displayRegion.width, first.sequence.chromaSubsampling) +
        source.displayRegion.width * Math.min(32, grid.height) * pixelBytes(this.pixelFormat)
      for (let column = 0; column < grid.columns; column += 1) {
        const tile = tiles[row * grid.columns + column]
        if (!tile) throw invalidInput('AVIF grid tile layout is incomplete')
        workingBytes = includeCell(workingBytes, tile)
        const alpha = alphaTiles[row * grid.columns + column]
        if (alpha) workingBytes = includeCell(workingBytes, alpha)
      }
      maximumWorkingBytes = Math.max(maximumWorkingBytes, workingBytes)
    }
    validateAvifWorkingBytes(maximumWorkingBytes)
    this.estimatedWorkingBytes = maximumWorkingBytes
    this.workerBytes = independent ? colorBytes + alphaBytes : 0
    this.#alphaTiles = alphaTiles
    this.width = source.displayRegion.width
    this.height = source.displayRegion.height
    this.#color = source.color
    this.#displayRegion = source.displayRegion
    this.#grid = grid
    this.#limits = limits
    this.#premultipliedAlpha = source.premultipliedAlpha
    this.#tileHeight = first.height
    this.#tiles = tiles
    this.#tileWidth = first.width
    this.#toneMap = source.toneMap
  }

  prepareGrid(prepare: PrepareAvifGrid) {
    if (!this.workerBytes) return undefined
    return prepare(
      {
        grid: this.#grid,
        columns: this.#grid.columns,
        colors: this.#tiles,
        alphas: this.#alphaTiles,
        displayRegion: this.#displayRegion,
        nclx: this.#color,
        premultipliedAlpha: this.#premultipliedAlpha,
      },
      this.#limits,
    )
  }

  async *decode(
    request: DecodeRequest = {},
    shared?: ReturnType<typeof createGridStrips>,
    columnOffset = 0,
    rowOffset = 0,
    workers?: readonly AvifDecodeWorker[],
  ): AsyncGenerator<PixelBlock> {
    const crop = decodeRegion(this.width, this.height, request)
    const first = this.#tiles[0]
    if (!first) throw invalidInput('AVIF grid has no coded tiles')
    const canvas = { ...crop, x: this.#displayRegion.x + crop.x, y: this.#displayRegion.y + crop.y }
    const strips =
      shared ??
      createGridStrips(
        this.#grid,
        this.#tileWidth,
        this.#tileHeight,
        canvas,
        first.sequence.chromaSubsampling,
        this.#color,
        this.#premultipliedAlpha,
        this.pixelFormat,
        this.#toneMap,
      )
    const region = !shared && strips ? strips.region : canvas
    const sourceX = region.x
    const sourceY = region.y
    const sourceRight = sourceX + region.width
    const sourceBottom = sourceY + region.height
    const firstColumn = Math.floor(sourceX / this.#tileWidth)
    const lastColumn = Math.floor((sourceRight - 1) / this.#tileWidth)
    const firstRow = Math.floor(sourceY / this.#tileHeight)
    const lastRow = Math.floor((sourceBottom - 1) / this.#tileHeight)
    const rowsPerBlock = 32
    const bytes = pixelBytes(this.pixelFormat)
    for (let tileRow = firstRow; tileRow <= lastRow; tileRow += 1) {
      const decodedTiles: Av1DecodedFrame[] = []
      const decodedAlphaTiles: (Av1DecodedFrame | undefined)[] = []
      let pending: Promise<readonly Av1DecodedFrame[] | undefined>[] | undefined
      for (let column = firstColumn; column <= lastColumn; column += 1) {
        throwIfAborted(request.signal)
        const index = tileRow * this.#grid.columns + column
        const coded = this.#tiles[index]
        if (!coded) throw invalidInput('AVIF grid tile layout is incomplete')
        const alphaCoded = this.#alphaTiles[index]
        let decoded: readonly Av1DecodedFrame[] | undefined
        if (workers?.length) {
          // The caller decodes the first column of each batch while the workers
          // reconstruct the next columns. Keep both color and alpha in order.
          if (!pending?.length) {
            pending = []
            for (const worker of workers) {
              const next = index + pending.length + 1
              const color = this.#tiles[next]
              if (!color || next > index + lastColumn - column) break
              const alpha = this.#alphaTiles[next]
              const cells = [
                { sequence: color.sequence, frame: parseCodedImageFrame(color, this.#limits) },
              ]
              if (alpha)
                cells.push({
                  sequence: alpha.sequence,
                  frame: parseCodedImageFrame(alpha, this.#limits),
                })
              pending.push(worker.decode(cells).catch(() => undefined))
            }
          } else {
            const result = pending.shift()
            if (result) decoded = await waitForPromise(result, request.signal)
          }
        }
        decodedTiles.push(decoded?.[0] ?? decodeCodedImage(coded, this.#limits))
        decodedAlphaTiles.push(
          alphaCoded ? (decoded?.[1] ?? decodeCodedImage(alphaCoded, this.#limits)) : undefined,
        )
      }
      const rowStart = Math.max(sourceY, tileRow * this.#tileHeight)
      const rowEnd = Math.min(sourceBottom, (tileRow + 1) * this.#tileHeight)
      for (let blockY = rowStart; blockY < rowEnd; blockY += rowsPerBlock) {
        const blockHeight = Math.min(rowsPerBlock, rowEnd - blockY)
        const stride = region.width * bytes
        const data = strips ? emptyGridPixels : new Uint8Array(stride * blockHeight)
        for (let column = firstColumn; column <= lastColumn; column += 1) {
          const coded = this.#tiles[tileRow * this.#grid.columns + column]
          const frame = decodedTiles[column - firstColumn]
          if (!coded || !frame) throw invalidInput('AVIF grid tile layout is incomplete')
          const alphaCoded = this.#alphaTiles[tileRow * this.#grid.columns + column]
          const alphaFrame = decodedAlphaTiles[column - firstColumn]
          const tileStart = column * this.#tileWidth
          const copyStart = Math.max(sourceX, tileStart)
          const copyEnd = Math.min(sourceRight, tileStart + this.#tileWidth)
          const copyWidth = copyEnd - copyStart
          const area = {
            x: copyStart - tileStart,
            y: blockY - tileRow * this.#tileHeight,
            width: copyWidth,
            height: blockHeight,
          }
          if (strips) {
            strips.add(columnOffset + column, rowOffset + tileRow, frame, area, coded.sequence)
            if (alphaCoded && alphaFrame)
              strips.add(
                columnOffset + column,
                rowOffset + tileRow,
                alphaFrame,
                area,
                alphaCoded.sequence,
                true,
              )
            continue
          }
          const offset = (copyStart - sourceX) * bytes
          av1ToRgbaRegion(
            coded.sequence,
            frame,
            area,
            this.#color,
            1,
            this.#toneMap,
            {
              data,
              offset,
              stride,
            },
            this.pixelFormat,
          )
          if (alphaCoded && alphaFrame) {
            const alpha = { coded: alphaCoded, frame: alphaFrame }
            if (this.pixelFormat === 'rgba16')
              applyAlpha16Region(data, area, alpha, this.#premultipliedAlpha, 1, offset, stride)
            else writeAlphaSamples(data, area, alpha, 1, offset, stride)
          }
        }
        if (strips) {
          yield* strips.finish()
          continue
        }
        if (this.#premultipliedAlpha && this.pixelFormat === 'rgba8') unpremultiplyRgba(data)
        yield {
          x: 0,
          y: blockY - sourceY,
          width: region.width,
          height: blockHeight,
          stride,
          format: this.pixelFormat,
          data,
        }
      }
    }
  }
}

const bilinearSourceCoordinate = (target: number, sourceSize: number, targetSize: number): number =>
  Math.max(0, Math.min(sourceSize - 1, ((target + 0.5) * sourceSize) / targetSize - 0.5))

class AvifGainMapScaleDecoder implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat = 'rgba8' as const
  readonly capabilities = Object.freeze({
    sequential: true,
    regionDecode: false,
    scaledDecode: false,
    progressive: false,
  })
  readonly #source: ImageDecoder

  constructor(source: ImageDecoder, width: number, height: number) {
    if (source.width > width || source.height > height) {
      throw unsupportedOperation('AVIF gain-map downsampling is not supported')
    }
    this.#source = source
    this.width = width
    this.height = height
  }

  async *decode(request: DecodeRequest = {}): AsyncGenerator<PixelBlock> {
    if (decodeScaleDenominator(request) !== 1) {
      throw unsupportedOperation('Scaled AVIF gain-map decode is not supported')
    }
    const region = decodeRegion(this.width, this.height, request)
    const x0 = new Int32Array(region.width)
    const x1 = new Int32Array(region.width)
    const xWeight = new Uint16Array(region.width)
    let sourceLeft = this.#source.width
    let sourceRight = 0
    for (let x = 0; x < region.width; x += 1) {
      const coordinate = bilinearSourceCoordinate(region.x + x, this.#source.width, this.width)
      const first = Math.floor(coordinate)
      const second = Math.min(this.#source.width - 1, first + 1)
      x0[x] = first
      x1[x] = second
      xWeight[x] = Math.round((coordinate - first) * 256)
      sourceLeft = Math.min(sourceLeft, first)
      sourceRight = Math.max(sourceRight, second + 1)
    }
    const firstY = Math.floor(bilinearSourceCoordinate(region.y, this.#source.height, this.height))
    const lastY = Math.min(
      this.#source.height - 1,
      Math.floor(
        bilinearSourceCoordinate(region.y + region.height - 1, this.#source.height, this.height),
      ) + 1,
    )
    const sourceWidth = sourceRight - sourceLeft
    const sourceRows = [new Uint8Array(sourceWidth * 4), new Uint8Array(sourceWidth * 4)] as const
    const sourceRowY = new Int32Array([-1, -1])
    let nextSourceSlot: 0 | 1 = 0
    let outputY = 0
    let blockY = 0
    let blockRows = 0
    let output = new Uint8Array(region.width * Math.min(32, region.height) * 4)
    const source = this.#source.decode({
      x: sourceLeft,
      y: firstY,
      width: sourceWidth,
      height: lastY - firstY + 1,
    })
    for await (const block of source) {
      if (
        block.x !== 0 ||
        block.width !== sourceWidth ||
        block.stride < sourceWidth * 4 ||
        block.format !== 'rgba8'
      ) {
        throw invalidInput('AVIF gain-map resampling source rows are invalid')
      }
      for (let localY = 0; localY < block.height; localY += 1) {
        const sourceY = firstY + block.y + localY
        const slot = nextSourceSlot
        sourceRows[slot].set(
          block.data.subarray(localY * block.stride, localY * block.stride + sourceWidth * 4),
        )
        sourceRowY[slot] = sourceY
        nextSourceSlot = nextSourceSlot === 0 ? 1 : 0
        while (outputY < region.height) {
          const coordinate = bilinearSourceCoordinate(
            region.y + outputY,
            this.#source.height,
            this.height,
          )
          const y0 = Math.floor(coordinate)
          const y1 = Math.min(this.#source.height - 1, y0 + 1)
          if (y1 > sourceY) break
          const firstSlot: 0 | 1 | undefined =
            sourceRowY[0] === y0 ? 0 : sourceRowY[1] === y0 ? 1 : undefined
          const secondSlot: 0 | 1 | undefined =
            sourceRowY[0] === y1 ? 0 : sourceRowY[1] === y1 ? 1 : undefined
          if (firstSlot === undefined || secondSlot === undefined) {
            throw invalidInput('AVIF gain-map resampling rows are not contiguous')
          }
          const yWeight = Math.round((coordinate - y0) * 256)
          const firstRow = sourceRows[firstSlot]
          const secondRow = sourceRows[secondSlot]
          const targetRow = blockRows * region.width * 4
          for (let x = 0; x < region.width; x += 1) {
            const firstX = ((x0[x] ?? 0) - sourceLeft) * 4
            const secondX = ((x1[x] ?? 0) - sourceLeft) * 4
            const horizontalWeight = xWeight[x] ?? 0
            const target = targetRow + x * 4
            for (let channel = 0; channel < 4; channel += 1) {
              const top =
                ((firstRow[firstX + channel] ?? 0) * (256 - horizontalWeight) +
                  (firstRow[secondX + channel] ?? 0) * horizontalWeight +
                  128) >>
                8
              const bottom =
                ((secondRow[firstX + channel] ?? 0) * (256 - horizontalWeight) +
                  (secondRow[secondX + channel] ?? 0) * horizontalWeight +
                  128) >>
                8
              output[target + channel] = (top * (256 - yWeight) + bottom * yWeight + 128) >> 8
            }
          }
          outputY += 1
          blockRows += 1
          if (blockRows === 32) {
            yield {
              x: 0,
              y: blockY,
              width: region.width,
              height: blockRows,
              stride: region.width * 4,
              format: this.pixelFormat,
              data: output,
            }
            blockY += blockRows
            blockRows = 0
            output = new Uint8Array(region.width * Math.min(32, region.height - outputY) * 4)
          }
        }
      }
    }
    if (outputY !== region.height) {
      throw invalidInput('AVIF gain-map resampling source ended before its output')
    }
    if (blockRows > 0) {
      yield {
        x: 0,
        y: blockY,
        width: region.width,
        height: blockRows,
        stride: region.width * 4,
        format: this.pixelFormat,
        data: output,
      }
    }
  }
}

const alignedRgbaBlocks = async function* (
  blocks: AsyncIterable<PixelBlock>,
  width: number,
): AsyncGenerator<PixelBlock> {
  let expectedY = 0
  let blockY = 0
  let rows = 0
  let output = new Uint8Array(width * 32 * 4)
  for await (const block of blocks) {
    if (
      block.x !== 0 ||
      block.y !== expectedY ||
      block.width !== width ||
      block.stride < width * 4 ||
      block.format !== 'rgba8'
    ) {
      throw invalidInput('AVIF gain-map rows are not contiguous')
    }
    for (let sourceY = 0; sourceY < block.height; sourceY += 1) {
      output.set(
        block.data.subarray(sourceY * block.stride, sourceY * block.stride + width * 4),
        rows * width * 4,
      )
      rows += 1
      expectedY += 1
      if (rows === 32) {
        yield {
          x: 0,
          y: blockY,
          width,
          height: rows,
          stride: width * 4,
          format: 'rgba8',
          data: output,
        }
        blockY += rows
        rows = 0
        output = new Uint8Array(width * 32 * 4)
      }
    }
  }
  if (rows > 0) {
    yield {
      x: 0,
      y: blockY,
      width,
      height: rows,
      stride: width * 4,
      format: 'rgba8',
      data: output.subarray(0, rows * width * 4),
    }
  }
}
const GAIN_MAP_SRGB_LUT_STEPS = 4095

class AvifGainMapDecoder implements ImageDecoder {
  readonly width: number
  readonly height: number
  readonly pixelFormat = 'rgba8' as const
  readonly capabilities: ImageDecoder['capabilities']
  readonly #alternateOffset: Float64Array
  readonly #base: ImageDecoder
  readonly #baseLinear: Float64Array
  readonly #baseOffset: Float64Array
  readonly #gainMap: ImageDecoder
  readonly #gainMultiplier: Float64Array
  readonly #linearToSrgb: Uint8Array

  constructor(
    base: ImageDecoder,
    gainMap: ImageDecoder,
    baseColor: NclxColor,
    alternateColor: NclxColor,
    metadata: AvifGainMapMetadata,
  ) {
    const scaledGainMap =
      base.width === gainMap.width && base.height === gainMap.height
        ? gainMap
        : new AvifGainMapScaleDecoder(gainMap, base.width, base.height)
    if (
      (baseColor.primaries !== 1 && baseColor.primaries !== 2) ||
      alternateColor.primaries !== 1 ||
      alternateColor.transferCharacteristics !== 13
    ) {
      throw unsupportedOperation(
        'AVIF gain-map SDR decode currently requires sRGB alternate color primaries',
      )
    }
    this.width = base.width
    this.height = base.height
    this.capabilities = Object.freeze({ ...base.capabilities, scaledDecode: false })
    this.#base = base
    this.#gainMap = scaledGainMap
    this.#baseLinear = Float64Array.from({ length: 256 }, (_, value) =>
      nclxToLinear(baseColor.transferCharacteristics, value / 255),
    )
    this.#baseOffset = Float64Array.from(metadata.baseOffset, rationalValue)
    this.#alternateOffset = Float64Array.from(metadata.alternateOffset, rationalValue)
    const weight = gainMapWeight(metadata)
    this.#gainMultiplier = new Float64Array(3 * 256)
    for (let channel = 0; channel < 3; channel += 1) {
      const minimum = rationalValue(metadata.gainMapMin[channel] ?? metadata.gainMapMin[0])
      const maximum = rationalValue(metadata.gainMapMax[channel] ?? metadata.gainMapMax[0])
      const gammaInverse =
        1 / rationalValue(metadata.gainMapGamma[channel] ?? metadata.gainMapGamma[0])
      for (let value = 0; value < 256; value += 1) {
        const gainLog = minimum + (maximum - minimum) * (value / 255) ** gammaInverse
        this.#gainMultiplier[channel * 256 + value] = 2 ** (gainLog * weight)
      }
    }
    this.#linearToSrgb = Uint8Array.from({ length: GAIN_MAP_SRGB_LUT_STEPS + 1 }, (_, value) =>
      Math.max(0, Math.min(255, Math.round(linearToSrgb(value / GAIN_MAP_SRGB_LUT_STEPS) * 255))),
    )
  }

  async *decode(request: DecodeRequest = {}): AsyncGenerator<PixelBlock> {
    if (decodeScaleDenominator(request) !== 1) {
      throw unsupportedOperation('Scaled AVIF gain-map decode is not supported')
    }
    const region = decodeRegion(this.width, this.height, request)
    const baseIterator = alignedRgbaBlocks(this.#base.decode(request), region.width)[
      Symbol.asyncIterator
    ]()
    const gainMapIterator = alignedRgbaBlocks(this.#gainMap.decode(request), region.width)[
      Symbol.asyncIterator
    ]()
    try {
      while (true) {
        const [baseResult, gainMapResult] = await Promise.all([
          baseIterator.next(),
          gainMapIterator.next(),
        ])
        if (baseResult.done || gainMapResult.done) {
          if (baseResult.done !== gainMapResult.done) {
            throw invalidInput('AVIF gain-map rows do not align with the base image')
          }
          return
        }
        const baseBlock = baseResult.value
        const gainMapBlock = gainMapResult.value
        if (
          baseBlock.x !== gainMapBlock.x ||
          baseBlock.y !== gainMapBlock.y ||
          baseBlock.width !== gainMapBlock.width ||
          baseBlock.height !== gainMapBlock.height ||
          baseBlock.stride !== gainMapBlock.stride ||
          baseBlock.format !== 'rgba8' ||
          gainMapBlock.format !== 'rgba8'
        ) {
          throw invalidInput('AVIF gain-map rows do not align with the base image')
        }
        for (let offset = 0; offset < baseBlock.data.byteLength; offset += 4) {
          for (let channel = 0; channel < 3; channel += 1) {
            const baseEncoded = baseBlock.data[offset + channel] ?? 0
            const gainEncoded = gainMapBlock.data[offset + channel] ?? 0
            const alternateLinear =
              ((this.#baseLinear[baseEncoded] ?? 0) + (this.#baseOffset[channel] ?? 0)) *
                (this.#gainMultiplier[channel * 256 + gainEncoded] ?? 1) -
              (this.#alternateOffset[channel] ?? 0)
            const encodedIndex = Math.max(
              0,
              Math.min(
                GAIN_MAP_SRGB_LUT_STEPS,
                Math.round(alternateLinear * GAIN_MAP_SRGB_LUT_STEPS),
              ),
            )
            baseBlock.data[offset + channel] = this.#linearToSrgb[encodedIndex] ?? 0
          }
        }
        yield baseBlock
      }
    } finally {
      await baseIterator.return?.(undefined)
      await gainMapIterator.return?.(undefined)
    }
  }
}
export interface AvifDecoderWorkingSet {
  readonly decoder: ImageDecoder
  readonly workingBytes: number
}

const decodedFrameBytes = (frame: Av1DecodedFrame): number =>
  frame.y.byteLength + frame.u.byteLength + frame.v.byteLength

// On smaller stills (including the 1204×800 Fox fixture), the extra
// window copies cost more than the small memory reduction warrants.
const preferFilteredRows = (bounded: number, full: number): boolean =>
  bounded < full && (full - bounded >= 1024 * 1024 || full > MAX_BOUNDED_AVIF_WORKING_BYTES)

// Expose the same 32-row blocks and crop boundaries as a retained frame.
// Only a released block can be reused on the next iteration.
const filteredRowDecoder = (
  coded: AvifCodedImageInspection,
  frame: Av1Frame,
  display: PixelRegion,
  color: NclxColor | undefined,
  pixelFormat: AvifPixelFormat,
  toneMap?: NclxHdrToneMap,
  alpha?: { coded: AvifCodedImageInspection; frame: Av1Frame; premultiplied: boolean },
): ImageDecoder => ({
  width: display.width,
  height: display.height,
  pixelFormat,
  opaqueRgba8: !alpha && pixelFormat === 'rgba8',
  capabilities: { sequential: true, regionDecode: true, scaledDecode: false, progressive: false },
  async *decode(request = {}) {
    const region = decodeRegion(display.width, display.height, request)
    const first = display.y + region.y
    const stride = region.width * pixelBytes(pixelFormat)
    const mergeAlpha = pixelFormat === 'rgba16' ? applyAlpha16Region : applyAlphaRegion
    let row = 0
    let reusable: Uint8Array | undefined
    throwIfAborted(request.signal)
    const alphaBands = alpha && decodeAv1FilteredRows(alpha.coded.sequence, alpha.frame)
    for (const band of decodeAv1FilteredRows(coded.sequence, frame)) {
      throwIfAborted(request.signal)
      const alphaBand = alphaBands?.next()
      if (alphaBand && (alphaBand.done || alphaBand.value.end !== band.end)) {
        throw invalidInput('Filtered AVIF alpha and color rows do not align')
      }
      while (row < region.height) {
        const height = Math.min(32, region.height - row)
        if (first + row + height > band.end) break
        const source = { x: display.x + region.x, y: first + row, width: region.width, height }
        const bytes = height * stride
        const target =
          reusable && reusable.length !== bytes ? reusable.subarray(0, bytes) : reusable
        const data = av1ToRgbaRegion(
          coded.sequence,
          band.frame,
          source,
          color,
          1,
          toneMap,
          target ? { data: target, offset: 0, stride } : undefined,
          pixelFormat,
        )
        if (alpha && alphaBand) {
          mergeAlpha(
            data,
            source,
            { coded: alpha.coded, frame: alphaBand.value.frame },
            alpha.premultiplied,
          )
        }
        let released = false
        yield {
          x: 0,
          y: row,
          width: region.width,
          height,
          stride,
          format: pixelFormat,
          data,
          release: () => {
            released = true
          },
        }
        throwIfAborted(request.signal)
        reusable = released ? data : undefined
        row += height
      }
    }
  },
})

const createCodedAvifDecoder = (
  coded: AvifCodedImageInspection,
  displayRegion: PixelRegion,
  color: NclxColor | undefined,
  limits: ImageLimits,
  toneMap?: NclxHdrToneMap,
  allowRegionRestoration = false,
  frame = parseCodedImageFrame(coded, limits),
  filterDeferredFrame?: Av1EarlyFilter,
  tileBands?: Av1TileBands,
  pixelFormat: AvifPixelFormat = 'rgba8',
): AvifDecoderWorkingSet => {
  if (supportsRestrictedAv1IntraRows(frame)) {
    const workingBytes =
      coded.payloadBytes +
      estimateRestrictedAv1RowWorkingBytes(coded.sequence, frame, pixelBytes(pixelFormat))
    validateAvifWorkingBytes(workingBytes)
    return {
      decoder: new AvifRowDecoder(
        coded,
        frame,
        displayRegion,
        color,
        toneMap,
        tileBands,
        pixelFormat,
      ),
      workingBytes,
    }
  }
  const workingBytes =
    coded.payloadBytes +
    estimateRestrictedAv1WorkingBytes(
      coded.sequence,
      frame,
      !!tileBands || !!filterDeferredFrame,
      pixelBytes(pixelFormat),
    )
  if (
    allowRegionRestoration &&
    !tileBands &&
    !filterDeferredFrame &&
    supportsAv1FilteredRows(coded.sequence, frame)
  ) {
    const boundedBytes =
      coded.payloadBytes +
      estimateAv1FilteredRowWorkingBytes(coded.sequence, frame, pixelBytes(pixelFormat))
    if (preferFilteredRows(boundedBytes, workingBytes)) {
      validateAvifWorkingBytes(boundedBytes)
      return {
        decoder: filteredRowDecoder(coded, frame, displayRegion, color, pixelFormat, toneMap),
        workingBytes: boundedBytes,
      }
    }
  }
  validateAvifWorkingBytes(workingBytes)
  // Up to 72 padded rows of each 8-bit plane and a 128x32 restoration tile.
  const paddedWidth = Math.ceil(frame.header.frameWidth / 8) * 8
  const regionScratchBytes = 72 * 3 * paddedWidth + 96 * 1024
  const canStream =
    allowRegionRestoration &&
    !toneMap &&
    coded.sequence.bitDepth === 8 &&
    workingBytes + regionScratchBytes <= MAX_BOUNDED_AVIF_WORKING_BYTES
  let restoration: Av1DeferredRestoration | undefined
  const decoded = decodeRestrictedAv1Intra(
    coded.sequence,
    frame,
    canStream
      ? (value) => {
          restoration = value
        }
      : undefined,
    filterDeferredFrame,
    tileBands,
  )
  return {
    decoder: new AvifFrameDecoder(
      coded,
      decoded,
      displayRegion,
      color,
      undefined,
      false,
      toneMap,
      restoration,
      pixelFormat,
    ),
    workingBytes: restoration
      ? workingBytes + regionScratchBytes
      : coded.payloadBytes +
        decodedFrameBytes(decoded) +
        displayRegion.width * Math.min(32, displayRegion.height) * pixelBytes(pixelFormat),
  }
}

interface PreparedAvifFrame {
  readonly frame: Av1Frame
  readonly filter: Av1EarlyFilter | undefined
  readonly tiles: AvifPreparedTiles | undefined
}

// Registered primary-image decoders can prepare tile and filter kernels. Resolve
// the kernel before reconstruction and keep the reference decoder synchronous.
const prepareSingleAvifFrame = async (
  inspection: AvifBitstreamInspection,
  limits: ImageLimits,
  prepare: PrepareAvifEarlyFilter,
  prepareTiles?: PrepareAvifTiles,
  pixelFormat: AvifPixelFormat = 'rgba8',
): Promise<PreparedAvifFrame | undefined> => {
  if (
    inspection.alphaItemId !== undefined ||
    inspection.gainMap ||
    inspection.colorItemIds.length !== 1
  )
    return undefined
  const coded = inspection.codedImages.find(
    (image) => image.itemId === inspection.primaryItemId && image.role === 'color',
  )
  if (!coded || (coded.sequence.bitDepth !== 8 && coded.sequence.bitDepth !== 10)) return undefined
  const frame = parseStillFrame(coded, limits)
  if (
    frame.lowerLayers ||
    frame.header.frameWidth !== frame.header.upscaledWidth ||
    frame.header.filmGrain
  )
    return undefined
  const rows = supportsRestrictedAv1IntraRows(frame)
  const availableBytes =
    MAX_BOUNDED_AVIF_WORKING_BYTES -
    coded.payloadBytes -
    (rows
      ? estimateRestrictedAv1RowWorkingBytes(coded.sequence, frame, pixelBytes(pixelFormat))
      : estimateRestrictedAv1WorkingBytes(coded.sequence, frame, true, pixelBytes(pixelFormat)))
  const tiles = await prepareTiles?.(
    coded.sequence,
    frame,
    availableBytes,
    rows || pixelFormat === 'rgba16' ? 0 : MAX_BOUNDED_AVIF_WORKING_BYTES - coded.payloadBytes,
  )
  const filter =
    coded.sequence.bitDepth === 8 && !rows && !frame.header.allLossless
      ? await prepare(frame, availableBytes)
      : undefined
  return tiles || filter ? { frame, filter, tiles } : undefined
}

const createSingleAvifDecoder = (
  inspection: AvifBitstreamInspection,
  limits: ImageLimits,
  toneMap?: NclxHdrToneMap,
  prepared?: PreparedAvifFrame,
  pixelFormat: AvifPixelFormat = 'rgba8',
): AvifDecoderWorkingSet => {
  if (inspection.colorItemIds.length !== 1) {
    throw invalidInput('Single-image AVIF has an invalid color item count')
  }
  const coded = inspection.codedImages.find(
    (image) => image.itemId === inspection.primaryItemId && image.role === 'color',
  )
  if (!coded) throw invalidInput('AVIF has no coded primary color item')
  const parsedFrame: AvifStillFrame = prepared?.frame ?? parseStillFrame(coded, limits)
  let alpha: AvifCodedImageInspection | undefined
  let parsedAlphaFrame: AvifStillFrame | undefined
  if (inspection.alphaItemId !== undefined) {
    alpha = inspection.codedImages.find(
      (image) => image.itemId === inspection.alphaItemId && image.role === 'alpha',
    )
    if (!alpha) throw invalidInput('AVIF alpha auxiliary item is not coded')
    parsedAlphaFrame = parseStillFrame(alpha, limits)
    validateAlphaCoding(coded.width, coded.height, alpha)
  }
  if (
    pixelFormat === 'rgba8' &&
    !alpha &&
    prepared?.tiles?.filtered &&
    !supportsRestrictedAv1IntraRows(parsedFrame)
  ) {
    return {
      decoder: prepared.tiles.filtered.create(
        inspection.displayRegion,
        inspection.nclx,
        decodeRegion,
      ),
      workingBytes: coded.payloadBytes + prepared.tiles.filtered.workingBytes,
    }
  }
  const colorRowsSupported = supportsRestrictedAv1IntraRows(parsedFrame)
  const alphaRowsSupported =
    !alpha || (!!parsedAlphaFrame && supportsRestrictedAv1IntraRows(parsedAlphaFrame))
  if (colorRowsSupported && alphaRowsSupported) {
    let workingBytes =
      coded.payloadBytes +
      estimateRestrictedAv1RowWorkingBytes(coded.sequence, parsedFrame, pixelBytes(pixelFormat))
    if (alpha && parsedAlphaFrame) {
      workingBytes +=
        alpha.payloadBytes + estimateRestrictedAv1RowWorkingBytes(alpha.sequence, parsedAlphaFrame)
    }
    validateAvifWorkingBytes(workingBytes)
    return {
      decoder:
        alpha && parsedAlphaFrame
          ? new AvifAlphaRowDecoder(
              coded,
              parsedFrame,
              inspection.displayRegion,
              inspection.nclx,
              alpha,
              parsedAlphaFrame,
              inspection.premultipliedAlpha,
              toneMap,
              undefined,
              pixelFormat,
            )
          : new AvifRowDecoder(
              coded,
              parsedFrame,
              inspection.displayRegion,
              inspection.nclx,
              toneMap,
              prepared?.tiles,
              pixelFormat,
            ),
      workingBytes,
    }
  }
  if (alpha && parsedAlphaFrame) {
    const payloadBytes = coded.payloadBytes + alpha.payloadBytes
    if (
      supportsAv1FilteredRows(coded.sequence, parsedFrame) &&
      supportsAv1FilteredRows(alpha.sequence, parsedAlphaFrame)
    ) {
      const boundedBytes =
        payloadBytes +
        estimateAv1FilteredRowWorkingBytes(coded.sequence, parsedFrame, pixelBytes(pixelFormat)) +
        estimateAv1FilteredRowWorkingBytes(alpha.sequence, parsedAlphaFrame, 0)
      // Alpha is merged directly into the color output. Only its native
      // monochrome plane would survive the full-frame alpha decode.
      const retained =
        Math.ceil(alpha.width / 8) *
        Math.ceil(alpha.height / 8) *
        (alpha.sequence.bitDepth === 8 ? 64 : 128)
      const fullBytes =
        payloadBytes +
        Math.max(
          estimateRestrictedAv1WorkingBytes(alpha.sequence, parsedAlphaFrame),
          retained +
            estimateRestrictedAv1WorkingBytes(
              coded.sequence,
              parsedFrame,
              false,
              pixelBytes(pixelFormat),
            ),
        )
      if (preferFilteredRows(boundedBytes, fullBytes)) {
        validateAvifWorkingBytes(boundedBytes)
        return {
          decoder: filteredRowDecoder(
            coded,
            parsedFrame,
            inspection.displayRegion,
            inspection.nclx,
            pixelFormat,
            toneMap,
            { coded: alpha, frame: parsedAlphaFrame, premultiplied: inspection.premultipliedAlpha },
          ),
          workingBytes: boundedBytes,
        }
      }
    }
  }
  if (parsedFrame.lowerLayers || (alpha && parsedAlphaFrame)) {
    const payloadBytes = coded.payloadBytes + (alpha?.payloadBytes ?? 0)
    const mask =
      alpha && parsedAlphaFrame
        ? { coded: alpha, frame: decodeStillFrame(alpha, parsedAlphaFrame, payloadBytes, 0) }
        : undefined
    const retainedAlphaBytes = mask ? decodedFrameBytes(mask.frame) : 0
    const frame = decodeStillFrame(
      coded,
      parsedFrame,
      payloadBytes + retainedAlphaBytes,
      pixelBytes(pixelFormat),
    )
    if (frame.width !== coded.width || frame.height !== coded.height) {
      throw invalidInput('AVIF display dimensions do not match its AV1 frame')
    }
    return {
      decoder: new AvifFrameDecoder(
        coded,
        frame,
        inspection.displayRegion,
        inspection.nclx,
        mask,
        inspection.premultipliedAlpha,
        toneMap,
        undefined,
        pixelFormat,
      ),
      workingBytes:
        payloadBytes +
        retainedAlphaBytes +
        decodedFrameBytes(frame) +
        inspection.displayRegion.width *
          Math.min(32, inspection.displayRegion.height) *
          pixelBytes(pixelFormat),
    }
  }
  return createCodedAvifDecoder(
    coded,
    inspection.displayRegion,
    inspection.nclx,
    limits,
    toneMap,
    !inspection.gainMap,
    parsedFrame,
    prepared?.filter,
    prepared?.tiles,
    pixelFormat,
  )
}

const createGridAvifDecoder = (
  source: AvifGridDecoderSource,
  limits: ImageLimits,
): AvifDecoderWorkingSet => {
  const decoder = new AvifGridDecoder(source, limits)
  return { decoder, workingBytes: decoder.estimatedWorkingBytes }
}

const createGainMapGridAvifDecoder = (
  grid: NonNullable<AvifGainMapInspection['grid']>,
  codedImages: readonly AvifCodedImageInspection[],
  color: NclxColor | undefined,
  limits: ImageLimits,
): AvifDecoderWorkingSet => {
  const tiles = grid.itemIds.map((itemId) => {
    const coded = codedImages.find((image) => image.itemId === itemId && image.role === 'gain-map')
    if (!coded) throw invalidInput(`AVIF gain-map grid tile ${itemId} is not coded`)
    return { coded, parsed: parseCodedImageFrame(coded, limits) }
  })
  const first = tiles[0]
  if (!first) throw invalidInput('AVIF gain-map grid has no coded tiles')
  if (tiles.length !== grid.description.rows * grid.description.columns) {
    throw invalidInput('AVIF gain-map grid item count does not match its dimensions')
  }
  for (const tile of tiles) {
    if (
      tile.coded.width !== first.coded.width ||
      tile.coded.height !== first.coded.height ||
      tile.coded.sequence.bitDepth !== first.coded.sequence.bitDepth ||
      tile.coded.sequence.chromaSubsampling !== first.coded.sequence.chromaSubsampling ||
      tile.coded.sequence.fullRange !== first.coded.sequence.fullRange
    ) {
      throw unsupportedOperation('AVIF gain-map grid tiles must use matching pixel formats')
    }
  }
  const sequence = first.coded.sequence
  const chromaShiftX = sequence.monochrome || sequence.chromaSubsampling === '444' ? 0 : 1
  const chromaShiftY = sequence.chromaSubsampling === '420' ? 1 : 0
  const chromaWidth = sequence.monochrome
    ? 0
    : Math.ceil(grid.description.width / 2 ** chromaShiftX)
  const chromaHeight = sequence.monochrome
    ? 0
    : Math.ceil(grid.description.height / 2 ** chromaShiftY)
  const sampleBytes = sequence.bitDepth > 8 ? 2 : 1
  const stitchedBytes =
    (grid.description.width * grid.description.height + 2 * chromaWidth * chromaHeight) *
    sampleBytes
  const payloadBytes = tiles.reduce((total, tile) => total + tile.coded.payloadBytes, 0)
  const maximumTileWorkingBytes = Math.max(
    ...tiles.map((tile) => estimateRestrictedAv1WorkingBytes(tile.coded.sequence, tile.parsed)),
  )
  const outputBytes = grid.description.width * Math.min(32, grid.description.height) * 4
  const workingBytes = payloadBytes + stitchedBytes + maximumTileWorkingBytes + outputBytes
  validateAvifWorkingBytes(workingBytes)

  const y =
    sequence.bitDepth > 8
      ? new Uint16Array(grid.description.width * grid.description.height)
      : new Uint8Array(grid.description.width * grid.description.height)
  const u =
    sequence.bitDepth > 8
      ? new Uint16Array(chromaWidth * chromaHeight)
      : new Uint8Array(chromaWidth * chromaHeight)
  const v =
    sequence.bitDepth > 8
      ? new Uint16Array(chromaWidth * chromaHeight)
      : new Uint8Array(chromaWidth * chromaHeight)
  const copyPlane = (
    source: Uint8Array | Uint16Array,
    sourceStride: number,
    sourceWidth: number,
    sourceHeight: number,
    target: Uint8Array | Uint16Array,
    targetStride: number,
    targetX: number,
    targetY: number,
  ): void => {
    const width = Math.min(sourceWidth, targetStride - targetX)
    const height = Math.min(sourceHeight, Math.floor(target.length / targetStride) - targetY)
    for (let row = 0; row < height; row += 1) {
      target.set(
        source.subarray(row * sourceStride, row * sourceStride + width),
        (targetY + row) * targetStride + targetX,
      )
    }
  }
  for (let index = 0; index < tiles.length; index += 1) {
    const tile = tiles[index]
    if (!tile) continue
    const frame = decodeRestrictedAv1Intra(tile.coded.sequence, tile.parsed)
    const row = Math.floor(index / grid.description.columns)
    const column = index % grid.description.columns
    copyPlane(
      frame.y,
      frame.yStride,
      frame.width,
      frame.height,
      y,
      grid.description.width,
      column * frame.width,
      row * frame.height,
    )
    if (!sequence.monochrome) {
      copyPlane(
        frame.u,
        frame.chromaStride,
        frame.chromaWidth,
        frame.chromaHeight,
        u,
        chromaWidth,
        column * frame.chromaWidth,
        row * frame.chromaHeight,
      )
      copyPlane(
        frame.v,
        frame.chromaStride,
        frame.chromaWidth,
        frame.chromaHeight,
        v,
        chromaWidth,
        column * frame.chromaWidth,
        row * frame.chromaHeight,
      )
    }
  }
  const frame: Av1DecodedFrame = {
    width: grid.description.width,
    height: grid.description.height,
    y,
    yStride: grid.description.width,
    u,
    v,
    chromaWidth,
    chromaHeight,
    chromaStride: chromaWidth,
  }
  return {
    decoder: new AvifFrameDecoder(
      first.coded,
      frame,
      { x: 0, y: 0, width: frame.width, height: frame.height },
      color,
      undefined,
      false,
    ),
    workingBytes,
  }
}

export interface AvifGainMapDecoderComponents {
  readonly inspection: AvifBitstreamInspection
  readonly baseDecoder: ImageDecoder
  readonly gainMapDecoder: ImageDecoder
  readonly baseItem?: Uint8Array
  readonly gainMapItem?: Uint8Array
}

export const createAvifGainMapDecoderComponents = async (
  source: ImageSource,
  limits: ImageLimits,
): Promise<AvifGainMapDecoderComponents> => {
  const topLevel = await childBoxes(source, 0, source.size)
  const metaBox = topLevel.find((box) => box.type === 'meta')
  if (!metaBox) throw invalidInput('AVIF requires a meta box')
  const meta = await parseMeta(source, metaBox)
  const inspection = await inspectAvifItems(source, meta)
  const gainMap = inspection.gainMap
  if (!gainMap) throw unsupportedOperation('AVIF does not contain a supported gain map')
  let base: AvifDecoderWorkingSet
  if (inspection.primaryItemType === 'grid') {
    const grid = inspection.grid
    if (!grid) throw invalidInput('AVIF grid description is missing')
    base = createGridAvifDecoder(
      {
        grid,
        itemIds: inspection.colorItemIds,
        codedImages: inspection.codedImages,
        alphaAssociations: inspection.alphaAssociations,
        displayRegion: inspection.displayRegion,
        mirroring: inspection.mirroring,
        color: inspection.nclx,
        premultipliedAlpha: inspection.premultipliedAlpha,
        rotation: inspection.rotation,
      },
      limits,
    )
  } else {
    base = createSingleAvifDecoder(inspection, limits)
  }
  let gain: AvifDecoderWorkingSet
  if (gainMap.gainMapItemType === 'grid') {
    const grid = gainMap.grid
    if (!grid) throw invalidInput('AVIF gain-map grid description is missing')
    const color =
      grid.nclx ??
      inspection.codedImages.find(
        (image) => image.itemId === grid.itemIds[0] && image.role === 'gain-map',
      )?.nclx
    gain = createGainMapGridAvifDecoder(grid, inspection.codedImages, color, limits)
  } else {
    const coded = inspection.codedImages.find(
      (image) => image.itemId === gainMap.gainMapItemId && image.role === 'gain-map',
    )
    if (!coded) throw invalidInput('AVIF gain-map image is not coded')
    gain = createCodedAvifDecoder(
      coded,
      { x: 0, y: 0, width: coded.width, height: coded.height },
      coded.nclx,
      limits,
    )
  }
  validateAvifWorkingBytes(base.workingBytes + gain.workingBytes)
  const baseItem =
    inspection.primaryItemType === 'av01'
      ? Uint8Array.from(await readItemPayload(source, meta, inspection.primaryItemId))
      : undefined
  const gainMapItem =
    gainMap.gainMapItemType === 'av01'
      ? await readItemPayload(source, meta, gainMap.gainMapItemId)
      : undefined
  return Object.freeze({
    inspection,
    baseDecoder: base.decoder,
    gainMapDecoder: gain.decoder,
    ...(baseItem ? { baseItem } : {}),
    ...(gainMapItem ? { gainMapItem: Uint8Array.from(gainMapItem) } : {}),
  })
}

export type PrepareAvifAlpha = (
  inspection: AvifBitstreamInspection,
  limits: ImageLimits,
) => Promise<AvifDecoderWorkingSet | undefined>

export const createAvifAnimationDecoder = async (
  source: ImageSource,
  limits: ImageLimits,
  options: Readonly<DecoderOptions> = {},
): Promise<ImageAnimationDecoder> => {
  throwIfAborted(options.signal)
  const { metadata, tracks, meta } = await inspectAvifInput(source, limits, options)
  const { width, height } = metadata
  const frameCount = tracks?.frames ?? 1
  if (tracks) validateAnimationPixels(width, height, frameCount, limits)
  const loop = tracks ? tracks.color.plays : 1
  if (loop === undefined || (tracks?.alpha && tracks.alpha.plays !== loop)) {
    throw unsupportedOperation('AVIF animation requires matching whole plays for color and alpha')
  }
  return {
    width,
    height,
    frameCount,
    loop,
    loopIncludesFirstPlay: true,
    isStill: !tracks,
    pixelFormat: 'rgba8',
    async *frames(signal = options.signal) {
      let playback: AvifPlayback | undefined
      // Sync samples can drop the reference slots, but hidden pictures
      // already decoded still count against this iterator's pixel limit.
      let hidden = 0
      for (let index = 0; index < frameCount; index++) {
        throwIfAborted(signal)
        const durationMs = tracks
          ? ((tracks.color.samples.durations[index] ?? 0) * 1000) / tracks.color.timescale
          : 0
        // Delay all sample reads until the caller actually requests pixels.
        yield {
          index,
          durationMs,
          async *decode(request = {}) {
            const active = request.signal ?? signal
            throwIfAborted(active)
            // A second reader or a backwards seek can always reconstruct from sync.
            const previous = playback
            playback = undefined
            const { inspection, reference } = tracks
              ? await readAvifTrackFrame(source, tracks, index, limits, active, {
                  previous,
                  hidden,
                })
              : { inspection: await inspectAvifItems(source, meta), reference: undefined }
            throwIfAborted(active)
            const decoder = await createAvifImageDecoder(
              inspection,
              metadata,
              limits,
              options,
              reference,
            )
            playback = reference?.playback
            if (reference) hidden = reference.hidden
            for await (const block of decoder.decode(request)) {
              throwIfAborted(active)
              yield block
            }
          },
        }
      }
    },
  }
}

const validateToneMapBytes = (workingBytes: number, toneMap: NclxHdrToneMap | undefined) => {
  if (toneMap) {
    validateAvifWorkingBytes(
      workingBytes +
        toneMap.encodedToLinear.byteLength +
        toneMap.linearToSrgb.byteLength +
        toneMap.sourceToSrgb.byteLength,
    )
  }
}

// Keep the eager decoder for gain maps and explicit accelerators, which need
// the complete set of coded items. Ordinary grids only retain the active row.
const createGridRegionDecoder = (
  source: ImageSource,
  meta: Awaited<ReturnType<typeof parseMeta>>,
  { info, items }: AvifItemLayout,
  metadata: ImageMetadata,
  limits: ImageLimits,
  options: Readonly<DecoderOptions>,
): ImageDecoder => {
  const grid = info.grid
  if (!grid) throw invalidInput('AVIF grid description is missing')
  const { tiles, alphaTiles, first } = gridTiles(
    { ...info, grid, itemIds: info.colorItemIds },
    items,
  )
  const { width: tileWidth, height: tileHeight } = first
  const { displayRegion } = info
  const { width, height } = displayRegion
  const toneMap = nclxHdrToneMap(info.nclx)
  const pixelFormat =
    options.colorOutput === 'preserve' &&
    !toneMap &&
    (tiles.some((item) => item.configuration.bitDepth > 8) ||
      alphaTiles.some((item) => item && item.configuration.bitDepth > 8))
      ? 'rgba16'
      : 'rgba8'
  if (pixelFormat === 'rgba16') validateImageDimensions(width, height, 1, limits, 8)
  const decoder: ImageDecoder = {
    width,
    height,
    pixelFormat,
    capabilities: { sequential: true, regionDecode: true, scaledDecode: false, progressive: false },
    async *decode(request = {}) {
      const signal = request.signal ?? options.signal
      throwIfAborted(signal)
      const area = decodeRegion(width, height, request)
      const crop = { ...area, x: displayRegion.x + area.x, y: displayRegion.y + area.y }
      const strips = createGridStrips(
        grid,
        tileWidth,
        tileHeight,
        crop,
        first.configuration.chromaSubsampling,
        info.nclx,
        info.premultipliedAlpha,
        pixelFormat,
        toneMap,
      )
      const region = strips?.region ?? crop
      const { x, y } = region
      const firstColumn = Math.floor(x / tileWidth)
      const columns = Math.ceil((x + region.width) / tileWidth) - firstColumn
      const bottom = y + region.height
      const { threads } = options
      const { runtime } = request
      const parallel =
        threads &&
        threads > 1 &&
        Number.isSafeInteger(threads) &&
        !toneMap &&
        columns > 1 &&
        region.width * region.height >= 8_000_000
          ? threads
          : 0
      let workers: AvifDecodeWorker[] | undefined
      try {
        for (let row = Math.floor(y / tileHeight); row * tileHeight < bottom; row++) {
          const start = row * grid.columns + firstColumn
          const itemIds = info.colorItemIds.slice(start, start + columns)
          const ids = new Set(itemIds)
          const alphaAssociations: AvifAlphaAssociation[] = []
          for (let index = start; index < start + columns; index++) {
            const alpha = alphaTiles[index]
            const color = tiles[index]
            const left = (index - start + firstColumn) * tileWidth
            if (
              alpha &&
              color &&
              left + tileWidth > crop.x &&
              left < crop.x + crop.width &&
              row * tileHeight < crop.y + crop.height &&
              (row + 1) * tileHeight > crop.y
            ) {
              ids.add(alpha.itemId)
              alphaAssociations.push({ colorItemId: color.itemId, alphaItemId: alpha.itemId })
            }
          }
          const inspection = await readAvifItems(source, meta, { info, items }, ids, signal)
          throwIfAborted(signal)
          validateSdrPixelDecode(inspection)
          for (const cell of inspection.codedImages) {
            if (
              strips &&
              cell.role === 'color' &&
              (cell.sequence.chromaSubsampling !== first.configuration.chromaSubsampling ||
                cell.sequence.bitDepth !== first.configuration.bitDepth)
            )
              throw invalidInput('AVIF grid cells must use matching pixel formats')
            if (items.get(cell.itemId)?.configuration.bitDepth !== cell.sequence.bitDepth)
              throw invalidInput('AVIF grid item bit depth does not match its AV1 sequence')
          }
          const top = Math.max(y, row * tileHeight)
          const rowHeight = Math.min(bottom, (row + 1) * tileHeight) - top
          const part = new AvifGridDecoder(
            {
              grid: { columns, rows: 1, width: columns * tileWidth, height: tileHeight },
              itemIds,
              alphaAssociations,
              codedImages: inspection.codedImages,
              displayRegion: {
                x: x - firstColumn * tileWidth,
                y: top - row * tileHeight,
                width: region.width,
                height: rowHeight,
              },
              mirroring: info.mirroring,
              rotation: info.rotation,
              color: info.nclx,
              premultipliedAlpha: info.premultipliedAlpha,
              pixelFormat,
              ...(toneMap ? { toneMap } : {}),
            },
            limits,
          )
          validateToneMapBytes(part.estimatedWorkingBytes, toneMap)
          let active: AvifDecodeWorker[] | undefined
          if (parallel && part.workerBytes > 0 && runtime?.createAvifDecodeWorker) {
            const available = Math.min(MAX_BOUNDED_AVIF_WORKING_BYTES, limits.maxDecodedBytes)
            const count = Math.min(
              parallel - 1,
              columns - 1,
              3,
              Math.floor((available - part.estimatedWorkingBytes) / part.workerBytes),
            )
            if (count > 0) {
              if (!workers) {
                workers = []
                try {
                  while (workers.length < count) {
                    const worker = await runtime.createAvifDecodeWorker()
                    if (!worker) break
                    workers.push(worker)
                  }
                } catch {
                  // Keep any workers that did start, otherwise decode locally.
                }
              }
              active = workers.slice(0, count)
            }
          }
          for await (const block of part.decode(
            signal ? { signal } : {},
            strips,
            firstColumn,
            row,
            active,
          )) {
            yield strips ? block : { ...block, y: top - y + block.y }
          }
        }
      } finally {
        if (workers) await Promise.all(workers.map((worker) => worker.close()))
      }
    },
  }
  return finishAvifDecoder(decoder, info, metadata, options.preserveIcc === true)
}

export const createAvifDecoder = async (
  source: ImageSource,
  limits: ImageLimits,
  options: Readonly<DecoderOptions> = {},
  prepare?: PrepareAvifRestoration,
  prepareEarly?: PrepareAvifEarlyFilter,
  prepareTiles?: PrepareAvifTiles,
  prepareAlpha?: PrepareAvifAlpha,
  prepareGrid?: PrepareAvifGrid,
): Promise<ImageDecoder> => {
  const { metadata, tracks, meta } = await inspectAvifInput(source, limits, options)
  if (tracks && options.frame === undefined) {
    throw unsupportedOperation(
      `Animated AVIF has ${tracks.frames} frames; pass { frame } to select a frame`,
    )
  }
  let inspection: AvifBitstreamInspection
  let reference: AvifReferenceFrame | undefined
  if (tracks) {
    const selected = await readAvifTrackFrame(
      source,
      tracks,
      options.frame ?? 0,
      limits,
      options.signal,
    )
    inspection = selected.inspection
    reference = selected.reference
  } else {
    const layout = await describeAvifItems(source, meta)
    if (layout.info.grid && !layout.info.gainMap && !prepareGrid)
      return createGridRegionDecoder(source, meta, layout, metadata, limits, options)
    inspection = await readAvifItems(source, meta, layout, undefined, options.signal)
  }
  return createAvifImageDecoder(
    inspection,
    metadata,
    limits,
    options,
    reference,
    prepare,
    prepareEarly,
    prepareTiles,
    prepareAlpha,
    prepareGrid,
    !tracks && options.colorOutput === 'preserve',
  )
}

const createAvifImageDecoder = async (
  inspection: AvifBitstreamInspection,
  metadata: ImageMetadata,
  limits: ImageLimits,
  options: Readonly<DecoderOptions>,
  reference?: AvifReferenceFrame,
  prepare?: PrepareAvifRestoration,
  prepareEarly?: PrepareAvifEarlyFilter,
  prepareTiles?: PrepareAvifTiles,
  prepareAlpha?: PrepareAvifAlpha,
  prepareGrid?: PrepareAvifGrid,
  preserveStillDepth = false,
): Promise<ImageDecoder> => {
  validateSdrPixelDecode(inspection)
  const gainMapApplies =
    inspection.gainMap !== undefined && gainMapWeight(inspection.gainMap.metadata) !== 0
  const toneMap = gainMapApplies ? undefined : nclxHdrToneMap(inspection.nclx)
  // HDR tone mapping, gain maps and animation composition have an 8-bit display contract.
  const pixelFormat =
    preserveStillDepth &&
    !toneMap &&
    !inspection.gainMap &&
    inspection.codedImages.some((image) => image.sequence.bitDepth > 8)
      ? 'rgba16'
      : 'rgba8'
  if (pixelFormat === 'rgba16')
    validateImageDimensions(metadata.width, metadata.height, 1, limits, 8)
  let base: AvifDecoderWorkingSet
  if (reference) {
    base = {
      decoder: new AvifFrameDecoder(
        reference.color.coded,
        reference.color.frame,
        inspection.displayRegion,
        inspection.nclx,
        reference.alpha,
        inspection.premultipliedAlpha,
        toneMap,
      ),
      workingBytes: reference.workingBytes,
    }
  } else if (inspection.primaryItemType === 'grid') {
    const grid = inspection.grid
    if (!grid) throw invalidInput('AVIF grid description is missing')
    base = createGridAvifDecoder(
      {
        grid,
        itemIds: inspection.colorItemIds,
        codedImages: inspection.codedImages,
        alphaAssociations: inspection.alphaAssociations,
        displayRegion: inspection.displayRegion,
        mirroring: inspection.mirroring,
        color: inspection.nclx,
        premultipliedAlpha: inspection.premultipliedAlpha,
        rotation: inspection.rotation,
        pixelFormat,
        ...(toneMap ? { toneMap } : {}),
      },
      limits,
    )
    if (
      prepareGrid &&
      pixelFormat === 'rgba8' &&
      !toneMap &&
      !gainMapApplies &&
      base.decoder instanceof AvifGridDecoder
    ) {
      base = (await base.decoder.prepareGrid(prepareGrid)) ?? base
    }
  } else {
    const alpha =
      prepareAlpha &&
      pixelFormat === 'rgba8' &&
      !toneMap &&
      !inspection.gainMap &&
      inspection.alphaItemId !== undefined &&
      !inspection.codedImages.some((image) => image.obus.some((obu) => obu.spatialId > 0))
        ? await prepareAlpha(inspection, limits)
        : undefined
    if (alpha) base = alpha
    else {
      const prepared =
        prepareEarly && !toneMap
          ? await prepareSingleAvifFrame(
              inspection,
              limits,
              prepareEarly,
              prepareTiles,
              pixelFormat,
            )
          : undefined
      base = createSingleAvifDecoder(inspection, limits, toneMap, prepared, pixelFormat)
    }
  }
  validateToneMapBytes(base.workingBytes, toneMap)

  let decoder = base.decoder
  if (prepare && decoder instanceof AvifFrameDecoder)
    decoder = await decoder.withRestoration(
      prepare,
      MAX_BOUNDED_AVIF_WORKING_BYTES - base.workingBytes,
    )
  if (gainMapApplies) {
    const gainMap = inspection.gainMap
    if (!gainMap) throw invalidInput('AVIF gain-map metadata is missing')
    if (!inspection.nclx) {
      throw unsupportedOperation('AVIF gain-map base color signaling is required')
    }
    let gain: AvifDecoderWorkingSet
    if (gainMap.gainMapItemType === 'av01') {
      const gainMapCoded = inspection.codedImages.find(
        (image) => image.itemId === gainMap.gainMapItemId && image.role === 'gain-map',
      )
      if (!gainMapCoded) throw invalidInput('AVIF gain-map image is not coded')
      gain = createCodedAvifDecoder(
        gainMapCoded,
        { x: 0, y: 0, width: gainMapCoded.width, height: gainMapCoded.height },
        gainMapCoded.nclx,
        limits,
      )
    } else {
      const grid = gainMap.grid
      if (!grid) throw invalidInput('AVIF gain-map grid description is missing')
      const color =
        grid.nclx ??
        inspection.codedImages.find(
          (image) => image.itemId === grid.itemIds[0] && image.role === 'gain-map',
        )?.nclx
      gain = createGainMapGridAvifDecoder(grid, inspection.codedImages, color, limits)
    }
    const resamplingBytes =
      base.decoder.width === gain.decoder.width && base.decoder.height === gain.decoder.height
        ? 0
        : base.decoder.width * 32 * 8 + gain.decoder.width * 8 + base.decoder.width * 10
    validateAvifWorkingBytes(base.workingBytes + gain.workingBytes + resamplingBytes)
    decoder = new AvifGainMapDecoder(
      base.decoder,
      gain.decoder,
      inspection.nclx,
      gainMap.alternateColor,
      gainMap.metadata,
    )
  }
  return finishAvifDecoder(
    decoder,
    inspection,
    metadata,
    gainMapApplies || options.preserveIcc === true,
  )
}

const finishAvifDecoder = (
  decoder: ImageDecoder,
  inspection: AvifItemLayout['info'],
  metadata: ImageMetadata,
  preserveIcc: boolean,
): ImageDecoder => {
  if (
    metadata.width !== inspection.displayRegion.width ||
    metadata.height !== inspection.displayRegion.height
  ) {
    throw invalidInput('AVIF clean-aperture metadata is inconsistent')
  }
  if (!inspection.colorTransform || preserveIcc) return decoder
  return decoder.pixelFormat === 'rgba16'
    ? new ColorManagedDecoder16(decoder, { kind: 'rgb', transform: inspection.colorTransform })
    : new ColorManagedDecoder(decoder, inspection.colorTransform)
}
