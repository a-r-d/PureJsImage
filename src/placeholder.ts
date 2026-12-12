import { type AbortOptions, throwIfAborted } from './abort.ts'
import { invalidInput } from './errors.ts'
import type { Image } from './image-core.ts'
import { decodeSrgbSample, encodeSrgbSample } from './resize.ts'

export interface PlaceholderOptions extends AbortOptions {
  /** Horizontal BlurHash components, 1 to 9. Defaults to 4. */
  readonly componentsX?: number
  /** Vertical BlurHash components, 1 to 9. Defaults to 3. */
  readonly componentsY?: number
  /** Composite transparent pixels over this #RRGGBB color. Defaults to white. */
  readonly background?: `#${string}`
}

export interface ImagePlaceholder {
  /** Mean sRGB color in the most common three-bit-per-channel bucket. */
  readonly dominantColor: `#${string}`
  readonly blurHash: string
}

// BlurHash coordinates are relative to each axis. A square sample covers the
// whole image even for a narrow panorama. Display the hash at the original ratio.
const side = 32
const area = side * side
const linear = Float64Array.from({ length: 256 }, (_, i) => decodeSrgbSample(i / 255))
const basis = new Float64Array(9 * side)
for (let k = 0; k < 9; k++)
  for (let i = 0; i < side; i++) basis[k * side + i] = Math.cos((Math.PI * k * i) / side)

// https://github.com/woltapp/blurhash/blob/master/Algorithm.md
const alphabet =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~'
const digits = (value: number, length: number) => {
  let result = ''
  for (let i = 0; i < length; i++) {
    result = alphabet.charAt(value % 83) + result
    value = Math.floor(value / 83)
  }
  return result
}

const dcByte = (sum: number) => Math.round(255 * encodeSrgbSample(sum / area))
const acDigit = (value: number) =>
  Math.max(0, Math.min(18, Math.round(9 + 9 * Math.sign(value) * Math.sqrt(Math.abs(value)))))

const encodeHash = (sums: Float64Array, nx: number, ny: number) => {
  const dc = (dcByte(sums[0] ?? 0) << 16) | (dcByte(sums[1] ?? 0) << 8) | dcByte(sums[2] ?? 0)
  // The DC term uses the mean. Each remaining coefficient uses twice the mean.
  let peak = 0
  for (let i = 3; i < sums.length; i++) peak = Math.max(peak, Math.abs(sums[i] ?? 0))
  const scale = Math.max(0, Math.min(82, Math.round((peak * 2 * 166) / area) - 1))
  let hash = digits(nx - 1 + 9 * (ny - 1), 1) + digits(scale, 1) + digits(dc, 4)
  const multiplier = (2 * 166) / (area * (scale + 1))
  for (let i = 3; i < sums.length; i += 3) {
    const r = acDigit((sums[i] ?? 0) * multiplier)
    const g = acDigit((sums[i + 1] ?? 0) * multiplier)
    const b = acDigit((sums[i + 2] ?? 0) * multiplier)
    hash += digits((r * 19 + g) * 19 + b, 2)
  }
  return hash
}

const dominantColor = (bins: Uint32Array): `#${string}` => {
  let best = 0
  for (let i = 4; i < bins.length; i += 4) if ((bins[i] ?? 0) > (bins[best] ?? 0)) best = i
  const count = bins[best] ?? 0
  let color = 0
  for (let c = 1; c <= 3; c++) color = (color << 8) | Math.round((bins[best + c] ?? 0) / count)
  return `#${color.toString(16).padStart(6, '0')}`
}

const sample = (data: Uint8Array, nx: number, ny: number, background: number): ImagePlaceholder => {
  const bgR = background >> 16
  const bgG = (background >> 8) & 255
  const bgB = background & 255
  const bins = new Uint32Array(512 * 4)
  const row = new Float64Array(nx * 3)
  const sums = new Float64Array(row.length * ny)
  for (let y = 0; y < side; y++) {
    row.fill(0)
    for (let x = 0; x < side; x++) {
      const p = (y * side + x) * 4
      const alpha = data[p + 3] ?? 0
      const r = Math.round(((data[p] ?? 0) * alpha + bgR * (255 - alpha)) / 255)
      const g = Math.round(((data[p + 1] ?? 0) * alpha + bgG * (255 - alpha)) / 255)
      const b = Math.round(((data[p + 2] ?? 0) * alpha + bgB * (255 - alpha)) / 255)
      const bin = ((r >> 5) * 64 + (g >> 5) * 8 + (b >> 5)) * 4
      bins[bin] = (bins[bin] ?? 0) + 1
      bins[bin + 1] = (bins[bin + 1] ?? 0) + r
      bins[bin + 2] = (bins[bin + 2] ?? 0) + g
      bins[bin + 3] = (bins[bin + 3] ?? 0) + b

      // Project each row once, then accumulate the vertical components.
      const red = linear[r] ?? 0
      const green = linear[g] ?? 0
      const blue = linear[b] ?? 0
      for (let u = 0; u < nx; u++) {
        const weight = basis[u * side + x] ?? 0
        const i = u * 3
        row[i] = (row[i] ?? 0) + weight * red
        row[i + 1] = (row[i + 1] ?? 0) + weight * green
        row[i + 2] = (row[i + 2] ?? 0) + weight * blue
      }
    }
    for (let v = 0; v < ny; v++) {
      const weight = basis[v * side + y] ?? 0
      const start = v * row.length
      for (let i = 0; i < row.length; i++)
        sums[start + i] = (sums[start + i] ?? 0) + weight * (row[i] ?? 0)
    }
  }
  return { dominantColor: dominantColor(bins), blurHash: encodeHash(sums, nx, ny) }
}

/** Render one 32 × 32 sample of a still image or selected frame before encoding. */
export async function createPlaceholder<Input, Output extends Uint8Array>(
  image: Image<Input, Output>,
  options: PlaceholderOptions = {},
): Promise<ImagePlaceholder> {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected placeholder options')
  const { componentsX = 4, componentsY = 3, background = '#ffffff', signal } = options
  throwIfAborted(signal)
  for (const count of [componentsX, componentsY])
    if (!Number.isInteger(count) || count < 1 || count > 9)
      throw invalidInput('BlurHash component counts must be integers from 1 to 9')
  if (typeof background !== 'string' || !/^#[0-9a-f]{6}$/i.test(background))
    throw invalidInput('Placeholder background must be #RRGGBB')
  const pixels = await image
    .resize({ width: side, height: side, fit: 'fill' })
    .toRaw({ format: 'rgba8', ...(signal && { signal }) })
  throwIfAborted(signal)
  if (pixels.format !== 'rgba8') throw invalidInput('Expected RGBA8 placeholder pixels')
  return sample(pixels.data, componentsX, componentsY, Number.parseInt(background.slice(1), 16))
}
