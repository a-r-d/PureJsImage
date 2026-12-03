import type { loadTileBands } from '../../accelerator-entries/wasm-avif-tiles.ts'
import type { PrepareAvifTiles } from '../../codecs/avif-decode.ts'
import type { ImageCodecAccelerator } from '../../accelerator.ts'
import type { ImageCodec } from '../../codec.ts'
import type { Av1Frame, Av1FrameHeader } from '../../codecs/av1-frame.ts'
import type { Av1DeferredRestoration, Av1EarlyFilter } from '../../codecs/av1-intra.ts'
import type {
  Av1FilterPlane,
  Av1PostFilterState,
  Av1RestorationPlaneState,
} from '../../codecs/av1-post-filter.ts'
import type { AvifRestorationFilterFactory } from '../../codecs/avif-decode.ts'
import { avifCodec } from '../../codecs/avif.ts'

const maxWidth = 4096
const maxRows = 32
const initialMemoryBytes = 12 * 65536
// The module reuses its linear memory across images. Reserve the native ceiling
// even when a subsequent image uses only a standalone filter or a small tile.
export const maximumAvifWasmBytes = 14 * 1024 * 1024
const recordBytes = 8

type Av1RestorePlaneBand = (
  plane: Av1FilterPlane,
  deblocked: Av1FilterPlane,
  output: Av1FilterPlane,
  unit: Av1RestorationPlaneState,
  unitRow: number,
  planeWidth: number,
  planeHeight: number,
  left: number,
  right: number,
  y: number,
  height: number,
  stripeStart: number,
  stripeEnd: number,
) => boolean

type EarlyPlanes = [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane]
type FilterReference = typeof import('../../codecs/av1-post-filter.ts')
type CdefBand = (
  width: number,
  shiftX: number,
  shiftY: number,
  monochrome: number,
  damping: number,
  topHalo: number,
  bottomHalo: number,
) => unknown
type DeblockBand = (
  stride: number,
  planeHeight: number,
  visibleWidth: number,
  visibleHeight: number,
  firstRow: number,
  rows: number,
  horizontal: number,
  luma: number,
  sharpness: number,
  segments: number,
) => unknown

const hasCdefStrength = (header: Av1FrameHeader): boolean =>
  header.cdefYPrimaryStrengths.some(Boolean) ||
  header.cdefYSecondaryStrengths.some(Boolean) ||
  header.cdefUvPrimaryStrengths.some(Boolean) ||
  header.cdefUvSecondaryStrengths.some(Boolean)

// Rebase the reference reader at a 64-row CDEF index boundary. It needs only
// the two original rows before the failed band. Restore the successful prefix
// after the reference finishes. All backups together cover at most 64 luma rows.
const finishCdef = (
  planes: EarlyPlanes,
  header: Av1FrameHeader,
  state: Av1PostFilterState,
  y: number,
  halo: readonly Uint8Array[],
  reference: FilterReference,
): void => {
  if (y === 0) {
    reference.applyAv1Cdef(planes, header, state)
    return
  }
  const start = Math.floor((y - 1) / 64) * 64
  const prefixes: (Uint8Array | Uint16Array)[] = []
  const suffix = (plane: Av1FilterPlane, p: number): Av1FilterPlane => {
    const shift = p ? state.chromaShiftY : 0
    const offset = (start >> shift) * plane.stride
    const end = (y >> shift) * plane.stride
    prefixes.push(plane.data.slice(offset, end))
    const previous = halo[p]
    if (previous) plane.data.set(previous, end - previous.length)
    return {
      ...plane,
      height: plane.height ? plane.height - (start >> shift) : 0,
      data: plane.data.subarray(offset),
    }
  }
  const rest: EarlyPlanes = [suffix(planes[0], 0), suffix(planes[1], 1), suffix(planes[2], 2)]
  const miStart = start >> 2
  reference.applyAv1Cdef(
    rest,
    { ...header, frameHeight: header.frameHeight - start },
    {
      ...state,
      miRows: state.miRows - miStart,
      contextMiRows: state.contextMiRows - miStart,
      skips: state.skips.subarray(miStart * state.contextMiColumns),
      cdefIndices: state.cdefIndices.subarray((start / 64) * state.cdefColumns),
    },
  )
  for (let p = 0; p < 3; p++) {
    const prefix = prefixes[p]
    if (prefix) rest[p]?.data.set(prefix)
  }
}

const applyCdefBands = (
  planes: EarlyPlanes,
  header: Av1FrameHeader,
  state: Av1PostFilterState,
  scratch: Uint8Array,
  run: CdefBand,
  reference: FilterReference,
): boolean => {
  const [luma, u] = planes
  const width = luma.stride
  const chromaRows = 8 >> state.chromaShiftY
  const outputOffset = width / 2 + 12 * width + 2 * (chromaRows + 4) * u.stride
  const halo = planes.map((plane) => new Uint8Array(2 * plane.stride))
  // Every input is copied before publication. A trap leaves the current band
  // untouched; the saved two original rows let TypeScript resume at that band.
  for (let y = 0; y < header.frameHeight; y += 8) {
    const row = y >> 2
    const sbRow = (y >> 6) * state.cdefColumns
    const skipRow = row * state.contextMiColumns
    const nextRow = skipRow + state.contextMiColumns
    for (let col = 0; col < state.miColumns; col += 2) {
      const index = (state.cdefIndices[sbRow + (col >> 4)] ?? 0) - 1
      const offset = col * 2
      if (
        index < 0 ||
        (state.skips[skipRow + col] === 1 &&
          state.skips[skipRow + col + 1] === 1 &&
          state.skips[nextRow + col] === 1 &&
          state.skips[nextRow + col + 1] === 1)
      ) {
        scratch.fill(0, offset, offset + 4)
      } else {
        scratch[offset] = header.cdefYPrimaryStrengths[index] ?? 0
        scratch[offset + 1] = header.cdefYSecondaryStrengths[index] ?? 0
        scratch[offset + 2] = header.cdefUvPrimaryStrengths[index] ?? 0
        scratch[offset + 3] = header.cdefUvSecondaryStrengths[index] ?? 0
      }
    }
    let offset = width / 2
    for (let p = 0; p < 3; p++) {
      const plane = planes[p],
        previous = halo[p]
      if (!plane || !previous) continue
      const first = y >> (p ? state.chromaShiftY : 0)
      const rows = p ? chromaRows : 8
      scratch.set(previous, offset)
      scratch.set(
        plane.data.subarray(first * plane.stride, (first + rows + 2) * plane.stride),
        offset + 2 * plane.stride,
      )
      offset += (rows + 4) * plane.stride
    }
    let success = false
    try {
      success =
        run(
          width,
          state.chromaShiftX,
          state.chromaShiftY,
          Number(u.width === 0),
          header.cdefDamping,
          Number(y > 0),
          Number(y + 8 < luma.height),
        ) === 0
    } catch {
      /* The reference resumes from unmodified input. */
    }
    if (!success || !scratch.byteLength) {
      finishCdef(planes, header, state, y, halo, reference)
      return false
    }
    offset = outputOffset
    for (let p = 0; p < 3; p++) {
      const plane = planes[p],
        previous = halo[p]
      if (!plane || !previous) continue
      const first = y >> (p ? state.chromaShiftY : 0)
      const size = (p ? chromaRows : 8) * plane.stride
      const end = first * plane.stride + size
      previous.set(plane.data.subarray(end - previous.length, end))
      plane.data.set(scratch.subarray(offset, offset + size), first * plane.stride)
      offset += size
    }
  }
  return true
}

const emptyExtent = new Uint8Array(0)
type Extents = [Uint8Array, Uint8Array, Uint8Array]

// An interrupted vertical pass can resume on independent four-row strips.
// A horizontal pass can resume on independent four-column strips. Their
// original pixel stride and global edge coordinates preserve the filter order,
// thresholds, and odd frame edges of the reference. Only metadata is gathered.
const finishDeblock = (
  planes: EarlyPlanes,
  header: Av1FrameHeader,
  state: Av1PostFilterState,
  planeIndex: number,
  pass: number,
  first: number,
  reference: FilterReference,
): void => {
  const plane = planes[planeIndex],
    transformWidths = state.transformWidths[planeIndex],
    transformHeights = state.transformHeights[planeIndex]
  if (!plane || !transformWidths || !transformHeights) return
  const shiftX = planeIndex ? state.chromaShiftX : 0,
    shiftY = planeIndex ? state.chromaShiftY : 0
  const stepX = 1 << shiftX,
    stepY = 1 << shiftY,
    columns = plane.stride / 4
  const widths: Extents = [emptyExtent, emptyExtent, emptyExtent]
  const heights: Extents = [emptyExtent, emptyExtent, emptyExtent]
  const selected: EarlyPlanes = [...planes]
  const planeState = { ...state, transformWidths: widths, transformHeights: heights }
  if (pass === 0) {
    // Keep four preceding pixel rows addressable. At an unusually sized outer
    // edge the reference can read across a packed row boundary. An eight-row
    // vertical extent suppresses the synthetic strip's horizontal edge at y=4.
    const activeHeights = new Uint8Array(columns)
    heights[planeIndex] = activeHeights
    const visibleRows = Math.ceil(header.frameHeight / stepY)
    for (let y = first; y < visibleRows; y += 4) {
      const leadingRows = Math.min(4, y)
      const miStart = (leadingRows / 4) * stepY
      const stripHeader = { ...header, frameHeight: (leadingRows + 4) * stepY }
      const offset = (y / 4) * columns
      widths[planeIndex] = transformWidths.subarray(offset, offset + columns)
      for (let col = 0; col < columns; col++)
        activeHeights[col] = transformHeights[offset + col] ? 8 : 0
      selected[planeIndex] = {
        ...plane,
        data: plane.data.subarray((y - leadingRows) * plane.stride),
      }
      reference.applyAv1LoopFilter(selected, stripHeader, {
        ...planeState,
        miRowStart: miStart,
        miRows: miStart + stepY,
        contextMiRows: stepY,
        segmentIds: state.segmentIds.subarray(((y << shiftY) / 4) * state.miColumns),
      })
    }
  }
  const rows = plane.height / 4
  const columnWidths = new Uint8Array(rows),
    columnHeights = new Uint8Array(rows)
  widths[planeIndex] = columnWidths
  heights[planeIndex] = columnHeights
  const segments = state.segmentIds.length ? new Uint8Array(state.miRows * stepX) : emptyExtent
  const stripHeader = { ...header, frameWidth: 4 * stepX }
  const stripState = {
    ...planeState,
    miColumns: stepX,
    contextMiColumns: stepX,
    segmentIds: segments,
  }
  const visibleColumns = Math.ceil(header.frameWidth / stepX)
  for (let x = 0; x < visibleColumns; x += 4) {
    const col = x / 4
    for (let r = 0; r < rows; r++) {
      columnHeights[r] = transformHeights[r * columns + col] ?? 0
      columnWidths[r] = pass === 1 && r * 4 < first ? 0 : (transformWidths[r * columns + col] ?? 0)
      if (segments.length) {
        const miRow = (r << shiftY) | shiftY
        segments[miRow * stepX + shiftX] =
          state.segmentIds[miRow * state.miColumns + ((col << shiftX) | shiftX)] ?? 0
      }
    }
    selected[planeIndex] = { ...plane, data: plane.data.subarray(x) }
    reference.applyAv1LoopFilter(selected, stripHeader, stripState)
  }
  for (let next = planeIndex + 1; next < 3; next++) {
    widths[next] = state.transformWidths[next] ?? emptyExtent
    heights[next] = state.transformHeights[next] ?? emptyExtent
  }
  widths[planeIndex] = emptyExtent
  heights[planeIndex] = emptyExtent
  if (planeIndex < 2) reference.applyAv1LoopFilter(planes, header, planeState)
}

const deblockLevels = (header: Av1FrameHeader, index: number): Uint8Array => {
  const result = new Uint8Array(8)
  for (let segment = 0; segment < 8; segment++) {
    const delta = header.segmentation.featureEnabled[segment]?.[index + 1]
      ? (header.segmentation.featureData[segment]?.[index + 1] ?? 0)
      : 0
    let level = Math.max(0, Math.min(63, (header.loopFilterLevels[index] ?? 0) + delta))
    if (header.loopFilterDeltaEnabled)
      level = Math.max(
        0,
        Math.min(63, level + ((header.loopFilterRefDeltas[0] ?? 0) << (level >> 5))),
      )
    result[segment] = level
  }
  return result
}

const applyDeblockBands = (
  planes: EarlyPlanes,
  header: Av1FrameHeader,
  state: Av1PostFilterState,
  scratch: Uint8Array,
  run: DeblockBand,
  reference: FilterReference,
): boolean => {
  for (let p = 0; p < 3; p++) {
    const plane = planes[p]
    if (!plane?.stride || (p && !header.loopFilterLevels[p + 1])) continue
    const sx = p ? state.chromaShiftX : 0,
      sy = p ? state.chromaShiftY : 0
    const stride = plane.stride,
      cols = stride / 4
    const width = Math.ceil(header.frameWidth / (1 << sx)),
      height = Math.ceil(header.frameHeight / (1 << sy))
    for (let pass = state.verticalDeblockComplete ? 1 : 0; pass < 2; pass++) {
      const extents = (pass ? state.transformHeights : state.transformWidths)[p]
      const other = (pass ? state.transformWidths : state.transformHeights)[p]
      if (!extents || !other) continue
      const levels = deblockLevels(header, p === 0 ? pass : p + 1)
      if (!levels.some(Boolean)) continue
      scratch.set(levels)
      for (let y = 0; y < height; y += maxRows) {
        const rows = Math.min(maxRows, plane.height - y)
        const start = (y / 4) * cols,
          count = (rows / 4) * cols
        if (y) scratch.set(extents.subarray(start - cols, start), 8)
        else scratch.fill(0, 8, 8 + cols)
        scratch.set(extents.subarray(start, start + count), 8 + cols)
        scratch.set(other.subarray(start, start + count), 8 + cols + count)
        let offset = 8 + cols + 2 * count
        const segments = state.segmentIds.length !== 0
        if (segments) {
          if (sx === 0 && sy === 0)
            scratch.set(state.segmentIds.subarray(start, start + count), offset)
          else {
            for (let r = 0; r < rows / 4; r++) {
              const miRow = (((y / 4 + r) << sy) | sy) * state.miColumns
              for (let col = 0; col < cols; col++)
                scratch[offset + r * cols + col] = state.segmentIds[miRow + ((col << sx) | sx)] ?? 0
            }
          }
          offset += count
        }
        const top = pass ? Math.max(0, y - 7) : y
        const end = pass ? Math.min(plane.height, y + rows + 7) : y + rows
        const pixels = plane.data.subarray(top * stride, end * stride)
        scratch.set(pixels, offset)
        let success = false
        try {
          success =
            run(
              stride,
              plane.height,
              width,
              height,
              y,
              rows,
              pass,
              Number(p === 0),
              header.loopFilterSharpness,
              Number(segments),
            ) === 0
        } catch {
          /* Resume this pass from the unmodified plane band. */
        }
        if (!success || !scratch.byteLength) {
          finishDeblock(planes, header, state, p, pass, y, reference)
          return false
        }
        pixels.set(scratch.subarray(offset, offset + pixels.length))
      }
    }
  }
  return true
}

// Each internal restoration stripe crosses four rows of the padded plane.
// Copy each group contiguously before CDEF starts writing into that plane.
const deblockedBoundaries = (
  plane: Av1FilterPlane,
  shift: number,
  frameHeight: number,
): Av1FilterPlane => {
  if (!plane.width) return plane
  const stripes = Math.floor((frameHeight + 7) / 64)
  const data = new Uint8Array(stripes * 4 * plane.stride)
  const rowOffsets = new Int32Array(plane.height).fill(-1)
  for (let i = 0; i < stripes; i++) {
    const y = ((56 + i * 64) >> shift) - 2
    data.set(plane.data.subarray(y * plane.stride, (y + 4) * plane.stride), 4 * i * plane.stride)
    for (let j = 0; j < 4; j++) rowOffsets[y + j] = 4 * i + j
  }
  return { ...plane, data, rowOffsets }
}

const earlyFilter =
  (
    scratch: Uint8Array,
    cdefBand: CdefBand,
    deblockBand: DeblockBand,
    reference: FilterReference,
    disable: () => void,
  ): Av1EarlyFilter =>
  (planes, header, state, immutableRestorationInput) => {
    if (
      !scratch.byteLength ||
      !immutableRestorationInput ||
      state.bitDepth !== 8 ||
      state.miColumnStart !== 0 ||
      state.miRowStart !== 0 ||
      state.contextMiColumns !== state.miColumns ||
      state.contextMiRows !== state.miRows
    )
      return reference.applyAv1DeblockAndCdef(planes, header, state, immutableRestorationInput)
    const success = applyDeblockBands(planes, header, state, scratch, deblockBand, reference)
    if (!success) disable()
    const hasCdef = hasCdefStrength(header) && state.cdefIndices.some(Boolean)
    const hasRestoration = state.restoration.some((plane) => plane.types.some(Boolean))
    const deblocked: EarlyPlanes =
      hasCdef && hasRestoration
        ? [
            deblockedBoundaries(planes[0], 0, header.frameHeight),
            deblockedBoundaries(planes[1], state.chromaShiftY, header.frameHeight),
            deblockedBoundaries(planes[2], state.chromaShiftY, header.frameHeight),
          ]
        : planes
    if (hasCdef) {
      if (!success) reference.applyAv1Cdef(planes, header, state)
      else if (!applyCdefBands(planes, header, state, scratch, cdefBand, reference)) disable()
    }
    return { cdef: planes, deblocked, hasRestoration }
  }

interface AvifKernels {
  readonly memory: WebAssembly.Memory
  readonly exports: WebAssembly.Exports
  readonly workspaceAddress: number
  readonly tiles: ReturnType<typeof loadTileBands>
  readonly restore: Av1RestorePlaneBand
  readonly early: (disable: () => void) => Av1EarlyFilter
}

export const loadAvifKernels = async (
  load: () => Promise<WebAssembly.Instance>,
): Promise<AvifKernels | undefined> => {
  try {
    const { exports } = await load()
    const {
      memory,
      avif_restoration_abi: abi,
      avif_band_workspace: workspace,
      avif_restore_band: run,
      avif_cdef_band: cdefBand,
      avif_deblock_band: deblockBand,
    } = exports
    if (
      !(memory instanceof WebAssembly.Memory) ||
      memory.buffer.byteLength > initialMemoryBytes ||
      typeof abi !== 'function' ||
      abi() !== 1 ||
      typeof workspace !== 'function' ||
      typeof deblockBand !== 'function' ||
      typeof cdefBand !== 'function' ||
      typeof run !== 'function'
    )
      return undefined
    const pointer: unknown = workspace()
    const capacity =
      (maxWidth / 32) * recordBytes + (maxWidth + 6) * (maxRows + 6) + maxWidth * maxRows
    if (
      typeof pointer !== 'number' ||
      !Number.isSafeInteger(pointer) ||
      pointer <= 0 ||
      pointer + capacity > memory.buffer.byteLength
    )
      return undefined
    let view = new Uint8Array(memory.buffer, pointer, capacity)
    const workspaceView = () => {
      if (view.buffer !== memory.buffer) view = new Uint8Array(memory.buffer, pointer, capacity)
      return view
    }

    const restore: Av1RestorePlaneBand = (
      plane,
      deblocked,
      output,
      unit,
      unitRow,
      planeWidth,
      planeHeight,
      left,
      right,
      y,
      height,
      stripeStart,
      stripeEnd,
    ) => {
      const scratch = workspaceView()
      const width = right - left
      if (
        !(plane.data instanceof Uint8Array) ||
        !(deblocked.data instanceof Uint8Array) ||
        !(output.data instanceof Uint8Array) ||
        planeWidth > maxWidth ||
        height > maxRows ||
        width < 1 ||
        left < 0 ||
        right > planeWidth ||
        height < 1 ||
        y + height > planeHeight ||
        (height - 1) * output.stride + right > output.data.length
      )
        return false
      const firstUnit = Math.min(unit.columns - 1, Math.floor(left / unit.unitSize))
      const lastUnit = Math.min(unit.columns - 1, Math.floor((right - 1) / unit.unitSize))
      let filtered = false
      for (let column = firstUnit; column <= lastUnit; column++) {
        const index = unitRow * unit.columns + column
        const offset = column * recordBytes
        const type = unit.types[index] ?? 0
        scratch[offset] = type
        if (type === 1) {
          scratch.set(unit.wiener.subarray(index * 6, index * 6 + 6), offset + 1)
        } else if (type === 2) {
          scratch[offset + 1] = unit.sgrSets[index] ?? 0
          scratch[offset + 2] = unit.sgrXqd[index * 2] ?? 0
          scratch[offset + 3] = unit.sgrXqd[index * 2 + 1] ?? 0
        }
        if (type !== 0) filtered = true
      }
      if (!filtered) return true
      // Pack the crop and its halo once. Stripe crossings take their two
      // nearest deblocked rows, with the same clipping as the reference.
      const stride = width + 6
      const inputOffset = unit.columns * recordBytes
      const startX = Math.max(0, left - 3)
      const endX = Math.min(planeWidth, right + 3)
      const leftPad = Math.max(0, 3 - left)
      for (let row = 0; row < height + 6; row++) {
        const sy = Math.max(0, Math.min(planeHeight - 1, y + row - 3))
        let data = plane.data
        let offset = sy * plane.stride
        let sourceWidth = planeWidth
        if (sy < stripeStart || sy > stripeEnd) {
          const by = Math.max(stripeStart - 2, Math.min(stripeEnd + 2, sy))
          const index = deblocked.rowOffsets
            ? (deblocked.rowOffsets[by] ?? -1)
            : by - (deblocked.yOrigin ?? 0)
          offset = index * deblocked.stride
          data = deblocked.data
          sourceWidth = Math.min(deblocked.width, planeWidth)
          if (index < 0 || index >= (deblocked.storageHeight ?? deblocked.height)) sourceWidth = 0
        }
        const target = inputOffset + row * stride
        const n = Math.max(0, Math.min(sourceWidth, endX) - startX)
        if (leftPad) scratch.fill(sourceWidth ? (data[offset] ?? 0) : 0, target, target + leftPad)
        if (n) scratch.set(data.subarray(offset + startX, offset + startX + n), target + leftPad)
        if (leftPad + n < stride) {
          const edge = sourceWidth === planeWidth ? (data[offset + planeWidth - 1] ?? 0) : 0
          scratch.fill(edge, target + leftPad + n, target + stride)
        }
      }
      if (run(planeWidth, left, width, height, unit.unitSize) !== 0) return false
      // Only successful complete calls publish pixels. A trap leaves the
      // destination unchanged, including any earlier bands already yielded.
      const dest = inputOffset + stride * (height + 6)
      for (let row = 0; row < height; row++) {
        const start = dest + row * width
        output.data.set(scratch.subarray(start, start + width), row * output.stride + left)
      }
      return true
    }
    const [reference, tileKernel] = await Promise.all([
      import('../../codecs/av1-post-filter.ts'),
      import('../../accelerator-entries/wasm-avif-tiles.ts').catch(() => undefined),
    ])
    return {
      exports,
      memory,
      workspaceAddress: pointer,
      restore,
      tiles: tileKernel?.loadTileBands(exports, memory, deblockLevels),
      early:
        (disable) =>
        (...args) =>
          earlyFilter(
            workspaceView(),
            (...args) => cdefBand(...args),
            (...args) => deblockBand(...args),
            reference,
            disable,
          )(...args),
    }
  } catch {
    return undefined
  }
}

// A reader publishes a band only after all its planes are ready. On failure,
// remake the current band from immutable inputs, then use its reference reader.
const acceleratedReader = (
  { cdef, deblocked, header, state }: Av1DeferredRestoration,
  kernel: Av1RestorePlaneBand,
): AvifRestorationFilterFactory => {
  let available = true
  return (reference) => {
    if (!available) return reference()
    let fallback: ReturnType<typeof reference> | undefined
    return (lumaY, current, left, right, rows = 32) => {
      if (available) {
        try {
          const lumaStripeStart = Math.floor((lumaY + 8) / 64) * 64 - 8
          for (let i = 0; i < 3; i++) {
            const plane = cdef[i],
              boundary = deblocked[i],
              output = current[i],
              unit = state.restoration[i]
            if (!plane || !boundary || !output || !unit || !plane.width || !plane.height) continue
            const shiftX = i ? state.chromaShiftX : 0
            const shiftY = i ? state.chromaShiftY : 0
            const width = Math.ceil(header.upscaledWidth / (1 << shiftX))
            const height = Math.ceil(header.frameHeight / (1 << shiftY))
            const y = lumaY >> shiftY
            const bandHeight = Math.min(rows >> shiftY, height - y)
            if (bandHeight <= 0) continue
            const first = left >> shiftX
            const end = Math.min(width, Math.ceil(right / (1 << shiftX)))
            const offset = y * plane.stride
            output.data.set(plane.data.subarray(offset, offset + bandHeight * plane.stride))
            const unitRow = Math.min(
              unit.rows - 1,
              Math.floor(((lumaY + 8) >> shiftY) / unit.unitSize),
            )
            const stripeStart = lumaStripeStart >> shiftY
            if (
              end > first &&
              !kernel(
                plane,
                boundary,
                output,
                unit,
                unitRow,
                width,
                height,
                first,
                end,
                y,
                bandHeight,
                stripeStart,
                stripeStart + (64 >> shiftY) - 1,
              )
            ) {
              available = false
              break
            }
          }
          if (available) return
        } catch {
          available = false
        }
      }
      fallback ??= reference()
      fallback(lumaY, current, left, right, rows)
    }
  }
}

export interface WasmAvifAcceleratorOptions {
  /** Auto tries SIMD first, then scalar. Kernel failures resume with TypeScript. */
  readonly variant?: 'auto' | 'scalar' | 'simd'
  /** Minimum image area for tile reconstruction. Defaults to 16,384 pixels. */
  readonly minimumPixels?: number
}

// Alpha and neighboring grid columns need independent writable memories. They
// can instantiate the same immutable compiled module without fetching it again.
export const cachedAvifInstances = (
  bytes: (variant: 'scalar' | 'simd') => Promise<BufferSource>,
) => {
  const modules = new Map<'scalar' | 'simd', Promise<WebAssembly.Module>>()
  return async (variant: 'scalar' | 'simd'): Promise<WebAssembly.Instance> => {
    let compiled = modules.get(variant)
    if (!compiled) {
      compiled = bytes(variant).then((data) => WebAssembly.compile(data))
      modules.set(variant, compiled)
      // A new accelerator may retry a temporary failure reading its asset.
      compiled.catch(() => modules.delete(variant))
    }
    return WebAssembly.instantiate(await compiled)
  }
}

export const createWasmAvifAcceleratorWithLoader = (
  load: (variant: 'scalar' | 'simd') => Promise<WebAssembly.Instance>,
  options: WasmAvifAcceleratorOptions = {},
): ImageCodecAccelerator => {
  const minimumPixels = options.minimumPixels ?? 16384
  if (!Number.isSafeInteger(minimumPixels) || minimumPixels < 1)
    throw new Error('AVIF WASM minimumPixels must be a positive integer')
  let kernel: Promise<AvifKernels | undefined> | undefined
  let auxiliaryKernel: typeof kernel
  const loadSelected = async () => {
    const variant = options.variant ?? 'auto'
    if (variant === 'scalar') return loadAvifKernels(() => load('scalar'))
    const simd = await loadAvifKernels(() => load('simd'))
    if (simd || variant === 'simd') return simd
    return loadAvifKernels(() => load('scalar'))
  }
  const prepare = async (restoration: Av1DeferredRestoration, availableBytes: number) => {
    if (
      restoration.header.upscaledWidth > maxWidth ||
      availableBytes < maximumAvifWasmBytes ||
      typeof WebAssembly !== 'object'
    )
      return undefined
    kernel ??= loadSelected()
    const loaded = await kernel
    return loaded ? acceleratedReader(restoration, loaded.restore) : undefined
  }
  const prepareEarly = async (frame: Av1Frame, availableBytes: number, disable: () => void) => {
    const width = Math.ceil(frame.header.frameWidth / 8) * 8
    // Include the largest bounded prefix backup on an execution failure.
    if (
      width > maxWidth ||
      availableBytes < maximumAvifWasmBytes + width * 3 * 96 + 12 * frame.header.frameHeight ||
      (!hasCdefStrength(frame.header) &&
        !frame.header.loopFilterLevels.some(Boolean) &&
        !frame.header.segmentation.enabled) ||
      typeof WebAssembly !== 'object'
    )
      return undefined
    kernel ??= loadSelected()
    return (await kernel)?.early(disable)
  }
  return Object.freeze({
    format: 'avif',
    kind: 'wasm',
    id: 'rust-wasm-avif',
    accelerate(reference: ImageCodec): ImageCodec {
      if (reference !== avifCodec)
        throw new Error('AVIF acceleration requires the PureJsImage AVIF codec')
      return {
        ...reference,
        async createDecoder(source, limits, options) {
          const { createAvifDecoder } = await import('../../codecs/avif-decode.ts')
          let available = true
          const prepareTiles: PrepareAvifTiles = async (sequence, frame, bytes, filteredBudget) => {
            if (typeof WebAssembly !== 'object') return undefined
            try {
              const { tileWorkingBytes, filteredTileWorkingBytes } = await import(
                '../../accelerator-entries/wasm-avif-tiles.ts'
              )
              const required = tileWorkingBytes(sequence, frame, minimumPixels)
              if (!Number.isFinite(required)) return undefined
              const classic = bytes >= Math.max(required, maximumAvifWasmBytes)
              if (!classic && filteredBudget < filteredTileWorkingBytes(sequence, frame))
                return undefined
              kernel ??= loadSelected()
              const tiles = await (await kernel)?.tiles?.(
                sequence,
                frame,
                options?.tolerantDecoding === true,
                filteredBudget,
              )
              // High-depth filtered reconstruction requires the bounded stream reader.
              if (sequence.bitDepth === 10 && filteredBudget > 0 && !tiles?.filtered)
                return undefined
              return classic || tiles?.filtered ? tiles : undefined
            } catch {
              return undefined
            }
          }
          // The first two instances are reused across decodes. Additional grid
          // columns live only as long as this decoder and its bounded streams.
          const extra: Promise<AvifKernels | undefined>[] = []
          const context = async (slot: number, independent = false) => {
            let selected: Promise<AvifKernels | undefined>
            if (!independent && slot === 0) {
              kernel ??= loadSelected()
              selected = kernel
            } else if (!independent && slot === 1) {
              auxiliaryKernel ??= loadSelected()
              selected = auxiliaryKernel
            } else {
              const index = independent ? slot : slot - 2
              const existing = extra[index] ?? loadSelected()
              extra[index] = existing
              selected = existing
            }
            const k = await selected
            if (!k?.tiles) return undefined
            const { loadAlphaMerge } = await import('../../accelerator-entries/wasm-avif-alpha.ts')
            return {
              memory: k.memory,
              tiles: k.tiles,
              merge: loadAlphaMerge(k.exports, k.memory, k.workspaceAddress),
            }
          }
          return createAvifDecoder(
            source,
            limits,
            options,
            (state, bytes) => (available ? prepare(state, bytes) : Promise.resolve(undefined)),
            (frame, bytes) =>
              prepareEarly(frame, bytes, () => {
                available = false
              }),
            prepareTiles,
            async (inspection, limits) => {
              if (typeof WebAssembly !== 'object') return undefined
              const alpha = await import('../../accelerator-entries/wasm-avif-alpha.ts').catch(
                () => undefined,
              )
              if (!alpha) return undefined
              return alpha
                .prepareAlphaDecoder(
                  inspection,
                  limits,
                  minimumPixels,
                  options?.tolerantDecoding === true,
                  context,
                )
                .catch(() => undefined)
            },
            async (cells, limits) => {
              if (typeof WebAssembly !== 'object') return undefined
              const grid = await import('../../accelerator-entries/wasm-avif-grid.ts').catch(
                () => undefined,
              )
              return grid
                ?.prepareGridDecoder(
                  cells,
                  limits,
                  minimumPixels,
                  options?.tolerantDecoding === true,
                  context,
                )
                .catch(() => undefined)
            },
          )
        },
      }
    },
  })
}
