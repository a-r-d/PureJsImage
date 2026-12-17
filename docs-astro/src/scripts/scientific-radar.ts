import type {
  ScientificDataset,
  ScientificMetadataObject,
  ScientificMetadataValue,
} from '../../../src/scientific/index.ts'

const numeric = (value: ScientificMetadataValue | undefined): value is readonly number[] =>
  Array.isArray(value) && value.every(Number.isFinite)

const turns = 65536
const size = 512
const sector = (degrees: number) => Math.round((degrees * turns) / 360)

// Populate only the recorded sweep. A ray can cross north in either direction.
// Overlapping rays use the last stored measurement, with no interpolation.
const rayTable = (sweep: ScientificMetadataObject, rays: number) => {
  const table = new Int32Array(turns).fill(-1)
  const { startazA, stopazA, astart } = sweep
  const origin = typeof astart === 'number' ? astart : 0
  const bounds = numeric(startazA) && numeric(stopazA) ? { startazA, stopazA } : undefined
  let visits = 0
  for (let i = 0; i < rays; i++) {
    const start = bounds?.startazA[i] ?? origin + (360 * i) / rays
    const stop = bounds?.stopazA[i] ?? origin + (360 * (i + 1)) / rays
    const arc = bounds ? ((stop - start + 900) % 360) - 180 : 360 / rays
    const first = sector(Math.min(start, start + arc))
    const last = sector(Math.max(start, start + arc))
    visits += last - first
    if (visits > 8 * turns) return
    for (let a = first; a < last; a++) table[a & (turns - 1)] = i
  }
  return table
}

/** Preserve missing and reserved codes during the existing display read. */
export const radarView = (
  source: ScientificDataset,
  sweep: ScientificMetadataObject,
  width: number,
  height: number,
) => {
  const { startRangeMetres, rscale, nodata, gain, offset, quantity, elangle } = sweep
  const reserved = sweep.rangeFolded ?? sweep.undetect
  const reservedLabel =
    sweep.rangeFolded === undefined ? 'undetected returns' : 'range-folded gates'
  if (
    typeof startRangeMetres !== 'number' ||
    typeof rscale !== 'number' ||
    typeof quantity !== 'string' ||
    typeof elangle !== 'number' ||
    typeof gain !== 'number' ||
    typeof offset !== 'number' ||
    typeof nodata !== 'number' ||
    typeof reserved !== 'number' ||
    width * height > 16_777_216
  )
    return
  const rays = rayTable(sweep, height)
  if (!rays) return
  const radius = startRangeMetres + rscale * width
  const step = radius / (size / 2)
  const mask = new Uint8Array(width * height)
  const dataset: ScientificDataset = {
    descriptor: source.descriptor,
    async *readPlane(request) {
      for await (const block of source.readPlane(request)) {
        const wide = block.format.sampleType === 'uint16'
        const data = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        for (let y = 0; y < block.height; y++) {
          let target = (block.y + y) * width + block.x
          const row = y * block.stride
          for (let x = 0; x < block.width; x++, target++) {
            const code = wide ? data.getUint16(row + 2 * x) : data.getUint8(row + x)
            mask[target] = code === nodata ? 1 : code === reserved ? 2 : 0
          }
        }
        yield block
      }
    },
  }
  return {
    dataset,
    project(colors: Uint8ClampedArray) {
      const pixels = new Uint8ClampedArray(size * size * 4)
      const image = new Uint32Array(pixels.buffer)
      const values = new Uint32Array(colors.buffer, colors.byteOffset, colors.length / 4)
      for (let y = 0; y < size; y++) {
        const north = size / 2 - y - 0.5
        for (let x = 0; x < size; x++) {
          const east = x + 0.5 - size / 2
          const gate = Math.floor(
            (Math.sqrt(north * north + east * east) * step - startRangeMetres) / rscale,
          )
          if (gate < 0 || gate >= width) continue
          const angle = Math.floor(Math.atan2(east, north) * (turns / (2 * Math.PI)))
          const ray: number = rays[angle & (turns - 1)] ?? -1
          if (ray < 0) continue
          const sample = ray * width + gate
          if (mask[sample] === 1) continue
          const target = y * size + x
          if (mask[sample] === 2) {
            pixels.fill(132, target * 4, target * 4 + 3)
            pixels[target * 4 + 3] = 255
          } else image[target] = values[sample] ?? 0
        }
      }
      return {
        label: `${quantity} · ${elangle}° elevation · ${Number((radius / 1000).toPrecision(6))} km radius`,
        caption: `Range by ray and polar sweep, north up. Both use the raw color scale. In the sweep, transparent areas are missing or outside coverage and gray marks ${reservedLabel}. For valid codes, multiply by ${gain} and add ${offset}.`,
        width: size,
        height: size,
        pixels,
      }
    },
  }
}
