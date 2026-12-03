import type { ImageDecoder } from '../codec.ts'
import type { ImageLimits } from '../limits.ts'
import { invalidInput } from '../errors.ts'
import {
  decodeRegion,
  parseCodedImageFrame,
  type AvifGridCells,
  type AvifDecoderWorkingSet,
} from '../codecs/avif-decode.ts'
import type { AvifCodedImageInspection } from '../codecs/avif-metadata.ts'
import { maximumAvifWasmBytes } from '../accelerators/wasm/avif.ts'
import {
  filteredTileWorkingBytes,
  nativeBytesPerReader,
  tileWorkingBytes,
} from './wasm-avif-tiles.ts'
import { withFilteredAlpha, type TileContext } from './wasm-avif-alpha.ts'

const stitch = (
  cells: AvifGridCells,
  cellWidth: number,
  cellHeight: number,
  images: readonly ImageDecoder[],
): ImageDecoder => ({
  width: cells.displayRegion.width,
  height: cells.displayRegion.height,
  pixelFormat: 'rgba8',
  capabilities: { sequential: true, regionDecode: false, scaledDecode: false, progressive: false },
  async *decode(request = {}) {
    const region = decodeRegion(this.width, this.height, request)
    const x = cells.displayRegion.x + region.x,
      y = cells.displayRegion.y + region.y
    const right = x + region.width,
      bottom = y + region.height
    const firstColumn = Math.floor(x / cellWidth),
      lastColumn = Math.floor((right - 1) / cellWidth)
    for (let top = Math.floor(y / cellHeight) * cellHeight; top < bottom; top += cellHeight) {
      const first = Math.max(y, top),
        end = Math.min(bottom, top + cellHeight)
      const readers = []
      for (let col = firstColumn; col <= lastColumn; col++) {
        const im = images[(top / cellHeight) * cells.columns + col]
        if (!im) throw invalidInput('AVIF grid cell is missing')
        const left = Math.max(x, col * cellWidth)
        const width = Math.min(right, (col + 1) * cellWidth) - left
        readers.push({
          left: left - x,
          width,
          stream: im
            .decode({ x: left - col * cellWidth, y: first - top, width, height: end - first })
            [Symbol.asyncIterator](),
        })
      }
      try {
        for (let row = first; row < end; row += 32) {
          const height = Math.min(32, end - row)
          let data: Uint8Array | undefined =
            readers.length === 1 ? undefined : new Uint8Array(region.width * height * 4)
          for (const { left, width, stream } of readers) {
            const b = await stream.next()
            if (
              b.done ||
              b.value.y !== row - first ||
              b.value.width !== width ||
              b.value.height !== height
            )
              throw invalidInput('AVIF grid cell rows do not align')
            if (!data) {
              data = b.value.data
              continue
            }
            for (let r = 0; r < height; r++)
              data.set(
                b.value.data.subarray(r * width * 4, (r + 1) * width * 4),
                (r * region.width + left) * 4,
              )
          }
          if (!data) throw invalidInput('Missing AVIF grid output')
          yield {
            x: 0,
            y: row - y,
            width: region.width,
            height,
            stride: region.width * 4,
            format: 'rgba8',
            data,
          }
        }
        for (const { stream } of readers) await stream.next() // Validate each contributing cell's tail.
      } finally {
        for (const { stream } of readers) await stream.return?.()
      }
    }
  },
})

export const prepareGridDecoder = async (
  cells: AvifGridCells,
  limits: ImageLimits,
  minimumPixels: number,
  tolerant: boolean,
  context: (slot: number, independent: boolean) => Promise<TileContext | undefined>,
): Promise<AvifDecoderWorkingSet | undefined> => {
  const first = cells.colors[0]
  if (!first) return undefined
  const inspect = (im: AvifCodedImageInspection) => {
    const frame = parseCodedImageFrame(im, limits)
    if (
      frame.header.filmGrain ||
      !Number.isFinite(tileWorkingBytes(im.sequence, frame, minimumPixels))
    )
      return undefined
    return { im, frame, bytes: filteredTileWorkingBytes(im.sequence, frame, 0) }
  }
  const columns = cells.columns
  // Each color column, and each column with any alpha, keeps one native
  // instance across cell rows. Only the active row needs its replay windows.
  const alphaColumns = new Map<number, number>()
  const plans = []
  let payload = 0,
    rowBytes = 0,
    peak = 0
  for (let i = 0; i < cells.colors.length; i++) {
    const item = cells.colors[i],
      aux = cells.alphas[i]
    if (!item || (aux && aux.sequence.bitDepth !== 8)) return undefined
    const color = inspect(item),
      alpha = aux ? inspect(aux) : undefined
    if (!color || (aux && !alpha)) return undefined
    plans.push({ color, alpha })
    if (alpha && !alphaColumns.has(i % columns))
      alphaColumns.set(i % columns, columns + alphaColumns.size)
    payload += item.payloadBytes + (aux?.payloadBytes ?? 0)
    rowBytes += color.bytes + (alpha?.bytes ?? 0)
    if ((i + 1) % columns === 0) {
      peak = Math.max(peak, rowBytes)
      rowBytes = 0
    }
  }
  const fixedBytes = payload + peak + cells.displayRegion.width * 32 * 4
  const count = columns + alphaColumns.size
  const nativeBytes = nativeBytesPerReader(fixedBytes, count)
  if (nativeBytes <= 0) return undefined
  const workingBytes = fixedBytes + count * nativeBytes
  const limited = nativeBytes < maximumAvifWasmBytes
  const slots: TileContext[] = []
  for (let i = 0; i < count; i++) {
    const slot = await context(i, limited)
    if (
      !slot ||
      slot.memory.buffer.byteLength > nativeBytes ||
      slots.some((s) => s.memory === slot.memory)
    )
      return undefined
    slots.push(slot)
  }
  const aperture = { x: 0, y: 0, width: first.width, height: first.height }
  const images: ImageDecoder[] = []
  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i],
      c = i % columns
    if (!plan) return undefined
    const { color, alpha } = plan
    const main = await slots[c]?.tiles(
      color.im.sequence,
      color.frame,
      tolerant,
      color.bytes + nativeBytes,
      nativeBytes,
    )
    if (!main?.filtered) return undefined
    let image = main.filtered.create(aperture, cells.nclx, decodeRegion)
    if (alpha) {
      const index = alphaColumns.get(c)
      const slot = index === undefined ? undefined : slots[index]
      const aux = await slot?.tiles(
        alpha.im.sequence,
        alpha.frame,
        tolerant,
        alpha.bytes + nativeBytes,
        nativeBytes,
      )
      if (!slot?.merge || !aux?.filtered) return undefined
      image = withFilteredAlpha(
        image,
        aux.filtered.create,
        alpha.im,
        { displayRegion: aperture, premultipliedAlpha: cells.premultipliedAlpha },
        slot.merge,
      )
    }
    images.push(image)
  }
  return { workingBytes, decoder: stitch(cells, first.width, first.height, images) }
}
