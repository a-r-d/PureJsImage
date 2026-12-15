import { ImageError, invalidInput, unsupportedOperation } from '../errors.ts'
import {
  type HevcPpsInspection,
  type HevcSliceData,
  type HevcSpsInspection,
  readHevcSliceData,
} from './hevc.ts'
import { HevcCabacDecoder } from './hevc-cabac.ts'
import { HevcCabacContexts } from './hevc-contexts.ts'
import { applyHevcDeblocking, type HevcDeblockEdges } from './hevc-deblock.ts'
import { decodeHevcInterUnit, type HevcInterMode } from './hevc-inter.ts'
import {
  deriveHevcChromaMode,
  deriveHevcLumaCandidates,
  deriveHevcLumaMode,
  predictHevcIntra,
  substituteHevcIntraReferences,
} from './hevc-intra.ts'
import { type HevcMotionField, HevcMotionPredictor } from './hevc-motion.ts'
import { decodeHevcResidual } from './hevc-residual.ts'
import { applyHevcSao, type HevcSaoComponent, type HevcSaoCtb } from './hevc-sao.ts'
import { inverseHevcTransform } from './hevc-transform.ts'

type SamplePlane = {
  readonly data: Uint16Array
  readonly height: number
  readonly reconstructed: Uint8Array
  readonly width: number
}

export interface DecodedHevcPicture {
  readonly motion?: HevcMotionField
  readonly bitDepth: 8 | 10
  readonly chromaFormat: 0 | 1 | 3
  readonly height: number
  readonly u: Uint16Array
  readonly v: Uint16Array
  readonly width: number
  readonly y: Uint16Array
}

const sampleAt = (plane: SamplePlane, x: number, y: number): number | undefined => {
  if (x < 0 || y < 0 || x >= plane.width || y >= plane.height) return undefined
  const unitWidth = Math.ceil(plane.width / 4)
  if (plane.reconstructed[(y >>> 2) * unitWidth + (x >>> 2)] !== 1) return undefined
  return plane.data[y * plane.width + x]
}

const createPlane = (width: number, height: number): SamplePlane => ({
  data: new Uint16Array(width * height),
  height,
  reconstructed: new Uint8Array(Math.ceil(width / 4) * Math.ceil(height / 4)),
  width,
})

const markReconstructed = (plane: SamplePlane, x: number, y: number, size: number): void => {
  const unitWidth = Math.ceil(plane.width / 4)
  const right = Math.min(plane.width, x + size)
  const bottom = Math.min(plane.height, y + size)
  for (let unitY = y >>> 2; unitY < Math.ceil(bottom / 4); unitY += 1) {
    for (let unitX = x >>> 2; unitX < Math.ceil(right / 4); unitX += 1) {
      plane.reconstructed[unitY * unitWidth + unitX] = 1
    }
  }
}

const chromaQp = (lumaQp: number, offset: number, bitDepth: 8 | 10): number => {
  const depthOffset = 6 * (bitDepth - 8)
  const input = Math.max(-depthOffset, Math.min(57, lumaQp + offset))
  let mapped = input
  if (input >= 30 && input <= 43) {
    mapped = [29, 30, 31, 32, 33, 33, 34, 34, 35, 35, 36, 36, 37, 37][input - 30] ?? input
  } else if (input > 43) {
    mapped = input - 6
  }
  return mapped + depthOffset
}

const hevcTileSpans = (
  count: number,
  total: number,
  uniform: boolean,
  explicit: readonly number[],
): readonly number[] => {
  if (count <= 0) throw invalidInput('HEVC tile count is invalid')
  if (uniform) {
    const spans: number[] = []
    for (let index = 0; index < count; index += 1) {
      spans.push(Math.floor(((index + 1) * total) / count) - Math.floor((index * total) / count))
    }
    if (spans.some((span) => span <= 0)) throw invalidInput('HEVC uniform tile spacing is empty')
    return spans
  }
  if (explicit.length !== count - 1) throw invalidInput('HEVC tile spacing list is incomplete')
  let used = 0
  for (const span of explicit) {
    if (span <= 0) throw invalidInput('HEVC tile spacing is invalid')
    used += span
  }
  const last = total - used
  if (last <= 0) throw invalidInput('HEVC tile spacing exceeds the picture')
  return [...explicit, last]
}

export const hevcTileScanOrder = (
  sps: { readonly ctbCount: number; readonly ctbHeight: number; readonly ctbWidth: number },
  pps: Pick<
    HevcPpsInspection,
    | 'tileColumnWidths'
    | 'tileColumns'
    | 'tileRowHeights'
    | 'tileRows'
    | 'tilesEnabled'
    | 'uniformTileSpacing'
  >,
): {
  readonly lastInTile: Uint8Array
  readonly raster: Int32Array
  readonly tileIndex: Int32Array
} => {
  const columns = pps.tilesEnabled ? pps.tileColumns : 1
  const rows = pps.tilesEnabled ? pps.tileRows : 1
  const columnWidths = hevcTileSpans(
    columns,
    sps.ctbWidth,
    pps.uniformTileSpacing,
    pps.tileColumnWidths,
  )
  const rowHeights = hevcTileSpans(rows, sps.ctbHeight, pps.uniformTileSpacing, pps.tileRowHeights)
  const raster = new Int32Array(sps.ctbCount)
  const lastInTile = new Uint8Array(sps.ctbCount)
  const tileIndex = new Int32Array(sps.ctbCount)
  let scan = 0
  let tile = 0
  let rowStart = 0
  for (let tileRow = 0; tileRow < rows; tileRow += 1) {
    const rowHeight = rowHeights[tileRow]
    if (rowHeight === undefined) throw invalidInput('HEVC tile row height is missing')
    let columnStart = 0
    for (let tileColumn = 0; tileColumn < columns; tileColumn += 1) {
      const columnWidth = columnWidths[tileColumn]
      if (columnWidth === undefined) throw invalidInput('HEVC tile column width is missing')
      for (let y = 0; y < rowHeight; y += 1) {
        for (let x = 0; x < columnWidth; x += 1) {
          if (scan >= sps.ctbCount) throw invalidInput('HEVC tile scan exceeds the picture')
          raster[scan] = (rowStart + y) * sps.ctbWidth + (columnStart + x)
          tileIndex[scan] = tile
          scan += 1
        }
      }
      lastInTile[scan - 1] = 1
      tile += 1
      columnStart += columnWidth
    }
    rowStart += rowHeight
  }
  if (scan !== sps.ctbCount) throw invalidInput('HEVC tile layout does not cover the picture')
  return { lastInTile, raster, tileIndex }
}

// Reconstruction is serial and each block is copied into its destination
// plane immediately. Reuse its working storage for every block of that size.
const blockScratch = (size: number) => ({
  references: { top: new Int32Array(size * 2 + 1), left: new Int32Array(size * 2 + 1) },
  prediction: {
    filtered: { top: new Int32Array(size * 2 + 1), left: new Int32Array(size * 2 + 1) },
    output: new Int32Array(size * size),
    angular: new Int32Array(size * 2 + 1),
  },
  residual: {
    coefficients: new Int32Array(size * size),
    codedSubBlocks: new Uint8Array((size * size) / 16),
    significantPositions: new Uint8Array(16),
  },
  transform: new Int32Array(size * size),
})

class RestrictedHevcPictureDecoder {
  readonly #initType: 0 | 1 | 2
  readonly #motion: HevcMotionPredictor | undefined
  readonly #skip: Uint8Array | undefined
  #interMode: HevcInterMode = 'intra'
  readonly #blocks = [4, 8, 16, 32].map(blockScratch)
  #cabac: HevcCabacDecoder
  #contexts: HevcCabacContexts
  readonly #ctDepth: Int8Array
  #cbQpOffset: number
  #crQpOffset: number
  #deblockingDisabled: boolean
  readonly #deblockEdges: HevcDeblockEdges
  #deblockBetaOffset: number
  #deblockTcOffset: number
  readonly #depthWidth: number
  readonly #lumaModes: Int8Array
  readonly #modeWidth: number
  readonly #pps: HevcPpsInspection
  readonly #qpMap: Int8Array | undefined
  #saoChroma: boolean
  #saoLuma: boolean
  readonly #saoParameters: HevcSaoCtb[]
  #sliceIndex = 0
  #sliceQp: number
  readonly #slices: readonly HevcSliceData[]
  readonly #sps: HevcSpsInspection
  #substreamByteOffsets: readonly number[]
  #sliceRbsp: Uint8Array
  readonly #u: SamplePlane
  readonly #v: SamplePlane
  readonly #y: SamplePlane
  #currentQp: number
  #previousQp: number
  #qpDeltaCoded = false
  #wppSyncContexts: HevcCabacContexts | undefined
  readonly #lastInTile: Uint8Array
  #sliceFirstTileScan = 0
  readonly #tileIndex: Int32Array
  readonly #tileRaster: Int32Array

  constructor(
    slices: readonly HevcSliceData[],
    sps: HevcSpsInspection,
    pps: HevcPpsInspection,
    reference?: DecodedHevcPicture,
  ) {
    if (slices.length === 0) throw invalidInput('HEVC picture has no coded slices')
    if (
      (sps.chromaFormat !== 0 && sps.chromaFormat !== 1 && sps.chromaFormat !== 3) ||
      sps.separateColorPlane
    ) {
      throw unsupportedOperation(
        'HEVC picture decode currently supports YUV 4:4:4, 4:2:0, and monochrome only',
      )
    }
    if (sps.bitDepth !== 8 && sps.bitDepth !== 10) {
      throw unsupportedOperation(`Unsupported HEVC picture bit depth: ${sps.bitDepth}`)
    }
    if (pps.tilesEnabled && pps.entropyCodingSynchronization) {
      throw unsupportedOperation(
        'HEVC tiles combined with wavefront parallel processing are not decoded yet',
      )
    }
    const first = slices[0]
    if (!first?.firstInPicture || first.address !== 0 || first.dependent) {
      throw unsupportedOperation(
        'HEVC picture decode currently requires one independent leading slice',
      )
    }
    if (pps.entropyCodingSynchronization && slices.length !== 1) {
      throw unsupportedOperation('HEVC WPP with multiple slice segments is unsupported')
    }
    for (let index = 1; index < slices.length; index += 1) {
      const slice = slices[index]
      const previous = slices[index - 1]
      if (!slice || !previous) throw invalidInput('HEVC slice list is incomplete')
      if (slice.firstInPicture) throw invalidInput('HEVC picture has multiple first slices')
      if (slice.dependent) {
        throw unsupportedOperation('HEVC dependent slice segments are not decoded yet')
      }
      if (slice.address <= previous.address || slice.ppsId !== first.ppsId) {
        throw invalidInput('HEVC slice-segment addresses or PPS IDs are inconsistent')
      }
    }
    if (slices.some((slice) => slice.sliceType === 1)) {
      if (!reference)
        throw unsupportedOperation('Inter-predicted HEVC picture requires a reference')
      if (
        slices.length !== 1 ||
        pps.tilesEnabled ||
        sps.chromaFormat !== 1 ||
        pps.transquantBypassEnabled ||
        sps.pcmEnabled
      ) {
        throw unsupportedOperation(
          'HEVC prediction requires a single untiled 4:2:0 slice without PCM or transquant bypass',
        )
      }
      if (
        reference.width !== sps.codedWidth ||
        reference.height !== sps.codedHeight ||
        reference.bitDepth !== sps.bitDepth ||
        reference.chromaFormat !== sps.chromaFormat
      ) {
        throw invalidInput('HEVC prediction reference does not match the picture format')
      }
    }
    this.#sps = sps
    this.#pps = pps
    const tileLayout = hevcTileScanOrder(sps, pps)
    this.#tileRaster = tileLayout.raster
    this.#lastInTile = tileLayout.lastInTile
    this.#tileIndex = tileLayout.tileIndex
    this.#sliceFirstTileScan = 0
    this.#slices = slices
    this.#sliceQp = first.sliceQp ?? 0
    this.#currentQp = this.#sliceQp
    this.#previousQp = this.#sliceQp
    this.#cbQpOffset = first.cbQpOffset
    this.#crQpOffset = first.crQpOffset
    this.#deblockingDisabled = first.deblockingFilterDisabled
    this.#deblockBetaOffset = first.betaOffset
    this.#deblockTcOffset = first.tcOffset
    this.#saoLuma = first.sampleAdaptiveOffsetLuma
    this.#saoChroma = first.sampleAdaptiveOffsetChroma
    this.#sliceRbsp = first.rbsp
    this.#substreamByteOffsets = first.substreamByteOffsets
    this.#cabac = new HevcCabacDecoder(first.rbsp, first.cabacBitOffset)
    this.#initType = first.sliceType === 1 ? (first.cabacInitFlag ? 2 : 1) : 0
    this.#contexts = new HevcCabacContexts(this.#sliceQp, this.#initType)
    this.#bindSlice(first, true)
    const noSao: HevcSaoComponent = {
      bandPosition: 0,
      edgeClass: 0,
      offsets: [0, 0, 0, 0, 0],
      type: 0,
    }
    this.#saoParameters = Array.from({ length: sps.ctbCount }, () => ({
      components: [noSao, noSao, noSao],
    }))
    this.#depthWidth = Math.ceil(sps.codedWidth / 2 ** sps.log2MinCodingBlockSize)
    this.#ctDepth = new Int8Array(
      this.#depthWidth * Math.ceil(sps.codedHeight / 2 ** sps.log2MinCodingBlockSize),
    )
    this.#ctDepth.fill(-1)
    if (pps.cuQpDeltaEnabled) this.#qpMap = new Int8Array(this.#ctDepth.length)
    this.#modeWidth = Math.ceil(sps.codedWidth / 4)
    const edgeWidth = this.#modeWidth
    const edgeHeight = Math.ceil(sps.codedHeight / 4)
    this.#y = createPlane(sps.codedWidth, sps.codedHeight)
    const chromaWidth = sps.chromaFormat === 3 ? sps.codedWidth : Math.ceil(sps.codedWidth / 2)
    const chromaHeight = sps.chromaFormat === 3 ? sps.codedHeight : Math.ceil(sps.codedHeight / 2)
    this.#u = sps.chromaFormat === 0 ? createPlane(0, 0) : createPlane(chromaWidth, chromaHeight)
    this.#v = sps.chromaFormat === 0 ? createPlane(0, 0) : createPlane(chromaWidth, chromaHeight)
    const units = edgeWidth * edgeHeight
    if (first.sliceType === 1 && reference) {
      this.#motion = new HevcMotionPredictor(
        reference,
        {
          width: sps.codedWidth,
          height: sps.codedHeight,
          y: this.#y.data,
          u: this.#u.data,
          v: this.#v.data,
          chromaFormat: 1,
          bitDepth: sps.bitDepth,
        },
        first,
        pps,
        sps,
      )
      this.#skip = new Uint8Array(units)
    }
    this.#deblockEdges = {
      ...(this.#qpMap
        ? {
            qpMap: {
              data: this.#qpMap,
              width: this.#depthWidth,
              log2Size: sps.log2MinCodingBlockSize,
            },
          }
        : {}),
      ...(this.#motion
        ? {
            inter: {
              ...this.#motion.field,
              lumaCbf: new Uint8Array(units),
              predictionVertical: new Uint8Array(units),
              predictionHorizontal: new Uint8Array(units),
            },
          }
        : {}),
      widthIn4x4: edgeWidth,
      heightIn4x4: edgeHeight,
      vertical: new Uint8Array(units),
      horizontal: new Uint8Array(units),
    }
    this.#lumaModes = new Int8Array(units)
    this.#lumaModes.fill(-1)
  }

  #bindSlice(slice: HevcSliceData, firstSlice: boolean): void {
    if (slice.sliceQp === undefined) throw invalidInput('HEVC slice has no quantizer')
    if (
      this.#pps.entropyCodingSynchronization &&
      (this.#sps.ctbWidth < 2 || slice.entryPointOffsets !== this.#sps.ctbHeight - 1)
    ) {
      throw invalidInput('HEVC WPP entry points do not match the CTB rows')
    }
    if (!this.#pps.entropyCodingSynchronization && slice.entryPointOffsets !== 0) {
      throw invalidInput('HEVC slice has entry points without tiles or WPP')
    }
    if (
      (slice.sampleAdaptiveOffsetLuma || slice.sampleAdaptiveOffsetChroma) &&
      this.#pps.transquantBypassEnabled
    ) {
      throw unsupportedOperation('HEVC SAO with transquant-bypass coding units is not decoded yet')
    }
    if (
      !firstSlice &&
      (slice.deblockingFilterDisabled !== this.#deblockingDisabled ||
        slice.betaOffset !== this.#deblockBetaOffset ||
        slice.tcOffset !== this.#deblockTcOffset)
    ) {
      throw unsupportedOperation('HEVC slices with different deblocking control are unsupported')
    }
    this.#sliceQp = slice.sliceQp
    this.#currentQp = slice.sliceQp
    this.#previousQp = slice.sliceQp
    this.#cbQpOffset = slice.cbQpOffset
    this.#crQpOffset = slice.crQpOffset
    this.#deblockingDisabled = slice.deblockingFilterDisabled
    this.#deblockBetaOffset = slice.betaOffset
    this.#deblockTcOffset = slice.tcOffset
    this.#saoLuma = slice.sampleAdaptiveOffsetLuma
    this.#saoChroma = slice.sampleAdaptiveOffsetChroma
    this.#sliceRbsp = slice.rbsp
    this.#substreamByteOffsets = slice.substreamByteOffsets
    if (!firstSlice) {
      this.#cabac = new HevcCabacDecoder(slice.rbsp, slice.cabacBitOffset)
      this.#contexts = new HevcCabacContexts(slice.sliceQp, this.#initType)
    }
    this.#qpDeltaCoded = false
    this.#wppSyncContexts = undefined
  }

  decode(): DecodedHevcPicture {
    const ctbSize = 1 << this.#sps.log2CtbSize
    for (let tileScan = 0; tileScan < this.#sps.ctbCount; tileScan += 1) {
      const address = this.#tileRaster[tileScan] ?? tileScan
      const ctbX = address % this.#sps.ctbWidth
      const ctbY = Math.floor(address / this.#sps.ctbWidth)
      if (this.#pps.entropyCodingSynchronization && ctbX === 0 && ctbY > 0) {
        const byteOffset = this.#substreamByteOffsets[ctbY]
        if (byteOffset === undefined || !this.#wppSyncContexts) {
          throw invalidInput('HEVC WPP row initialization is missing')
        }
        this.#cabac = new HevcCabacDecoder(this.#sliceRbsp, byteOffset * 8)
        this.#contexts.copyFrom(this.#wppSyncContexts)
      }
      const x = ctbX * ctbSize
      const y = ctbY * ctbSize
      try {
        if (this.#saoLuma || this.#saoChroma) this.#decodeSao(address)
        this.#codingQuadtree(x, y, this.#sps.log2CtbSize, 0)
      } catch (error) {
        if (error instanceof ImageError) {
          throw new ImageError(error.code, `${error.message} at HEVC CTB ${address}`, {
            cause: error,
          })
        }
        throw error
      }
      if (this.#pps.entropyCodingSynchronization && ctbX === 1) {
        this.#wppSyncContexts ??= new HevcCabacContexts(this.#sliceQp, this.#initType)
        this.#wppSyncContexts.copyFrom(this.#contexts)
      }
      const ended = this.#cabac.decodeTerminate() === 1
      const nextScan = tileScan + 1
      if (ended) {
        if (nextScan === this.#sps.ctbCount) break
        this.#sliceIndex += 1
        const next = this.#slices[this.#sliceIndex]
        if (!next) {
          throw unsupportedOperation(
            `HEVC slice segmentation does not match the coded picture at CTB ${address}`,
          )
        }
        const nextAddress = this.#tileRaster[nextScan] ?? nextScan
        if (next.address !== nextAddress) {
          throw invalidInput(
            `HEVC slice-segment address ${next.address} does not match CTB ${nextAddress}`,
          )
        }
        this.#bindSlice(next, false)
        this.#sliceFirstTileScan = nextScan
      } else if (nextScan === this.#sps.ctbCount) {
        throw invalidInput('HEVC picture is missing the final slice-segment end flag')
      } else if (this.#pps.tilesEnabled && this.#lastInTile[tileScan] === 1) {
        const firstTile = this.#tileIndex[this.#sliceFirstTileScan] ?? 0
        const nextTile = this.#tileIndex[nextScan]
        if (nextTile === undefined) throw invalidInput('HEVC next tile index is missing')
        const byteOffset = this.#substreamByteOffsets[nextTile - firstTile]
        if (byteOffset === undefined) {
          throw invalidInput(`HEVC tile ${nextTile} is missing an entry-point offset`)
        }
        this.#cabac = new HevcCabacDecoder(this.#sliceRbsp, byteOffset * 8)
        this.#contexts = new HevcCabacContexts(this.#sliceQp)
      }
      if (
        this.#pps.entropyCodingSynchronization &&
        ctbX === this.#sps.ctbWidth - 1 &&
        ctbY + 1 < this.#sps.ctbHeight
      ) {
        const nextOffset = this.#substreamByteOffsets[ctbY + 1]
        if (nextOffset === undefined || this.#cabac.bitsRead > nextOffset * 8) {
          throw invalidInput(
            `HEVC WPP substream ${ctbY} exceeds its entry-point boundary at bit ${this.#cabac.bitsRead}`,
          )
        }
      }
    }
    if (this.#sliceIndex !== this.#slices.length - 1) {
      throw invalidInput('HEVC picture has unused trailing slice segments')
    }
    const bitDepth = this.#sps.bitDepth === 10 ? 10 : 8
    if (!this.#deblockingDisabled) {
      applyHevcDeblocking(
        this.#y.data,
        this.#u.data,
        this.#v.data,
        this.#sps.codedWidth,
        this.#sps.codedHeight,
        this.#deblockEdges,
        {
          bitDepth,
          qp: this.#sliceQp,
          betaOffset: this.#deblockBetaOffset,
          tcOffset: this.#deblockTcOffset,
          cbQpOffset: this.#pps.cbQpOffset,
          crQpOffset: this.#pps.crQpOffset,
        },
      )
    }
    const y = this.#saoLuma
      ? applyHevcSao(
          this.#y.data,
          this.#y.width,
          this.#y.height,
          bitDepth,
          this.#sps.ctbWidth,
          this.#sps.ctbHeight,
          ctbSize,
          0,
          this.#saoParameters,
        )
      : this.#y.data
    const chromaCtbSize = this.#sps.chromaFormat === 3 ? ctbSize : ctbSize >> 1
    const u = this.#saoChroma
      ? applyHevcSao(
          this.#u.data,
          this.#u.width,
          this.#u.height,
          bitDepth,
          this.#sps.ctbWidth,
          this.#sps.ctbHeight,
          chromaCtbSize,
          1,
          this.#saoParameters,
        )
      : this.#u.data
    const v = this.#saoChroma
      ? applyHevcSao(
          this.#v.data,
          this.#v.width,
          this.#v.height,
          bitDepth,
          this.#sps.ctbWidth,
          this.#sps.ctbHeight,
          chromaCtbSize,
          2,
          this.#saoParameters,
        )
      : this.#v.data
    return {
      bitDepth,
      chromaFormat: this.#sps.chromaFormat === 0 ? 0 : this.#sps.chromaFormat === 3 ? 3 : 1,
      height: this.#sps.codedHeight,
      ...(this.#motion ? { motion: this.#motion.field } : {}),
      u,
      v,
      width: this.#sps.codedWidth,
      y,
    }
  }

  #decodeSao(address: number): void {
    const x = address % this.#sps.ctbWidth
    const y = Math.floor(address / this.#sps.ctbWidth)
    let mergeLeft = false
    if (x > 0) {
      mergeLeft =
        this.#cabac.decodeDecision(
          this.#contexts.context(this.#contexts.saoMerge, 0, 'SAO merge-left'),
        ) === 1
    }
    let mergeUp = false
    if (y > 0 && !mergeLeft) {
      mergeUp =
        this.#cabac.decodeDecision(
          this.#contexts.context(this.#contexts.saoMerge, 0, 'SAO merge-up'),
        ) === 1
    }
    if (mergeLeft || mergeUp) {
      const sourceAddress = mergeLeft ? address - 1 : address - this.#sps.ctbWidth
      const source = this.#saoParameters[sourceAddress]
      if (!source) throw invalidInput('HEVC merged SAO parameters are unavailable')
      this.#saoParameters[address] = source
      return
    }

    const components: HevcSaoComponent[] = []
    let chromaType: 0 | 1 | 2 = 0
    let chromaEdgeClass = 0
    for (let component = 0; component < 3; component += 1) {
      const enabled = component === 0 ? this.#saoLuma : this.#saoChroma
      if (!enabled) {
        components.push({ type: 0, offsets: [0, 0, 0, 0, 0], bandPosition: 0, edgeClass: 0 })
        continue
      }
      let type: 0 | 1 | 2 = chromaType
      if (component < 2) {
        const first = this.#cabac.decodeDecision(
          this.#contexts.context(this.#contexts.saoType, 0, 'SAO type'),
        )
        type = first === 0 ? 0 : this.#cabac.decodeBypass() === 0 ? 1 : 2
        if (component === 1) chromaType = type
      }
      if (type === 0) {
        components.push({ type, offsets: [0, 0, 0, 0, 0], bandPosition: 0, edgeClass: 0 })
        continue
      }
      const maximumOffset = (1 << (Math.min(this.#sps.bitDepth, 10) - 5)) - 1
      const absolute = [0, 0, 0, 0]
      for (let index = 0; index < 4; index += 1) {
        let magnitude = absolute[index] ?? 0
        while (magnitude < maximumOffset && this.#cabac.decodeBypass() === 1) {
          magnitude += 1
        }
        absolute[index] = magnitude
      }
      const offsets: [number, number, number, number, number] = [0, 0, 0, 0, 0]
      for (let index = 0; index < 4; index += 1) {
        const magnitude = absolute[index] ?? 0
        const negative = type === 1 ? magnitude > 0 && this.#cabac.decodeBypass() === 1 : index >= 2
        offsets[index + 1] = negative ? -magnitude : magnitude
      }
      let bandPosition = 0
      let edgeClass = chromaEdgeClass
      if (type === 1) bandPosition = this.#cabac.decodeBypassBits(5)
      else if (component < 2) {
        edgeClass = this.#cabac.decodeBypassBits(2)
        if (component === 1) chromaEdgeClass = edgeClass
      }
      components.push({ type, offsets, bandPosition, edgeClass })
    }
    const luma = components[0]
    const cb = components[1]
    const cr = components[2]
    if (!luma || !cb || !cr) throw invalidInput('HEVC SAO component parameters are missing')
    this.#saoParameters[address] = { components: [luma, cb, cr] }
  }

  #depthAt(x: number, y: number): number | undefined {
    if (x < 0 || y < 0 || x >= this.#sps.codedWidth || y >= this.#sps.codedHeight) return undefined
    const shift = this.#sps.log2MinCodingBlockSize
    const value = this.#ctDepth[(y >> shift) * this.#depthWidth + (x >> shift)]
    return value === undefined || value < 0 ? undefined : value
  }

  #codingQuadtree(x: number, y: number, log2Size: number, depth: number): void {
    const size = 1 << log2Size
    let split = false
    if (x + size > this.#sps.codedWidth || y + size > this.#sps.codedHeight) {
      split = log2Size > this.#sps.log2MinCodingBlockSize
    } else if (log2Size > this.#sps.log2MinCodingBlockSize) {
      const left = this.#depthAt(x - 1, y)
      const top = this.#depthAt(x, y - 1)
      const contextIndex =
        Number(left !== undefined && left > depth) + Number(top !== undefined && top > depth)
      split =
        this.#cabac.decodeDecision(
          this.#contexts.context(this.#contexts.splitCodingUnit, contextIndex, 'split coding unit'),
        ) === 1
    }
    const minQpLog2 = this.#log2MinQpSize()
    const managesQpGroup =
      this.#pps.cuQpDeltaEnabled && (log2Size === minQpLog2 || (!split && log2Size > minQpLog2))
    if (managesQpGroup) this.#beginQpGroup(x, y)
    if (split) {
      const half = size >> 1
      const childLog2 = log2Size - 1
      this.#codingQuadtree(x, y, childLog2, depth + 1)
      if (x + half < this.#sps.codedWidth) this.#codingQuadtree(x + half, y, childLog2, depth + 1)
      if (y + half < this.#sps.codedHeight) this.#codingQuadtree(x, y + half, childLog2, depth + 1)
      if (x + half < this.#sps.codedWidth && y + half < this.#sps.codedHeight) {
        this.#codingQuadtree(x + half, y + half, childLog2, depth + 1)
      }
      if (managesQpGroup) this.#previousQp = this.#currentQp
      return
    }
    this.#codingUnit(x, y, log2Size)
    // QP delta first appears at the first nonzero residual of a group.
    // Earlier coding units keep their predicted QP for neighbouring groups
    // and deblocking, even when a later unit signals a different value.
    const minShift = this.#sps.log2MinCodingBlockSize
    const right = Math.min(this.#sps.codedWidth, x + size)
    const bottom = Math.min(this.#sps.codedHeight, y + size)
    for (let unitY = y >> minShift; unitY < Math.ceil(bottom / 2 ** minShift); unitY += 1) {
      for (let unitX = x >> minShift; unitX < Math.ceil(right / 2 ** minShift); unitX += 1) {
        const index = unitY * this.#depthWidth + unitX
        this.#ctDepth[index] = depth
        if (this.#qpMap) this.#qpMap[index] = this.#currentQp
      }
    }
    if (managesQpGroup) this.#previousQp = this.#currentQp
  }

  #log2MinQpSize(): number {
    return this.#sps.log2CtbSize - (this.#pps.cuQpDeltaDepth ?? 0)
  }

  #beginQpGroup(x: number, y: number): void {
    const shift = this.#sps.log2MinCodingBlockSize
    const mask = (1 << this.#sps.log2CtbSize) - 1
    if (x === 0 && (y === 0 || (this.#pps.entropyCodingSynchronization && (y & mask) === 0))) {
      this.#previousQp = this.#sliceQp
    }
    const index = (y >> shift) * this.#depthWidth + (x >> shift)
    const left = ((x & mask) === 0 ? undefined : this.#qpMap?.[index - 1]) ?? this.#previousQp
    const top =
      ((y & mask) === 0 ? undefined : this.#qpMap?.[index - this.#depthWidth]) ?? this.#previousQp
    this.#currentQp = (left + top + 1) >> 1
    this.#qpDeltaCoded = false
  }

  #decodeQpDelta(): void {
    if (!this.#pps.cuQpDeltaEnabled || this.#qpDeltaCoded) return
    this.#qpDeltaCoded = true
    let absolute = 0
    while (absolute < 5) {
      const bin = this.#cabac.decodeDecision(
        this.#contexts.context(
          this.#contexts.cuQpDeltaAbsolute,
          Math.min(absolute, 1),
          'CU QP delta',
        ),
      )
      if (bin === 0) break
      absolute += 1
    }
    if (absolute === 5) {
      let prefix = 0
      while (this.#cabac.decodeBypass() === 1) {
        prefix += 1
        if (prefix > 24) throw invalidInput('HEVC CU QP delta is unreasonably large')
      }
      absolute += (1 << prefix) - 1 + this.#cabac.decodeBypassBits(prefix)
    }
    const delta = absolute === 0 || this.#cabac.decodeBypass() === 0 ? absolute : -absolute
    const qpOffset = 6 * (this.#sps.bitDepth - 8)
    this.#currentQp = ((this.#currentQp + delta + 52 + 2 * qpOffset) % (52 + qpOffset)) - qpOffset
  }

  #modeAt(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.#sps.codedWidth || y >= this.#sps.codedHeight) return 1
    const value = this.#lumaModes[(y >>> 2) * this.#modeWidth + (x >>> 2)]
    return value === undefined || value < 0 ? 1 : value
  }

  #setMode(x: number, y: number, size: number, mode: number): void {
    const right = Math.min(this.#sps.codedWidth, x + size)
    const bottom = Math.min(this.#sps.codedHeight, y + size)
    for (let unitY = y >>> 2; unitY < Math.ceil(bottom / 4); unitY += 1) {
      for (let unitX = x >>> 2; unitX < Math.ceil(right / 4); unitX += 1) {
        this.#lumaModes[unitY * this.#modeWidth + unitX] = mode
      }
    }
  }

  #codingUnit(x: number, y: number, log2Size: number): void {
    const transquantBypass =
      this.#pps.transquantBypassEnabled &&
      this.#cabac.decodeDecision(
        this.#contexts.context(this.#contexts.transquantBypass, 0, 'transquant bypass'),
      ) === 1
    const size = 1 << log2Size
    if (this.#motion && this.#skip && this.#deblockEdges.inter) {
      this.#interMode = decodeHevcInterUnit(
        this.#cabac,
        this.#contexts,
        this.#motion,
        this.#deblockEdges.inter,
        this.#skip,
        this.#sps,
        this.#slices[0]?.maxMergeCandidates ?? 1,
        x,
        y,
        size,
      )
      if (this.#interMode !== 'intra') {
        if (this.#interMode === 'prediction') this.#markTransformEdges(x, y, size)
        else this.#transformTree(x, y, x, y, log2Size, 0, 0, false, transquantBypass, true, true, 0)
        if (!this.#pps.constrainedIntraPrediction) {
          markReconstructed(this.#y, x, y, size)
          markReconstructed(this.#u, x >> 1, y >> 1, size >> 1)
          markReconstructed(this.#v, x >> 1, y >> 1, size >> 1)
        }
        return
      }
    }
    let intraSplit = false
    if (log2Size === this.#sps.log2MinCodingBlockSize) {
      intraSplit =
        this.#cabac.decodeDecision(
          this.#contexts.context(this.#contexts.partMode, 0, 'intra part mode'),
        ) === 0
    }
    if (this.#sps.pcmEnabled && !intraSplit) {
      if (this.#cabac.decodeTerminate() === 1) {
        throw unsupportedOperation('HEVC PCM coding units are not decoded yet')
      }
    }
    const predictionSize = intraSplit ? size >> 1 : size
    const positions: readonly (readonly [number, number])[] = intraSplit
      ? [
          [x, y],
          [x + predictionSize, y],
          [x, y + predictionSize],
          [x + predictionSize, y + predictionSize],
        ]
      : [[x, y]]
    const previousFlags = positions.map(
      () =>
        this.#cabac.decodeDecision(
          this.#contexts.context(
            this.#contexts.previousIntraLumaPrediction,
            0,
            'previous intra luma prediction',
          ),
        ) === 1,
    )
    const lumaModes: number[] = []
    for (let index = 0; index < positions.length; index += 1) {
      const position = positions[index]
      if (!position) throw invalidInput('HEVC prediction position is missing')
      const leftMode = this.#modeAt(position[0] - 1, position[1])
      const atCtbTop = (position[1] & ((1 << this.#sps.log2CtbSize) - 1)) === 0
      const topMode = atCtbTop ? 1 : this.#modeAt(position[0], position[1] - 1)
      const candidates = deriveHevcLumaCandidates(leftMode, topMode)
      let mode: number
      if (previousFlags[index]) {
        const first = this.#cabac.decodeBypass()
        const selected = first === 0 ? 0 : 1 + this.#cabac.decodeBypass()
        mode = deriveHevcLumaMode(candidates, selected, undefined)
      } else {
        mode = deriveHevcLumaMode(candidates, undefined, this.#cabac.decodeBypassBits(5))
      }
      lumaModes.push(mode)
      this.#setMode(position[0], position[1], predictionSize, mode)
    }
    let chromaMode = 4
    if (this.#sps.chromaFormat !== 0) {
      const derivedFlag =
        this.#cabac.decodeDecision(
          this.#contexts.context(this.#contexts.intraChromaPredictionMode, 0, 'intra chroma mode'),
        ) === 0
      if (!derivedFlag) chromaMode = this.#cabac.decodeBypassBits(2)
      chromaMode = deriveHevcChromaMode(chromaMode, lumaModes[0] ?? 1)
    }
    this.#transformTree(
      x,
      y,
      x,
      y,
      log2Size,
      0,
      0,
      intraSplit,
      transquantBypass,
      true,
      true,
      chromaMode,
    )
  }

  #transformTree(
    x: number,
    y: number,
    baseX: number,
    baseY: number,
    log2Size: number,
    depth: number,
    blockIndex: number,
    intraSplit: boolean,
    transquantBypass: boolean,
    parentCbfCb: boolean,
    parentCbfCr: boolean,
    chromaMode: number,
  ): void {
    const intra = this.#interMode === 'intra'
    const maxDepth = intra
      ? this.#sps.maxTransformHierarchyDepthIntra
      : this.#sps.maxTransformHierarchyDepthInter
    const implicitSplit = intraSplit || (maxDepth === 0 && this.#interMode === 'split-residual')
    let split: boolean
    if (log2Size > this.#sps.log2MaxTransformBlockSize || (implicitSplit && depth === 0))
      split = true
    else if (log2Size <= this.#sps.log2MinTransformBlockSize || depth >= maxDepth) {
      split = false
    } else {
      split =
        this.#cabac.decodeDecision(
          this.#contexts.context(this.#contexts.splitTransform, 5 - log2Size, 'split transform'),
        ) === 1
    }
    let cbfCb = parentCbfCb
    let cbfCr = parentCbfCr
    if (this.#sps.chromaFormat !== 0 && log2Size > 2) {
      cbfCb =
        parentCbfCb &&
        this.#cabac.decodeDecision(
          this.#contexts.context(this.#contexts.chromaCbf, depth, 'Cb coded block'),
        ) === 1
      cbfCr =
        parentCbfCr &&
        this.#cabac.decodeDecision(
          this.#contexts.context(this.#contexts.chromaCbf, depth, 'Cr coded block'),
        ) === 1
    } else if (this.#sps.chromaFormat === 0) {
      cbfCb = false
      cbfCr = false
    }
    if (split) {
      const half = 1 << (log2Size - 1)
      this.#transformTree(
        x,
        y,
        x,
        y,
        log2Size - 1,
        depth + 1,
        0,
        intraSplit,
        transquantBypass,
        cbfCb,
        cbfCr,
        chromaMode,
      )
      this.#transformTree(
        x + half,
        y,
        x,
        y,
        log2Size - 1,
        depth + 1,
        1,
        intraSplit,
        transquantBypass,
        cbfCb,
        cbfCr,
        chromaMode,
      )
      this.#transformTree(
        x,
        y + half,
        x,
        y,
        log2Size - 1,
        depth + 1,
        2,
        intraSplit,
        transquantBypass,
        cbfCb,
        cbfCr,
        chromaMode,
      )
      this.#transformTree(
        x + half,
        y + half,
        x,
        y,
        log2Size - 1,
        depth + 1,
        3,
        intraSplit,
        transquantBypass,
        cbfCb,
        cbfCr,
        chromaMode,
      )
      return
    }
    // At the root of an inter transform with no chroma residual the
    // signalled root CBF already implies a nonzero luma block.
    const cbfLuma =
      (!intra && depth === 0 && !cbfCb && !cbfCr) ||
      this.#cabac.decodeDecision(
        this.#contexts.context(this.#contexts.lumaCbf, depth === 0 ? 1 : 0, 'luma coded block'),
      ) === 1
    if (cbfLuma || cbfCb || cbfCr) this.#decodeQpDelta()
    this.#markTransformEdges(x, y, 1 << log2Size)
    const edges = this.#deblockEdges.inter
    if (edges && cbfLuma) {
      const extent = 1 << (log2Size - 2)
      for (let i = 0; i < extent; i++) {
        const offset = ((y >> 2) + i) * this.#modeWidth + (x >> 2)
        edges.lumaCbf.fill(1, offset, offset + extent)
      }
    }
    const lumaMode = intra ? this.#modeAt(x, y) : 0
    this.#reconstructBlock(
      this.#y,
      x,
      y,
      log2Size,
      0,
      lumaMode,
      cbfLuma,
      transquantBypass,
      this.#currentQp + 6 * (this.#sps.bitDepth - 8),
    )

    if (this.#sps.chromaFormat !== 0 && (log2Size > 2 || this.#sps.chromaFormat === 3)) {
      const chromaShift = this.#sps.chromaFormat === 3 ? 0 : 1
      const chromaLog2 = log2Size - chromaShift
      const chromaX = x >> chromaShift
      const chromaY = y >> chromaShift
      const qpCb = chromaQp(this.#currentQp, this.#cbQpOffset, this.#sps.bitDepth === 10 ? 10 : 8)
      const qpCr = chromaQp(this.#currentQp, this.#crQpOffset, this.#sps.bitDepth === 10 ? 10 : 8)
      this.#reconstructBlock(
        this.#u,
        chromaX,
        chromaY,
        chromaLog2,
        1,
        chromaMode,
        cbfCb,
        transquantBypass,
        qpCb,
      )
      this.#reconstructBlock(
        this.#v,
        chromaX,
        chromaY,
        chromaLog2,
        2,
        chromaMode,
        cbfCr,
        transquantBypass,
        qpCr,
      )
    } else if (this.#sps.chromaFormat === 1 && blockIndex === 3) {
      const qpCb = chromaQp(this.#currentQp, this.#cbQpOffset, this.#sps.bitDepth === 10 ? 10 : 8)
      const qpCr = chromaQp(this.#currentQp, this.#crQpOffset, this.#sps.bitDepth === 10 ? 10 : 8)
      this.#reconstructBlock(
        this.#u,
        baseX >> 1,
        baseY >> 1,
        2,
        1,
        chromaMode,
        cbfCb,
        transquantBypass,
        qpCb,
      )
      this.#reconstructBlock(
        this.#v,
        baseX >> 1,
        baseY >> 1,
        2,
        2,
        chromaMode,
        cbfCr,
        transquantBypass,
        qpCr,
      )
    }
  }

  #markTransformEdges(x: number, y: number, size: number): void {
    if (x > 0 && x < this.#sps.codedWidth) {
      const unitX = x >>> 2
      const bottom = Math.min(this.#sps.codedHeight, y + size)
      for (let unitY = y >>> 2; unitY < Math.ceil(bottom / 4); unitY += 1) {
        this.#deblockEdges.vertical[unitY * this.#deblockEdges.widthIn4x4 + unitX] = 1
      }
    }
    if (y > 0 && y < this.#sps.codedHeight) {
      const unitY = y >>> 2
      const right = Math.min(this.#sps.codedWidth, x + size)
      for (let unitX = x >>> 2; unitX < Math.ceil(right / 4); unitX += 1) {
        this.#deblockEdges.horizontal[unitY * this.#deblockEdges.widthIn4x4 + unitX] = 1
      }
    }
  }

  #reconstructBlock(
    plane: SamplePlane,
    x: number,
    y: number,
    log2Size: number,
    component: 0 | 1 | 2,
    mode: number,
    coded: boolean,
    transquantBypass: boolean,
    qp: number,
  ): void {
    const size = 1 << log2Size
    const scratch = this.#blocks[log2Size - 2]
    if (!scratch) throw invalidInput('HEVC transform size is invalid')
    const intra = this.#interMode === 'intra'
    if (!intra && !coded) return
    let prediction: Int32Array | undefined
    const bitDepth = this.#sps.bitDepth === 10 ? 10 : 8
    if (intra) {
      const { top, left } = scratch.references
      left[0] = sampleAt(plane, x - 1, y - 1) ?? -1
      for (let i = 0; i < size * 2; i++) {
        top[i + 1] = sampleAt(plane, x + i, y - 1) ?? -1
        left[i + 1] = sampleAt(plane, x - 1, y + i) ?? -1
      }
      substituteHevcIntraReferences(scratch.references, bitDepth)
      prediction = predictHevcIntra(
        scratch.references,
        {
          bitDepth,
          component,
          mode,
          size: size === 4 ? 4 : size === 8 ? 8 : size === 16 ? 16 : 32,
          strongIntraSmoothing: this.#sps.strongIntraSmoothing,
        },
        scratch.prediction,
      )
    }
    let residual: Int32Array | undefined
    if (coded) {
      const block = decodeHevcResidual(
        this.#cabac,
        this.#contexts,
        {
          component,
          intraMode: mode,
          log2Size,
          signDataHiding: this.#pps.signDataHiding,
          transformSkipEnabled: this.#pps.transformSkipEnabled,
          transquantBypass,
        },
        scratch.residual,
      )
      const scalingFactors = this.#scalingFactors(log2Size, component)
      residual = inverseHevcTransform(
        block.coefficients,
        size,
        {
          bitDepth,
          component,
          intra,
          qp,
          ...(scalingFactors ? { scalingFactors } : {}),
          transformSkipped: block.transformSkipped,
          transquantBypass,
        },
        scratch.transform,
      )
    }
    const maximum = (1 << bitDepth) - 1
    const right = Math.min(plane.width, x + size)
    const bottom = Math.min(plane.height, y + size)
    for (let sampleY = y; sampleY < bottom; sampleY += 1) {
      for (let sampleX = x; sampleX < right; sampleX += 1) {
        const index = (sampleY - y) * size + sampleX - x
        const target = sampleY * plane.width + sampleX
        const predicted = prediction ? prediction[index] : plane.data[target]
        const value = (predicted ?? 0) + (residual?.[index] ?? 0)
        plane.data[target] = Math.max(0, Math.min(maximum, value))
      }
    }
    if (intra) markReconstructed(plane, x, y, size)
  }

  #scalingFactors(log2Size: number, component: 0 | 1 | 2): Int16Array | undefined {
    const lists = this.#pps.scalingLists ?? this.#sps.scalingLists
    if (!lists) return undefined
    const sizeId = log2Size - 2
    const list = lists.get(sizeId * 6 + component + (this.#interMode === 'intra' ? 0 : 3))
    if (!list) throw invalidInput('HEVC scaling list is missing for a transform block')
    const size = 1 << log2Size
    const sourceSize = sizeId === 0 ? 4 : 8
    const ratio = size / sourceSize
    const output = new Int16Array(size * size)
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        output[y * size + x] =
          list.coefficients[Math.floor(y / ratio) * sourceSize + Math.floor(x / ratio)] ?? 16
      }
    }
    if (ratio > 1) output[0] = list.dc
    return output
  }
}

export const decodeHevcIntraSlices = (
  nals: readonly { readonly data: Uint8Array; readonly type: number }[],
  parameterSets: {
    readonly pps: readonly HevcPpsInspection[]
    readonly sps: readonly HevcSpsInspection[]
  },
): DecodedHevcPicture => {
  const slices = nals.map((nal) => readHevcSliceData(nal.data, nal.type, parameterSets))
  return decodeHevcSliceData(slices, parameterSets)
}

export const decodeHevcSliceData = (
  slices: readonly HevcSliceData[],
  parameterSets: {
    readonly pps: readonly HevcPpsInspection[]
    readonly sps: readonly HevcSpsInspection[]
  },
  reference?: DecodedHevcPicture,
): DecodedHevcPicture => {
  const slice = slices[0]
  if (!slice) throw invalidInput('HEVC picture has no coded slices')
  const pps = parameterSets.pps.find((candidate) => candidate.id === slice.ppsId)
  const sps = parameterSets.sps.find((candidate) => candidate.id === slice.spsId)
  if (!pps || !sps) throw invalidInput('HEVC picture parameter sets are missing')
  return new RestrictedHevcPictureDecoder(slices, sps, pps, reference).decode()
}

export const decodeHevcIntraPicture = (
  nalUnit: Uint8Array,
  nalUnitType: number,
  parameterSets: {
    readonly pps: readonly HevcPpsInspection[]
    readonly sps: readonly HevcSpsInspection[]
  },
): DecodedHevcPicture =>
  decodeHevcIntraSlices([{ data: nalUnit, type: nalUnitType }], parameterSets)
