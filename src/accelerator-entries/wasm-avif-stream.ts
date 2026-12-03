import type { ImageDecoder } from '../codec.ts'
import { invalidInput } from '../errors.ts'
import type { Av1SequenceHeader } from '../codecs/av1.ts'
import type { Av1Frame } from '../codecs/av1-frame.ts'
import {
  av1ToRgbaRegion,
  type Av1DecodedFrame,
  validateRestrictedAv1Intra,
} from '../codecs/av1-intra.ts'
import type { AvifPreparedTiles } from '../codecs/avif-decode.ts'
import { replayAvifFilterWindows } from './wasm-avif-replay.ts'

const alignedAddress = (
  address: unknown,
  memory: WebAssembly.Memory,
  size: number,
): address is number =>
  typeof address === 'number' &&
  Number.isSafeInteger(address) &&
  address > 0 &&
  address % 4 === 0 &&
  address + size <= memory.buffer.byteLength

export const createAvifStreamReader = (
  exports: WebAssembly.Exports,
  memory: WebAssembly.Memory,
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  horizontalLevel: number,
  start: () => (() => boolean) | undefined,
  advanceTiles?: (y: number) => boolean,
): NonNullable<AvifPreparedTiles['filtered']>['create'] | undefined => {
  const {
    avif_stream_rgba: rgba,
    avif_band_workspace: workspace,
    avif_stream_config: config,
    avif_stream_planes: directory,
    avif_stream_output: trim,
    avif_tile_band: tile,
    avif_deblock_band: deblock,
    avif_cdef_band: cdef,
    avif_restore_band: restore,
  } = exports
  if (
    typeof config !== 'function' ||
    typeof directory !== 'function' ||
    typeof trim !== 'function' ||
    typeof tile !== 'function' ||
    typeof deblock !== 'function' ||
    typeof cdef !== 'function' ||
    typeof restore !== 'function'
  )
    return undefined
  const settings: unknown = config()
  const addresses: unknown = directory()
  if (!alignedAddress(settings, memory, 136) || !alignedAddress(addresses, memory, 12))
    return undefined
  const scratch: unknown = typeof workspace === 'function' ? workspace() : undefined
  // A 4096 by 16 RGBA band fits the existing packed-filter workspace.
  const rgbaAddress = alignedAddress(scratch, memory, 4096 * 16 * 4) ? scratch : undefined
  validateRestrictedAv1Intra(sequence, frame)
  const h = frame.header
  const sb = sequence.use128x128Superblock ? 128 : 64
  const padded = Math.ceil(h.frameHeight / 8) * 8
  const stride = Math.ceil(h.frameWidth / 8) * 8
  const shift = sequence.chromaSubsampling === '420' ? 1 : 0
  const chromaStride = sequence.monochrome ? 0 : stride >> shift
  const SampleArray = sequence.bitDepth === 8 ? Uint8Array : Uint16Array
  const params = new Uint32Array(34)
  params[0] = horizontalLevel
  params[1] = h.cdefDamping
  for (let i = 0; i < 8; i++) {
    params[2 + 4 * i] = h.cdefYPrimaryStrengths[i] ?? 0
    params[3 + 4 * i] = h.cdefYSecondaryStrengths[i] ?? 0
    params[4 + 4 * i] = h.cdefUvPrimaryStrengths[i] ?? 0
    params[5 + 4 * i] = h.cdefUvSecondaryStrengths[i] ?? 0
  }
  const useCdef = params.subarray(2).some(Boolean)
  return (aperture, color, crop, render): ImageDecoder => ({
    width: aperture.width,
    height: aperture.height,
    opaqueRgba8: true,
    pixelFormat: 'rgba8',
    capabilities: { sequential: true, regionDecode: true, scaledDecode: false, progressive: false },
    async *decode(request = {}) {
      const region = crop(aperture.width, aperture.height, request)
      const matrix = color?.matrixCoefficients ?? sequence.matrixCoefficients
      const full = Number(color?.fullRange ?? sequence.fullRange)
      const convert =
        sequence.bitDepth === 8 &&
        typeof rgba === 'function' &&
        rgbaAddress !== undefined &&
        shift === 1 &&
        [1, 2, 5, 6, 9].includes(matrix)
          ? (x: number, y: number, w: number, h: number) => {
              const count = Math.floor((4096 * 16) / w)
              const output = new Uint8Array(w * h * 4)
              for (let r = 0; r < h; r += count) {
                const rows = Math.min(h - r, count)
                if (rgba(x, y + r, w, rows, matrix, full) !== 0) return undefined
                output.set(new Uint8Array(memory.buffer, rgbaAddress, w * rows * 4), r * w * 4)
              }
              return output
            }
          : undefined
      const x = aperture.x + region.x
      const left = Math.max(0, x - 2)
      const right = Math.min(h.frameWidth, x + region.width + 2)
      let active: (() => boolean) | undefined
      let planes: Av1DecodedFrame | undefined
      try {
        new Uint32Array(memory.buffer, settings, 34).set(params)
        active = start()
        if (active) {
          const directory = new Uint32Array(memory.buffer, addresses, 3)
          const view = (p: number, w: number, n: number) =>
            new SampleArray(memory.buffer, directory[p], w * n)
          planes = {
            width: h.frameWidth,
            height: h.frameHeight,
            chromaWidth: sequence.monochrome ? 0 : Math.ceil(h.frameWidth / (1 << shift)),
            chromaHeight: sequence.monochrome ? 0 : Math.ceil(h.frameHeight / (1 << shift)),
            yStride: stride,
            chromaStride,
            y: view(0, stride, 72),
            u: view(1, chromaStride, 72 >> shift),
            v: view(2, chromaStride, 72 >> shift),
          }
        }
      } catch {
        active = undefined
      }
      let decoded = 0,
        ready = 0,
        restored = 0
      // Streamed filters read their validated plane geometry from the active tile.
      // The leading arguments describe packed buffers only in the standalone ABI.
      const next = () => {
        if (
          !active?.() ||
          decoded >= h.frameHeight ||
          (advanceTiles && !advanceTiles(decoded)) ||
          tile(decoded) !== 0 ||
          deblock(0, 0, 0, 0, decoded, 0, 0, 0, 0, 0, 1) !== 0 ||
          (useCdef && cdef(0, 0, 0, 0, 0, 0, 0, 1) !== 0)
        )
          return false
        decoded = Math.min(padded, decoded + sb)
        ready = decoded === padded ? padded : decoded - 32
        return true
      }
      let replay: ReturnType<typeof replayAvifFilterWindows> | undefined
      let window: IteratorResult<{ y: number; height: number; frame: Av1DecodedFrame }> | undefined
      for (let row = 0; row < region.height; row += 32) {
        const y = aperture.y + region.y + row
        const height = Math.min(32, region.height - row)
        let data: Uint8Array | undefined
        if (active && planes) {
          try {
            const first = Math.max(0, Math.floor((y - 2) / 8) * 8)
            const end = Math.min(padded, Math.ceil((y + height + 2) / 8) * 8)
            let ok = active() && trim(first) === 0
            restored = Math.max(first, restored)
            while (ok && restored < end) {
              if (ready <= restored) {
                ok = next()
                continue
              }
              const rows = Math.min(end - restored, ready - restored, 32 - ((restored + 8) % 32))
              ok = restore(h.frameWidth, left, right - left, rows, restored, 1) === 0
              if (ok) restored += rows
            }
            if (ok && render)
              data = render(
                { ...planes, yOrigin: first, chromaYOrigin: first >> shift },
                { x, y, width: region.width, height },
              )
            else if (ok && convert) data = convert(x, y, region.width, height)
            else if (ok)
              data = av1ToRgbaRegion(
                sequence,
                { ...planes, yOrigin: first, chromaYOrigin: first >> shift },
                { x, y, width: region.width, height },
                color,
              )
          } catch {
            /* Replay from compressed input at the first unpublished row. */
          }
        }
        if (!data) {
          active = undefined
          replay ??= replayAvifFilterWindows(sequence, frame)
          while (!window || (!window.done && y >= window.value.y + window.value.height))
            window = replay.next()
          if (window.done) throw invalidInput('AV1 tile ended before its declared height')
          const area = { x, y, width: region.width, height }
          data = render
            ? render(window.value.frame, area)
            : av1ToRgbaRegion(sequence, window.value.frame, area, color)
        }
        yield {
          x: 0,
          y: row,
          width: region.width,
          height,
          stride: region.width * 4,
          format: 'rgba8',
          data,
        }
      }
      // Crops still validate entropy and tile termination below the requested rows.
      if (active) {
        try {
          while (decoded < h.frameHeight && next()) {}
        } catch {
          active = undefined
        }
      }
      if (!active || decoded < h.frameHeight) {
        replay ??= replayAvifFilterWindows(sequence, frame)
        for (const _window of replay) {
          /* Validate the remaining tile. */
        }
      }
    },
  })
}
