import { maximumAvifWasmBytes } from '../accelerators/wasm/avif.ts'
import { MAX_BOUNDED_AVIF_WORKING_BYTES } from '../codecs/avif-validation.ts'
import type { AvifPreparedTiles } from '../codecs/avif-decode.ts'
import type { Av1SequenceHeader } from '../codecs/av1.ts'
import type { Av1Frame, Av1FrameHeader } from '../codecs/av1-frame.ts'
import type { Av1TileBands } from '../codecs/av1-intra.ts'

export const tileMatrixShapes = [
  [4, 4],
  [8, 8],
  [16, 16],
  [32, 32],
  [4, 8],
  [8, 4],
  [8, 16],
  [16, 8],
  [16, 32],
  [32, 16],
  [4, 16],
  [16, 4],
  [8, 32],
  [32, 8],
] as const

// Linear memory grows in 64 KiB pages. Charge simultaneous readers before
// opening any of them, including the high-water mark from earlier cells.
export const nativeBytesPerReader = (fixedBytes: number, readers: number): number =>
  Math.min(
    maximumAvifWasmBytes,
    Math.floor((MAX_BOUNDED_AVIF_WORKING_BYTES - fixedBytes) / (readers * 65536)) * 65536,
  )

export const tileWorkingBytes = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  minimumPixels: number,
  paired = false,
): number => {
  const h = frame.header
  const tile = frame.tiles[0]
  const rows = sequence.use128x128Superblock ? 128 : 64
  const guided = h.restorationTypes.some((type) => type > 1)
  const highDepthTile =
    sequence.bitDepth === 10 &&
    (guided
      ? sequence.chromaSubsampling === '444'
      : (paired && (sequence.monochrome || sequence.chromaSubsampling === '444')) ||
        sequence.chromaSubsampling === '420' ||
        (frame.tiles.length > 1 && h.allLossless && sequence.chromaSubsampling === '444')) &&
    (h.frameWidth <= 2048 || h.allLossless) &&
    !h.allowScreenContentTools
  if (
    (sequence.bitDepth !== 8 && !highDepthTile) ||
    !['400', '420', '444'].includes(sequence.chromaSubsampling) ||
    frame.tiles.length !== h.tileColumns * h.tileRows ||
    !tile ||
    h.allowIntrabc ||
    h.segmentation.enabled ||
    h.deltaLfPresent ||
    h.frameWidth !== h.upscaledWidth ||
    h.frameWidth > 4096 ||
    h.frameHeight > 65536 ||
    h.frameWidth * h.frameHeight < minimumPixels ||
    frame.tiles.some(
      (t) =>
        t.data.length >
        8192 +
          4 *
            Math.min(h.frameWidth - t.miColumnStart * 4, (t.miColumnEnd - t.miColumnStart) * 4) *
            rows,
    )
  )
    return Infinity
  const stride = Math.ceil(h.frameWidth / 8) * 8
  // Three full-width planes cover 4:4:4. Include the filter maps, restoration
  // records, module statics and rounding to the next linear-memory page.
  return 13 * 65536 + tile.data.length + stride * (rows + 1) * 4
}

// Include the resident maximum WASM arena even after decoding a wider image,
// and the simultaneous TypeScript replay ring, filter windows, restoration
// scratch and one published RGBA block. Replay uses at most four superblock
// rows. Only the compressed input depends on image height.
export const filteredTileWorkingBytes = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  nativeBytes = maximumAvifWasmBytes,
): number => {
  const sb = sequence.use128x128Superblock ? 128 : 64
  const width = Math.ceil(frame.header.frameWidth / 8) * 8
  const rows = Math.min(4 * sb, Math.ceil(frame.header.frameHeight / 8) * 8)
  const chromaArea = sequence.monochrome ? 0 : sequence.chromaSubsampling === '420' ? 0.5 : 2
  const pixels = width * rows
  // Screen content adds two sizes and three eight-entry u16 palettes per 4x4 cell.
  const contextBytesPerPixel = frame.header.allowScreenContentTools ? 5 : 2
  // Three pixel windows, two transform maps and the tile reader's bounded
  // contexts (including its three palette caches) account for these limits.
  return (
    nativeBytes +
    (frame.header.tileColumns - 1) * 2 * 1024 * 1024 +
    pixels * (contextBytesPerPixel + (sequence.bitDepth === 8 ? 4 : 8) * (1 + chromaArea)) +
    width * 160
  )
}

const address = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

export const loadTileBands = (
  exports: WebAssembly.Exports,
  memory: WebAssembly.Memory,
  deblockLevels: (header: Av1FrameHeader, index: number) => Uint8Array,
) => {
  const {
    avif_tile_header: header,
    avif_tile_directory: directory,
    avif_tile_prepare: prepare,
    avif_tile_band: run,
  } = exports
  if (
    typeof header !== 'function' ||
    typeof directory !== 'function' ||
    typeof prepare !== 'function' ||
    typeof run !== 'function'
  )
    return undefined
  const parameterAddress: unknown = header()
  const directoryAddress: unknown = directory()
  if (
    !address(parameterAddress) ||
    !address(directoryAddress) ||
    parameterAddress % 4 ||
    directoryAddress % 4 ||
    parameterAddress + 148 > memory.buffer.byteLength ||
    directoryAddress + 64 > memory.buffer.byteLength
  )
    return undefined
  // Only one synchronous band uses the module at a time. Interleaved streams
  // resume in the reference reader if another tile has taken over the state.
  let generation = 0
  return async (
    sequence: Av1SequenceHeader,
    frame: Av1Frame,
    tolerant: boolean,
    filteredBudget = 0,
    nativeBytes = maximumAvifWasmBytes,
  ): Promise<AvifPreparedTiles> => {
    const h = frame.header
    const sb = sequence.use128x128Superblock ? 128 : 64
    const shift = sequence.chromaSubsampling === '420' ? 1 : 0
    const parameters = [
      h.frameWidth,
      h.frameHeight,
      sb,
      Number(sequence.monochrome),
      shift,
      Number(!h.disableCdfUpdate),
      Number(sequence.enableFilterIntra),
      Number(sequence.enableIntraEdgeFilter),
      Number(sequence.enableCdef),
      h.cdefBits,
      h.baseQuantizer,
      Number(h.deltaQPresent),
      h.deltaQResolution,
      Number(h.transformMode === 'select'),
      Number(h.codedLossless),
      Number(h.reducedTransformSet),
      h.restorationTypes[0] ?? 0,
      h.restorationTypes[1] ?? 0,
      h.restorationTypes[2] ?? 0,
      h.restorationUnitSizes[0] ?? 0,
      h.restorationUnitSizes[1] ?? 0,
      h.restorationUnitSizes[2] ?? 0,
      h.deltaYDc,
      h.deltaUDc,
      h.deltaVDc,
      0,
      h.deltaUAc,
      h.deltaVAc,
      ...(h.usingQMatrix ? [h.qmY, h.qmU, h.qmV] : [15, 15, 15]),
      Number(tolerant),
      Number(h.allowScreenContentTools),
    ]
    const tile = frame.tiles[0]
    const multi =
      frame.tiles.length > 1
        ? (await import('./wasm-avif-multi.ts')).multiTileInput(exports, memory, frame)
        : undefined
    const matrices = h.usingQMatrix ? await import('../codecs/av1-qmatrix.ts') : undefined
    // The distinct entry point prevents a module with the byte-only ABI from
    // writing 8-bit samples into a high-depth reconstruction ring.
    const prepareTile =
      sequence.bitDepth === 10
        ? h.restorationTypes.some((type) => type > 1)
          ? exports.avif_tile_prepare_10_sgr
          : exports.avif_tile_prepare_10
        : prepare
    const limitedPrepare = exports.avif_bounded_tile_prepare
    const open = (filters: boolean, streamed: boolean) => {
      if (!tile || typeof prepareTile !== 'function' || parameters.length !== 33) return undefined
      const session = ++generation
      try {
        const levels =
          filters && !h.allLossless
            ? [0, 2, 3].map((index) =>
                index && !h.loopFilterLevels[index] ? 0 : (deblockLevels(h, index)[0] ?? 0),
              )
            : [0, 0, 0]
        new Uint32Array(memory.buffer, parameterAddress, 37).set([
          ...parameters,
          ...levels,
          h.loopFilterSharpness,
        ])
        if (frame.tiles.length > 1 && (!streamed || !multi)) return undefined
        multi?.prepare()
        const length = multi ? h.tileColumns : tile.data.length
        const mode = multi ? 2 : Number(streamed)
        const input: unknown =
          nativeBytes === maximumAvifWasmBytes
            ? prepareTile(length, mode)
            : typeof limitedPrepare === 'function' &&
              limitedPrepare(length, mode, sequence.bitDepth, Math.floor(nativeBytes / 65536))
        if (!address(input)) return undefined
        if (!multi) new Uint8Array(memory.buffer, input, tile.data.length).set(tile.data)
        const base = input + tile.data.length
        const dir = new Uint32Array(memory.buffer, directoryAddress, 16)
        if (matrices) {
          const first = dir[13]
          if (!address(first)) return undefined
          const target = new Uint8Array(memory.buffer, first, 3 * 3344)
          for (const p of [0, 1, 2] as const) {
            const level = [h.qmY, h.qmU, h.qmV][p]
            if (level === undefined || level === 15) continue
            let at = p * 3344
            for (const [w, ht] of tileMatrixShapes) {
              const matrix = matrices.av1InverseQuantizationMatrix(level, p, w, ht)
              if (!matrix) return undefined
              target.set(matrix, at)
              at += matrix.length
            }
          }
        }
        const buffer = memory.buffer
        return {
          buffer,
          base,
          dir,
          current: () => generation === session && buffer === memory.buffer,
        }
      } catch {
        return undefined
      }
    }
    const bands: Av1TileBands = (planes, state) => {
      const active = open(!!state, false)
      if (!active) return undefined
      const { buffer, base, dir } = active
      const field = (i: number, n: number) => new Uint8Array(buffer, base + (dir[i] ?? 0), n)
      return (y) => {
        try {
          if (!active.current() || run(y) !== 0) return false
          for (const p of [0, 1, 2] as const) {
            const plane = planes[p]
            if (!plane.width) continue
            const sy = y >> (p ? shift : 0)
            const rows = Math.min(sb >> (p ? shift : 0), plane.height - sy)
            const samples =
              sequence.bitDepth === 10
                ? new Uint16Array(buffer, base + (dir[3 * p] ?? 0), rows * plane.stride)
                : field(3 * p, rows * plane.stride)
            const store = plane.storageHeight ?? plane.height
            const start = sy % store
            const n = Math.min(rows, store - start) * plane.stride
            plane.data.set(samples.subarray(0, n), start * plane.stride)
            if (n < samples.length) plane.data.set(samples.subarray(n))
            if (state) {
              const mi = (sy >> 2) * (plane.stride >> 2)
              const count = samples.length / 16
              state.transformWidths[p].set(field(3 * p + 1, count), mi)
              state.transformHeights[p].set(field(3 * p + 2, count), mi)
              if (p === 0) state.skips.set(field(9, count), mi)
            }
          }
          if (state) {
            const cdefRows = Math.ceil(Math.min(sb, h.frameHeight - y) / 64)
            state.cdefIndices.set(
              field(10, cdefRows * state.cdefColumns),
              (y / 64) * state.cdefColumns,
            )
            const count = dir[12] ?? 0
            const records = field(11, count * 16)
            const view = new DataView(buffer, records.byteOffset, records.byteLength)
            for (let i = 0; i < records.length; i += 16) {
              const p = records[i]
              if (p !== 0 && p !== 1 && p !== 2) return false
              const unit = state.restoration[p]
              const index = view.getUint32(i + 12, true)
              if (index >= unit.types.length) return false
              const type = records[i + 1] ?? 0
              unit.types[index] = type
              if (type === 1) unit.wiener.set(records.subarray(i + 5, i + 11), index * 6)
              if (type === 2) {
                unit.sgrSets[index] = records[i + 2] ?? 0
                unit.sgrXqd[index * 2] = view.getInt8(i + 3)
                unit.sgrXqd[index * 2 + 1] = view.getInt8(i + 4)
              }
            }
          }
          if (state && y + sb >= h.frameHeight) state.verticalDeblockComplete = true
          return true
        } catch {
          return false
        }
      }
    }
    const workingBytes = filteredTileWorkingBytes(sequence, frame, nativeBytes)
    const filtered =
      workingBytes <= filteredBudget
        ? (await import('./wasm-avif-stream.ts')).createAvifStreamReader(
            exports,
            memory,
            sequence,
            frame,
            deblockLevels(h, 1)[0] ?? 0,
            () => open(true, true)?.current,
            multi?.advance,
          )
        : undefined
    return filtered ? Object.assign(bands, { filtered: { create: filtered, workingBytes } }) : bands
  }
}
