import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { Av1Obu, Av1SequenceHeader } from './av1.ts'
import { Av1BitReader, av1ObuType, av1RelativeDist, obuBelongsToOperatingPoint } from './av1.ts'

const MAX_TILE_WIDTH = 4096
const MAX_TILE_AREA = 4096 * 2304
const MAX_TILE_COLS = 64
const MAX_TILE_ROWS = 64
const MAX_SEGMENTS = 8
const SEGMENT_FEATURE_BITS = [8, 6, 6, 6, 6, 3, 0, 0] as const
const SEGMENT_FEATURE_LIMITS = [255, 63, 63, 63, 63, 7, 0, 0] as const
const SEGMENT_FEATURE_SIGNED = [true, true, true, true, true, false, false, false] as const

export interface Av1Tile {
  readonly column: number
  readonly data: Uint8Array
  readonly miColumnEnd: number
  readonly miColumnStart: number
  readonly miRowEnd: number
  readonly miRowStart: number
  readonly row: number
}

export interface Av1FilmGrainPoint {
  readonly scaling: number
  readonly value: number
}

export interface Av1FilmGrainParams {
  readonly arCoeffLag: number
  readonly arCoeffShift: number
  readonly arCoefficientsCb: readonly number[]
  readonly arCoefficientsCr: readonly number[]
  readonly arCoefficientsY: readonly number[]
  readonly cbLumaMult: number
  readonly cbMult: number
  readonly cbOffset: number
  readonly cbPoints: readonly Av1FilmGrainPoint[]
  readonly chromaScalingFromLuma: boolean
  readonly clipToRestrictedRange: boolean
  readonly crLumaMult: number
  readonly crMult: number
  readonly crOffset: number
  readonly crPoints: readonly Av1FilmGrainPoint[]
  readonly grainScaleShift: number
  readonly grainScaling: number
  readonly overlap: boolean
  readonly seed: number
  readonly yPoints: readonly Av1FilmGrainPoint[]
}

export type Av1FrameKind = 'key' | 'inter' | 'intra-only' | 'switch' | 'show-existing'

export interface Av1FrameHeaderSummary {
  readonly kind: Av1FrameKind
  readonly showFrame: boolean
}

interface Av1InterHeader {
  readonly referenceSelect: boolean
  readonly skipModePresent: boolean
  readonly skipModeFrames: readonly [number, number] | undefined
  readonly refFrameIdx: readonly number[]
  readonly primaryRefFrame: number
  readonly forceIntegerMv: boolean
  readonly allowHighPrecisionMv: boolean
  readonly interpolationFilter: 0 | 1 | 2 | 3 | 4
  readonly isMotionModeSwitchable: boolean
  readonly useRefFrameMvs: boolean
  readonly allowWarpedMotion: boolean
}

export interface Av1FrameHeader {
  readonly frameId: number
  readonly invalidSlots: number
  readonly showFrame: boolean
  readonly showableFrame: boolean
  readonly orderHint: number
  readonly refreshFrameFlags: number
  readonly disableFrameEndUpdateCdf: boolean
  readonly inter?: Av1InterHeader
  readonly allowIntrabc: boolean
  readonly allowScreenContentTools: boolean
  readonly allLossless: boolean
  readonly baseQuantizer: number
  readonly cdefBits: number
  readonly cdefDamping: number
  readonly cdefUvPrimaryStrengths: readonly number[]
  readonly cdefUvSecondaryStrengths: readonly number[]
  readonly cdefYPrimaryStrengths: readonly number[]
  readonly cdefYSecondaryStrengths: readonly number[]
  readonly codedLossless: boolean
  readonly deltaLfPresent: boolean
  readonly deltaQPresent: boolean
  readonly deltaQResolution: number
  readonly deltaUAc: number
  readonly deltaUDc: number
  readonly deltaVAc: number
  readonly deltaVDc: number
  readonly deltaYDc: number
  readonly disableCdfUpdate: boolean
  readonly frameHeight: number
  readonly filmGrain: Av1FilmGrainParams | undefined
  readonly frameWidth: number
  readonly headerBytes: number
  readonly loopFilterDeltaEnabled: boolean
  readonly loopFilterLevels: readonly number[]
  readonly loopFilterModeDeltas: readonly number[]
  readonly loopFilterRefDeltas: readonly number[]
  readonly loopFilterSharpness: number
  readonly qmU: number
  readonly qmV: number
  readonly qmY: number
  readonly reducedTransformSet: boolean
  readonly renderHeight: number
  readonly renderWidth: number
  readonly restorationTypes: readonly number[]
  readonly restorationUnitSizes: readonly number[]
  readonly segmentation: Av1Segmentation
  readonly tileColumns: number
  readonly tileRows: number
  readonly tileSizeBytes: number
  readonly transformMode: '4x4' | 'largest' | 'select'
  readonly superresDenominator: number
  readonly upscaledWidth: number
  readonly usingQMatrix: boolean
}

export interface Av1Frame {
  readonly header: Av1FrameHeader
  readonly tiles: readonly Av1Tile[]
}

interface TileLayout {
  readonly columnStarts: readonly number[]
  readonly columns: number
  readonly columnsLog2: number
  readonly rowStarts: readonly number[]
  readonly rows: number
  readonly rowsLog2: number
  readonly tileSizeBytes: number
}

interface Quantization {
  readonly base: number
  readonly uAc: number
  readonly uDc: number
  readonly vAc: number
  readonly vDc: number
  readonly yDc: number
  readonly qmU: number
  readonly qmV: number
  readonly qmY: number
  readonly usingQMatrix: boolean
}

export interface Av1Segmentation {
  readonly enabled: boolean
  readonly featureData: readonly (readonly number[])[]
  readonly featureEnabled: readonly (readonly boolean[])[]
  readonly lastActiveId: number
  readonly preSkip: boolean
}

const tileLog2 = (blockSize: number, target: number): number => {
  let value = 0
  while (blockSize * 2 ** value < target) value += 1
  return value
}

const readDeltaQuantizer = (reader: Av1BitReader): number =>
  reader.readBit() === 1 ? reader.readSigned(7) : 0

const parseQuantization = (reader: Av1BitReader, sequence: Av1SequenceHeader): Quantization => {
  const base = reader.readBits(8)
  const yDc = readDeltaQuantizer(reader)
  let uDc = 0
  let uAc = 0
  let vDc = 0
  let vAc = 0
  if (!sequence.monochrome) {
    const differentUv = sequence.separateUvDeltaQ && reader.readBit() === 1
    uDc = readDeltaQuantizer(reader)
    uAc = readDeltaQuantizer(reader)
    if (differentUv) {
      vDc = readDeltaQuantizer(reader)
      vAc = readDeltaQuantizer(reader)
    } else {
      vDc = uDc
      vAc = uAc
    }
  }
  const usingQMatrix = reader.readBit() === 1
  let qmY = 15
  let qmU = 15
  let qmV = 15
  if (usingQMatrix) {
    qmY = reader.readBits(4)
    qmU = reader.readBits(4)
    qmV = sequence.separateUvDeltaQ ? reader.readBits(4) : qmU
  }
  return { base, yDc, uDc, uAc, vDc, vAc, usingQMatrix, qmY, qmU, qmV }
}

const parseSegmentation = (reader: Av1BitReader, hasPrimaryReference: boolean): Av1Segmentation => {
  const enabled = reader.readBit() === 1
  if (enabled && hasPrimaryReference)
    throw unsupportedOperation('AV1 segmentation with a primary reference is not supported')
  const featureEnabled: boolean[][] = Array.from({ length: MAX_SEGMENTS }, () =>
    Array.from({ length: SEGMENT_FEATURE_BITS.length }, () => false),
  )
  const featureData: number[][] = Array.from({ length: MAX_SEGMENTS }, () =>
    Array.from({ length: SEGMENT_FEATURE_BITS.length }, () => 0),
  )
  if (!enabled) {
    return { enabled, featureEnabled, featureData, lastActiveId: 0, preSkip: false }
  }

  for (let segment = 0; segment < MAX_SEGMENTS; segment += 1) {
    const enabledFeatures = featureEnabled[segment]
    const featureValues = featureData[segment]
    if (!enabledFeatures || !featureValues) {
      throw invalidInput('AV1 segmentation state is invalid')
    }
    for (let feature = 0; feature < SEGMENT_FEATURE_BITS.length; feature += 1) {
      const active = reader.readBit() === 1
      enabledFeatures[feature] = active
      if (!active) continue
      const bits = SEGMENT_FEATURE_BITS[feature] ?? 0
      const value = SEGMENT_FEATURE_SIGNED[feature]
        ? reader.readSigned(bits + 1)
        : reader.readBits(bits)
      const limit = SEGMENT_FEATURE_LIMITS[feature] ?? 0
      featureValues[feature] = Math.max(-limit, Math.min(limit, value))
    }
  }
  let lastActiveId = 0
  let preSkip = false
  for (let segment = 0; segment < MAX_SEGMENTS; segment += 1) {
    for (let feature = 0; feature < SEGMENT_FEATURE_BITS.length; feature += 1) {
      if (featureEnabled[segment]?.[feature] !== true) continue
      lastActiveId = segment
      if (feature >= 5) preSkip = true
    }
  }
  return { enabled, featureEnabled, featureData, lastActiveId, preSkip }
}

const parseTileLayout = (
  reader: Av1BitReader,
  sequence: Av1SequenceHeader,
  miColumns: number,
  miRows: number,
): TileLayout => {
  const shift = sequence.use128x128Superblock ? 5 : 4
  const size = shift + 2
  const sbColumns = sequence.use128x128Superblock ? (miColumns + 31) >> 5 : (miColumns + 15) >> 4
  const sbRows = sequence.use128x128Superblock ? (miRows + 31) >> 5 : (miRows + 15) >> 4
  const maxTileWidthSb = MAX_TILE_WIDTH >> size
  let maxTileAreaSb = MAX_TILE_AREA >> (2 * size)
  const minimumColumnLog2 = tileLog2(maxTileWidthSb, sbColumns)
  const maximumColumnLog2 = tileLog2(1, Math.min(sbColumns, MAX_TILE_COLS))
  const maximumRowLog2 = tileLog2(1, Math.min(sbRows, MAX_TILE_ROWS))
  const minimumTilesLog2 = Math.max(minimumColumnLog2, tileLog2(maxTileAreaSb, sbRows * sbColumns))
  const columnStarts: number[] = []
  const rowStarts: number[] = []
  let columnsLog2: number
  let rowsLog2: number

  if (reader.readBit() === 1) {
    columnsLog2 = minimumColumnLog2
    while (columnsLog2 < maximumColumnLog2 && reader.readBit() === 1) columnsLog2 += 1
    const tileWidthSb = Math.ceil(sbColumns / 2 ** columnsLog2)
    for (let start = 0; start < sbColumns; start += tileWidthSb) columnStarts.push(start << shift)
    columnStarts.push(miColumns)

    rowsLog2 = Math.max(minimumTilesLog2 - columnsLog2, 0)
    while (rowsLog2 < maximumRowLog2 && reader.readBit() === 1) rowsLog2 += 1
    const tileHeightSb = Math.ceil(sbRows / 2 ** rowsLog2)
    for (let start = 0; start < sbRows; start += tileHeightSb) rowStarts.push(start << shift)
    rowStarts.push(miRows)
  } else {
    let start = 0
    let widest = 0
    while (start < sbColumns) {
      columnStarts.push(start << shift)
      const width = reader.readNonSymmetric(Math.min(sbColumns - start, maxTileWidthSb)) + 1
      widest = Math.max(widest, width)
      start += width
    }
    columnStarts.push(miColumns)
    columnsLog2 = tileLog2(1, columnStarts.length - 1)
    maxTileAreaSb =
      minimumTilesLog2 > 0 ? (sbRows * sbColumns) >> (minimumTilesLog2 + 1) : sbRows * sbColumns
    const maxTileHeightSb = Math.max(Math.floor(maxTileAreaSb / widest), 1)
    start = 0
    while (start < sbRows) {
      rowStarts.push(start << shift)
      start += reader.readNonSymmetric(Math.min(sbRows - start, maxTileHeightSb)) + 1
    }
    rowStarts.push(miRows)
    rowsLog2 = tileLog2(1, rowStarts.length - 1)
  }

  const columns = columnStarts.length - 1
  const rows = rowStarts.length - 1
  let tileSizeBytes = 0
  if (columnsLog2 > 0 || rowsLog2 > 0) {
    reader.readBits(columnsLog2 + rowsLog2)
    tileSizeBytes = reader.readBits(2) + 1
  }
  return {
    columnStarts,
    columns,
    columnsLog2,
    rowStarts,
    rows,
    rowsLog2,
    tileSizeBytes,
  }
}

const parseLoopFilter = (
  reader: Av1BitReader,
  planes: number,
  codedLossless: boolean,
  allowIntrabc: boolean,
  primary: Av1FrameHeader | undefined,
): LoopFilterConfiguration => {
  const levels = [0, 0, 0, 0]
  const inherited = codedLossless || allowIntrabc ? undefined : primary
  const refDeltas = inherited?.loopFilterRefDeltas.slice() ?? [1, 0, 0, 0, -1, 0, -1, -1]
  const modeDeltas = inherited?.loopFilterModeDeltas.slice() ?? [0, 0]
  if (codedLossless || allowIntrabc) {
    return { levels, sharpness: 0, deltaEnabled: false, refDeltas, modeDeltas }
  }
  levels[0] = reader.readBits(6)
  levels[1] = reader.readBits(6)
  if (planes > 1 && (levels[0] !== 0 || levels[1] !== 0)) {
    levels[2] = reader.readBits(6)
    levels[3] = reader.readBits(6)
  }
  const sharpness = reader.readBits(3)
  const deltaEnabled = reader.readBit() === 1
  if (!deltaEnabled || reader.readBit() === 0) {
    return { levels, sharpness, deltaEnabled, refDeltas, modeDeltas }
  }
  for (let index = 0; index < refDeltas.length; index += 1) {
    if (reader.readBit() === 1) refDeltas[index] = reader.readSigned(7)
  }
  for (let index = 0; index < modeDeltas.length; index += 1) {
    if (reader.readBit() === 1) modeDeltas[index] = reader.readSigned(7)
  }
  return { levels, sharpness, deltaEnabled, refDeltas, modeDeltas }
}

const parseCdef = (
  reader: Av1BitReader,
  sequence: Av1SequenceHeader,
  planes: number,
  codedLossless: boolean,
  allowIntrabc: boolean,
): CdefConfiguration => {
  if (codedLossless || allowIntrabc || !sequence.enableCdef) {
    return {
      bits: 0,
      damping: 3,
      yPrimaryStrengths: [0],
      ySecondaryStrengths: [0],
      uvPrimaryStrengths: [0],
      uvSecondaryStrengths: [0],
    }
  }
  const damping = reader.readBits(2) + 3
  const bits = reader.readBits(2)
  const yPrimaryStrengths: number[] = []
  const ySecondaryStrengths: number[] = []
  const uvPrimaryStrengths: number[] = []
  const uvSecondaryStrengths: number[] = []
  for (let index = 0; index < 2 ** bits; index += 1) {
    yPrimaryStrengths.push(reader.readBits(4))
    const ySecondary = reader.readBits(2)
    ySecondaryStrengths.push(ySecondary === 3 ? 4 : ySecondary)
    if (planes > 1) {
      uvPrimaryStrengths.push(reader.readBits(4))
      const uvSecondary = reader.readBits(2)
      uvSecondaryStrengths.push(uvSecondary === 3 ? 4 : uvSecondary)
    }
  }
  return {
    bits,
    damping,
    yPrimaryStrengths,
    ySecondaryStrengths,
    uvPrimaryStrengths,
    uvSecondaryStrengths,
  }
}

interface RestorationConfiguration {
  readonly types: readonly number[]
  readonly unitSizes: readonly number[]
}

interface LoopFilterConfiguration {
  readonly deltaEnabled: boolean
  readonly levels: readonly number[]
  readonly modeDeltas: readonly number[]
  readonly refDeltas: readonly number[]
  readonly sharpness: number
}

interface CdefConfiguration {
  readonly bits: number
  readonly damping: number
  readonly uvPrimaryStrengths: readonly number[]
  readonly uvSecondaryStrengths: readonly number[]
  readonly yPrimaryStrengths: readonly number[]
  readonly ySecondaryStrengths: readonly number[]
}

const parseRestoration = (
  reader: Av1BitReader,
  sequence: Av1SequenceHeader,
  planes: number,
  allLossless: boolean,
  allowIntrabc: boolean,
): RestorationConfiguration => {
  if (allLossless || allowIntrabc || !sequence.enableRestoration) {
    return {
      types: Array.from({ length: planes }, () => 0),
      unitSizes: Array.from({ length: planes }, () => 256),
    }
  }
  const remappedTypes = [0, 3, 1, 2] as const
  const types = Array.from({ length: planes }, () => remappedTypes[reader.readBits(2)] ?? 0)
  const usesRestoration = types.some((type) => type !== 0)
  const usesChromaRestoration = types.slice(1).some((type) => type !== 0)
  let lumaUnitSize = 64
  let chromaUnitSize = 64
  if (usesRestoration) {
    let shift = reader.readBit()
    if (sequence.use128x128Superblock) shift += 1
    else if (shift === 1) shift += reader.readBit()
    lumaUnitSize = 256 >> (2 - shift)
    chromaUnitSize = lumaUnitSize
    if (sequence.chromaSubsampling === '420' && usesChromaRestoration) {
      chromaUnitSize >>= reader.readBit()
    }
  }
  return {
    types,
    unitSizes: Array.from({ length: planes }, (_value, plane) =>
      plane === 0 ? lumaUnitSize : chromaUnitSize,
    ),
  }
}

const parseFilmGrainPoints = (
  reader: Av1BitReader,
  count: number,
  maximum: number,
  plane: string,
): readonly Av1FilmGrainPoint[] => {
  if (count > maximum) throw invalidInput(`AV1 film-grain ${plane} point count is invalid`)
  const points: Av1FilmGrainPoint[] = []
  for (let index = 0; index < count; index += 1) {
    const value = reader.readBits(8)
    const scaling = reader.readBits(8)
    if (index > 0 && value <= (points[index - 1]?.value ?? -1)) {
      throw invalidInput(`AV1 film-grain ${plane} points are not strictly increasing`)
    }
    points.push({ value, scaling })
  }
  return points
}

const parseFilmGrain = (
  reader: Av1BitReader,
  sequence: Av1SequenceHeader,
  inter: Av1InterHeader | undefined,
  references: Av1ReferenceHeaders | undefined,
): Av1FilmGrainParams | undefined => {
  if (!sequence.filmGrainParamsPresent || reader.readBit() === 0) return undefined
  const seed = reader.readBits(16)
  if (inter && reader.readBit() === 0) {
    // film_grain_params_ref_idx indexes a slot, not the seven-entry reference list.
    const slot = reader.readBits(3)
    const saved = references?.[slot]?.filmGrain
    if (!saved || !inter.refFrameIdx.includes(slot)) {
      throw invalidInput('AV1 film-grain parameters refer to an unavailable reference')
    }
    return { ...saved, seed }
  }
  const yPoints = parseFilmGrainPoints(reader, reader.readBits(4), 14, 'luma')
  const chromaScalingFromLuma = !sequence.monochrome && reader.readBit() === 1
  let cbPoints: readonly Av1FilmGrainPoint[] = []
  let crPoints: readonly Av1FilmGrainPoint[] = []
  if (
    !sequence.monochrome &&
    !chromaScalingFromLuma &&
    !(sequence.chromaSubsampling === '420' && yPoints.length === 0)
  ) {
    cbPoints = parseFilmGrainPoints(reader, reader.readBits(4), 10, 'Cb')
    crPoints = parseFilmGrainPoints(reader, reader.readBits(4), 10, 'Cr')
  }
  const grainScaling = reader.readBits(2) + 8
  const arCoeffLag = reader.readBits(2)
  const lumaCoefficientCount = 2 * arCoeffLag * (arCoeffLag + 1)
  const chromaCoefficientCount = lumaCoefficientCount + (yPoints.length > 0 ? 1 : 0)
  const readCoefficients = (count: number, present: boolean): readonly number[] => {
    if (!present) return []
    return Array.from({ length: count }, () => reader.readBits(8) - 128)
  }
  const arCoefficientsY = readCoefficients(lumaCoefficientCount, yPoints.length > 0)
  const arCoefficientsCb = readCoefficients(
    chromaCoefficientCount,
    chromaScalingFromLuma || cbPoints.length > 0,
  )
  const arCoefficientsCr = readCoefficients(
    chromaCoefficientCount,
    chromaScalingFromLuma || crPoints.length > 0,
  )
  const arCoeffShift = reader.readBits(2) + 6
  const grainScaleShift = reader.readBits(2)
  const cbMult = cbPoints.length > 0 ? reader.readBits(8) : 128
  const cbLumaMult = cbPoints.length > 0 ? reader.readBits(8) : 128
  const cbOffset = cbPoints.length > 0 ? reader.readBits(9) : 256
  const crMult = crPoints.length > 0 ? reader.readBits(8) : 128
  const crLumaMult = crPoints.length > 0 ? reader.readBits(8) : 128
  const crOffset = crPoints.length > 0 ? reader.readBits(9) : 256
  return {
    seed,
    yPoints,
    cbPoints,
    crPoints,
    chromaScalingFromLuma,
    grainScaling,
    arCoeffLag,
    arCoefficientsY,
    arCoefficientsCb,
    arCoefficientsCr,
    arCoeffShift,
    grainScaleShift,
    cbMult,
    cbLumaMult,
    cbOffset,
    crMult,
    crLumaMult,
    crOffset,
    overlap: reader.readBit() === 1,
    clipToRestrictedRange: reader.readBit() === 1,
  }
}

const littleEndian = (data: Uint8Array, offset: number, bytes: number): number => {
  let value = 0
  for (let index = 0; index < bytes; index += 1) {
    const byte = data[offset + index]
    if (byte === undefined) throw invalidInput('AV1 tile size is truncated')
    value += byte * 2 ** (index * 8)
  }
  return value
}

export const inspectAv1FrameHeader = (
  sequence: Av1SequenceHeader,
  data: Uint8Array,
): Av1FrameHeaderSummary => {
  if (sequence.reducedStillPictureHeader) return { kind: 'key', showFrame: true }
  const reader = new Av1BitReader(data)
  if (reader.readBit() === 1) return { kind: 'show-existing', showFrame: true }
  const frameType = reader.readBits(2)
  const kinds: readonly Av1FrameKind[] = ['key', 'inter', 'intra-only', 'switch']
  const kind = kinds[frameType]
  if (!kind) throw invalidInput(`Invalid AV1 frame type ${frameType}`)
  return { kind, showFrame: reader.readBit() === 1 }
}

type Av1ReferenceHeaders = readonly (Av1FrameHeader | undefined)[]

const interReferences = (
  reader: Av1BitReader,
  sequence: Av1SequenceHeader,
  references: Av1ReferenceHeaders,
  errorResilient: boolean,
  frameSizeOverride: boolean,
  frameId: number,
  invalidSlots: number,
) => {
  const refFrameIdx: number[] = []
  const headers: Av1FrameHeader[] = []
  if (sequence.enableOrderHint && reader.readBit() === 1) {
    throw unsupportedOperation('AV1 short reference signaling is not supported')
  }
  // LAST through ALTREF may alias slots. The primary reference indexes this
  // seven-entry list, whereas show_existing_frame indexes the eight slots.
  for (let index = 0; index < 7; index++) {
    const slot = reader.readBits(3)
    const reference = references[slot]
    if (!reference || invalidSlots & (1 << slot))
      throw invalidInput(`AV1 inter frame refers to missing slot ${slot}`)
    if (sequence.frameIdNumbersPresent) {
      const delta = reader.readBits(sequence.deltaFrameIdBits) + 1
      if (((frameId - delta) & ((1 << sequence.frameIdBits) - 1)) !== reference.frameId)
        throw invalidInput(`AV1 frame ID does not match reference slot ${slot}`)
    }
    refFrameIdx.push(slot)
    headers.push(reference)
  }
  let sizeReference: Av1FrameHeader | undefined
  if (frameSizeOverride && !errorResilient) {
    for (const header of headers) {
      if (reader.readBit() === 1) {
        sizeReference = header
        break
      }
    }
  }
  return { refFrameIdx, headers, sizeReference }
}

// The skip-mode flag exists only if AV1 can form a pair: one reference
// on either side of this frame, or two distinct earlier order hints.
const skipModePair = (
  references: readonly Av1FrameHeader[],
  orderHint: number,
  bits: number,
): readonly [number, number] | undefined => {
  if (!bits) return undefined
  let forward = -1
  let backward = -1
  for (const [index, { orderHint: hint }] of references.entries()) {
    const distance = av1RelativeDist(hint, orderHint, bits)
    if (
      distance > 0 &&
      (backward < 0 || av1RelativeDist(hint, references[backward]?.orderHint ?? 0, bits) < 0)
    )
      backward = index
    if (
      distance < 0 &&
      (forward < 0 || av1RelativeDist(hint, references[forward]?.orderHint ?? 0, bits) > 0)
    )
      forward = index
  }
  const first = references[forward]
  if (!first) return undefined
  let other = backward
  if (other < 0) {
    for (const [index, { orderHint: hint }] of references.entries()) {
      if (av1RelativeDist(hint, first.orderHint, bits) >= 0) continue
      if (other < 0 || av1RelativeDist(hint, references[other]?.orderHint ?? 0, bits) > 0)
        other = index
    }
  }
  if (other < 0) return undefined
  // Reference identifiers start at LAST_FRAME (1), independent of slot numbers.
  return [1 + Math.min(forward, other), 1 + Math.max(forward, other)]
}

export const parseAv1Frame = (
  sequence: Av1SequenceHeader,
  data: Uint8Array,
  tileGroups?: readonly Uint8Array[],
  layer: Pick<Av1Obu, 'spatialId' | 'temporalId'> = { spatialId: 0, temporalId: 0 },
  references?: Av1ReferenceHeaders,
): Av1Frame => {
  const reader = new Av1BitReader(data)
  let isInter = false
  let showFrame = true
  let showableFrame = false
  let errorResilient = true
  if (!sequence.reducedStillPictureHeader) {
    if (reader.readBit() === 1) {
      throw unsupportedOperation('AV1 show-existing-frame headers are not supported')
    }
    const frameType = reader.readBits(2)
    isInter = frameType === 1 && references !== undefined
    showFrame = reader.readBit() === 1
    if (!showFrame && !references)
      throw unsupportedOperation('Hidden AV1 frames require a timed sequence')
    if (frameType !== 0 && !isInter) {
      throw unsupportedOperation(
        references
          ? 'AV1 animations require a key or inter frame'
          : 'Non-reduced AV1 images must use a shown key frame',
      )
    }
    if ((isInter || !showFrame) && sequence.stillPicture)
      throw invalidInput('An AV1 still picture must be a shown key frame')
    if (showFrame && sequence.framePresentationTimeBits > 0)
      reader.readBits(sequence.framePresentationTimeBits)
    showableFrame = showFrame ? isInter : reader.readBit() === 1
    if (isInter || !showFrame) errorResilient = reader.readBit() === 1
  }
  const disableCdfUpdate = reader.readBit() === 1
  const allowScreenContentTools =
    sequence.forceScreenContentTools === 2
      ? reader.readBit() === 1
      : sequence.forceScreenContentTools === 1
  const forceIntegerMv =
    allowScreenContentTools &&
    (sequence.forceIntegerMv === 2 ? reader.readBit() === 1 : sequence.forceIntegerMv === 1)
  const frameId = sequence.frameIdNumbersPresent ? reader.readBits(sequence.frameIdBits) : 0
  let frameSizeOverride = false
  let orderHint = 0
  let primaryRefFrame = 7
  if (!sequence.reducedStillPictureHeader) {
    frameSizeOverride = reader.readBit() === 1
    if (sequence.orderHintBits > 0) orderHint = reader.readBits(sequence.orderHintBits)
    if (isInter && !errorResilient) primaryRefFrame = reader.readBits(3)
    if (sequence.decoderModelInfoPresent && reader.readBit() === 1) {
      for (const point of sequence.operatingPoints) {
        if (point.decoderModelPresent && obuBelongsToOperatingPoint(layer, point.idc)) {
          reader.readBits(sequence.bufferRemovalTimeBits)
        }
      }
    }
  }

  const refreshFrameFlags = isInter || !showFrame ? reader.readBits(8) : 0xff
  // A slot that aged out of the modular ID window, or has a mismatched
  // order hint, stays invalid until a later picture refreshes it.
  let invalidSlots = 0
  if (sequence.frameIdNumbersPresent && references) {
    const idMask = (1 << sequence.frameIdBits) - 1
    for (let slot = 0; slot < 8; slot++) {
      const reference = references[slot]
      if (reference && ((frameId - reference.frameId) & idMask) > 1 << sequence.deltaFrameIdBits)
        invalidSlots |= 1 << slot
    }
  }
  if ((isInter || refreshFrameFlags !== 0xff) && errorResilient && sequence.enableOrderHint) {
    for (let slot = 0; slot < 8; slot++) {
      if (reader.readBits(sequence.orderHintBits) !== references?.[slot]?.orderHint)
        invalidSlots |= 1 << slot
    }
  }
  const refs =
    isInter && references
      ? interReferences(
          reader,
          sequence,
          references,
          errorResilient,
          frameSizeOverride,
          frameId,
          invalidSlots,
        )
      : undefined
  const sizeReference = refs?.sizeReference
  let frameWidth =
    sizeReference?.upscaledWidth ??
    (frameSizeOverride ? reader.readBits(sequence.frameWidthBits) + 1 : sequence.maxFrameWidth)
  const frameHeight =
    sizeReference?.frameHeight ??
    (frameSizeOverride ? reader.readBits(sequence.frameHeightBits) + 1 : sequence.maxFrameHeight)
  if (frameWidth > sequence.maxFrameWidth || frameHeight > sequence.maxFrameHeight) {
    throw invalidInput('AV1 frame dimensions exceed the sequence maximum')
  }
  const upscaledWidth = frameWidth
  let superresDenominator = 8
  if (sequence.enableSuperres && reader.readBit() === 1) {
    superresDenominator = reader.readBits(3) + 9
    frameWidth = Math.floor((upscaledWidth * 8 + superresDenominator / 2) / superresDenominator)
  }
  const miColumns = 2 * ((frameWidth + 7) >> 3)
  const miRows = 2 * ((frameHeight + 7) >> 3)
  const differentRenderSize = !sizeReference && reader.readBit() === 1
  const renderWidth =
    sizeReference?.renderWidth ?? (differentRenderSize ? reader.readBits(16) + 1 : upscaledWidth)
  const renderHeight =
    sizeReference?.renderHeight ?? (differentRenderSize ? reader.readBits(16) + 1 : frameHeight)
  const allowIntrabc =
    !isInter && allowScreenContentTools && upscaledWidth === frameWidth && reader.readBit() === 1
  let allowHighPrecisionMv = false
  let interpolationFilter: Av1InterHeader['interpolationFilter'] = 4
  let isMotionModeSwitchable = false
  let useRefFrameMvs = false
  if (refs) {
    if (frameWidth !== upscaledWidth) {
      throw unsupportedOperation('AV1 inter super-resolution is not supported')
    }
    for (const reference of refs.headers) {
      if (reference.upscaledWidth === frameWidth && reference.frameHeight === frameHeight) continue
      if (!layer.spatialId)
        throw unsupportedOperation('AV1 scaled inter references require a spatial layer')
      if (
        reference.upscaledWidth > 2 * frameWidth ||
        reference.frameHeight > 2 * frameHeight ||
        16 * reference.upscaledWidth < frameWidth ||
        16 * reference.frameHeight < frameHeight
      )
        throw invalidInput('AV1 spatial reference dimensions exceed the supported scale range')
    }
    allowHighPrecisionMv = !forceIntegerMv && reader.readBit() === 1
    if (reader.readBit() === 0) {
      const filter = ([0, 1, 2, 3] as const)[reader.readBits(2)]
      if (filter === undefined) throw invalidInput('Invalid AV1 interpolation filter')
      interpolationFilter = filter
    }
    isMotionModeSwitchable = reader.readBit() === 1
    useRefFrameMvs = !errorResilient && sequence.enableReferenceFrameMvs && reader.readBit() === 1
  }
  const disableFrameEndUpdateCdf =
    sequence.reducedStillPictureHeader || disableCdfUpdate || reader.readBit() === 1
  const layout = parseTileLayout(reader, sequence, miColumns, miRows)
  const quantization = parseQuantization(reader, sequence)
  // With PRIMARY_REF_NONE, the map and feature data are both explicit.
  const segmentation = parseSegmentation(reader, isInter && primaryRefFrame !== 7)
  let deltaQPresent = false
  let deltaQResolution = 0
  let deltaLfPresent = false
  if (quantization.base > 0) {
    deltaQPresent = reader.readBit() === 1
    if (deltaQPresent) {
      deltaQResolution = reader.readBits(2)
      if (!allowIntrabc) deltaLfPresent = reader.readBit() === 1
      if (deltaLfPresent) {
        if (isInter) throw unsupportedOperation('AV1 inter delta loop filters are not supported')
        reader.readBits(2)
        reader.readBit()
      }
    }
  }

  let codedLossless = true
  for (let segment = 0; segment < MAX_SEGMENTS; segment += 1) {
    const segmentDelta =
      segmentation.featureEnabled[segment]?.[0] === true
        ? (segmentation.featureData[segment]?.[0] ?? 0)
        : 0
    const quantizer = Math.max(0, Math.min(255, quantization.base + segmentDelta))
    if (
      quantizer !== 0 ||
      quantization.yDc !== 0 ||
      quantization.uDc !== 0 ||
      quantization.uAc !== 0 ||
      quantization.vDc !== 0 ||
      quantization.vAc !== 0
    ) {
      codedLossless = false
    }
  }
  const allLossless = codedLossless && frameWidth === upscaledWidth
  const planes = sequence.monochrome ? 1 : 3
  const loopFilter = parseLoopFilter(
    reader,
    planes,
    codedLossless,
    allowIntrabc,
    refs?.headers[primaryRefFrame],
  )
  const cdef = parseCdef(reader, sequence, planes, codedLossless, allowIntrabc)
  const restoration = parseRestoration(reader, sequence, planes, allLossless, allowIntrabc)
  const transformMode = codedLossless ? '4x4' : reader.readBit() === 1 ? 'select' : 'largest'
  let inter: Av1InterHeader | undefined
  if (refs) {
    const referenceSelect = reader.readBit() === 1
    const pair = referenceSelect
      ? skipModePair(refs.headers, orderHint, sequence.orderHintBits)
      : undefined
    const skipModePresent = pair !== undefined && reader.readBit() === 1
    const allowWarpedMotion =
      !errorResilient && sequence.enableWarpedMotion && reader.readBit() === 1
    inter = {
      referenceSelect,
      skipModePresent,
      skipModeFrames: skipModePresent ? pair : undefined,
      refFrameIdx: refs.refFrameIdx,
      primaryRefFrame,
      forceIntegerMv,
      allowHighPrecisionMv,
      interpolationFilter,
      isMotionModeSwitchable,
      useRefFrameMvs,
      allowWarpedMotion,
    }
  }
  const reducedTransformSet = reader.readBit() === 1
  if (isInter && reader.readBits(7) !== 0) {
    throw unsupportedOperation('AV1 non-identity global motion is not supported')
  }
  const filmGrain =
    showFrame || showableFrame ? parseFilmGrain(reader, sequence, inter, references) : undefined
  if (tileGroups === undefined) reader.alignToByte()
  else reader.readTrailingBits()
  const headerBytes = reader.bytePosition

  const tilePayloads = tileGroups ?? [data.subarray(headerBytes)]
  if (tilePayloads.length === 0) throw invalidInput('AV1 frame has no tile groups')
  const tileCount = layout.columns * layout.rows
  const tileBits = layout.columnsLog2 + layout.rowsLog2
  const tiles: Av1Tile[] = []
  let expectedTile = 0
  for (const tilePayload of tilePayloads) {
    const tileReader = new Av1BitReader(tilePayload)
    const hasRange = tileCount > 1 && tileReader.readBit() === 1
    const tileStart = hasRange ? tileReader.readBits(tileBits) : 0
    const tileEnd = hasRange ? tileReader.readBits(tileBits) : tileCount - 1
    if (tileStart !== expectedTile || tileEnd < tileStart || tileEnd >= tileCount) {
      throw invalidInput(
        `AV1 tile group ${tileStart}-${tileEnd} does not continue at tile ${expectedTile} of ${tileCount}`,
      )
    }
    tileReader.alignToByte()
    let offset = tileReader.bytePosition
    for (let tile = tileStart; tile <= tileEnd; tile += 1) {
      let length = tilePayload.byteLength - offset
      if (tile !== tileEnd) {
        length = littleEndian(tilePayload, offset, layout.tileSizeBytes) + 1
        offset += layout.tileSizeBytes
      }
      const end = offset + length
      if (length < 1 || end > tilePayload.byteLength) {
        throw invalidInput('AV1 tile payload is truncated')
      }
      const row = Math.floor(tile / layout.columns)
      const column = tile % layout.columns
      const miRowStart = layout.rowStarts[row]
      const miRowEnd = layout.rowStarts[row + 1]
      const miColumnStart = layout.columnStarts[column]
      const miColumnEnd = layout.columnStarts[column + 1]
      if (
        miRowStart === undefined ||
        miRowEnd === undefined ||
        miColumnStart === undefined ||
        miColumnEnd === undefined
      ) {
        throw invalidInput('AV1 tile boundaries are invalid')
      }
      tiles.push({
        row,
        column,
        miRowStart,
        miRowEnd,
        miColumnStart,
        miColumnEnd,
        data: tilePayload.subarray(offset, end),
      })
      offset = end
    }
    if (offset !== tilePayload.byteLength) throw invalidInput('AV1 tile group has trailing data')
    expectedTile = tileEnd + 1
  }
  if (expectedTile !== tileCount) throw invalidInput('AV1 frame is missing tile groups')

  return {
    header: {
      frameId,
      invalidSlots,
      showFrame,
      showableFrame,
      orderHint,
      refreshFrameFlags,
      disableFrameEndUpdateCdf,
      ...(inter ? { inter } : {}),
      frameWidth,
      frameHeight,
      upscaledWidth,
      superresDenominator,
      usingQMatrix: quantization.usingQMatrix,
      qmY: quantization.qmY,
      qmU: quantization.qmU,
      qmV: quantization.qmV,
      renderWidth,
      renderHeight,
      headerBytes,
      disableCdfUpdate,
      allowScreenContentTools,
      allowIntrabc,
      baseQuantizer: quantization.base,
      deltaYDc: quantization.yDc,
      deltaUDc: quantization.uDc,
      deltaUAc: quantization.uAc,
      deltaVDc: quantization.vDc,
      deltaVAc: quantization.vAc,
      segmentation,
      deltaQPresent,
      deltaQResolution,
      deltaLfPresent,
      codedLossless,
      allLossless,
      cdefBits: cdef.bits,
      cdefDamping: cdef.damping,
      cdefYPrimaryStrengths: cdef.yPrimaryStrengths,
      cdefYSecondaryStrengths: cdef.ySecondaryStrengths,
      cdefUvPrimaryStrengths: cdef.uvPrimaryStrengths,
      cdefUvSecondaryStrengths: cdef.uvSecondaryStrengths,
      loopFilterLevels: loopFilter.levels,
      loopFilterSharpness: loopFilter.sharpness,
      loopFilterDeltaEnabled: loopFilter.deltaEnabled,
      loopFilterRefDeltas: loopFilter.refDeltas,
      loopFilterModeDeltas: loopFilter.modeDeltas,
      restorationTypes: restoration.types,
      restorationUnitSizes: restoration.unitSizes,
      transformMode,
      reducedTransformSet,
      filmGrain,
      tileColumns: layout.columns,
      tileRows: layout.rows,
      tileSizeBytes: layout.tileSizeBytes,
    },
    tiles,
  }
}

// Validate order while collecting payload views. Searching the full list for
// each tile group would make a long OBU sequence quadratic.
const frameUnit = (obus: readonly Av1Obu[]) => {
  let header: Av1Obu | undefined
  let groups: Uint8Array[] | undefined
  for (const obu of obus) {
    if (obu.type === av1ObuType.frame || obu.type === av1ObuType.frameHeader) {
      if (header) throw unsupportedOperation('Multiple AV1 frames per sample are not supported')
      header = obu
      if (obu.type === av1ObuType.frameHeader) groups = []
    } else if (obu.type === av1ObuType.tileGroup) {
      if (!header || !groups)
        throw invalidInput('AV1 tile-group OBUs must follow the frame-header OBU')
      if (obu.spatialId !== header.spatialId || obu.temporalId !== header.temporalId) {
        throw invalidInput('AV1 tile-group OBU does not match its frame-header layer')
      }
      groups.push(obu.payload)
    } else if (obu.type === av1ObuType.tileList || obu.type === av1ObuType.redundantFrameHeader) {
      throw unsupportedOperation('AV1 tile lists and redundant frame headers are not supported')
    } else if (header && obu.type === av1ObuType.temporalDelimiter) {
      throw unsupportedOperation('Multiple AV1 temporal units per sample are not supported')
    }
  }
  if (!header) throw invalidInput('AV1 frame header is missing')
  return { header, groups }
}

export const parseAv1FrameObus = (
  sequence: Av1SequenceHeader,
  obus: readonly Av1Obu[],
): Av1Frame => {
  const { header, groups } = frameUnit(obus)
  return parseAv1Frame(sequence, header.payload, groups, header)
}

export const parseAv1AnimationFrame = (
  sequence: Av1SequenceHeader,
  obus: readonly Av1Obu[],
  references: Av1ReferenceHeaders,
): Av1Frame | { readonly showExisting: number } => {
  const { header, groups } = frameUnit(obus)
  if (!sequence.reducedStillPictureHeader && header.type === av1ObuType.frameHeader) {
    const reader = new Av1BitReader(header.payload)
    if (reader.readBit() === 1) {
      if (sequence.stillPicture) throw invalidInput('An AV1 still picture cannot show a reference')
      if (groups?.length) throw invalidInput('An AV1 show-existing frame cannot have tile groups')
      const showExisting = reader.readBits(3)
      if (sequence.framePresentationTimeBits > 0)
        reader.readBits(sequence.framePresentationTimeBits)
      if (
        sequence.frameIdNumbersPresent &&
        reader.readBits(sequence.frameIdBits) !== references[showExisting]?.frameId
      )
        throw invalidInput('AV1 display frame ID does not match the requested slot')
      reader.readTrailingBits()
      if (!references[showExisting]?.showableFrame) {
        throw invalidInput(`AV1 slot ${showExisting} has no showable frame`)
      }
      return { showExisting }
    }
  }
  return parseAv1Frame(sequence, header.payload, groups, header, references)
}
