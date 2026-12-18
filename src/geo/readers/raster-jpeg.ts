import {
  type JpegCoefficientComponent,
  parseJpegCoefficientImage,
} from '../../codecs/jpeg-coefficients.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { resolveLimits } from '../../limits.ts'
import { MemorySource } from '../../source.ts'

// The GDAL raster values use a two-pass fixed-point inverse cosine transform.
// These are Q13 basis weights with the rotations rounded before summing.
// Reflected rows negate odd frequencies. The first pass keeps two fraction bits.
const basis = new Int16Array([
  8192, 11363, 10703, 9633, 8192, 6437, 4433, 2260, 8192, 9633, 4433, -2259, -8192, -11362, -10704,
  -6436, 8192, 6437, -4433, -11362, -8192, 2261, 10704, 9633, 8192, 2260, -10703, -6436, 8192, 9633,
  -4433, -11363,
])
function plane(c: JpegCoefficientComponent, width: number, height: number) {
  const pixels = new Uint8ClampedArray(width * height)
  const tmp = new Float64Array(64)
  const freq = new Float64Array(64)
  for (let y = 0; y < height; y += 8)
    for (let x = 0; x < width; x += 8) {
      const start = ((y / 8) * c.blocksPerLineForMcu + x / 8) * 64
      for (let i = 0; i < 64; i++)
        freq[i] = (c.coefficients[start + i] ?? 0) * (c.quantization[i] ?? 0)
      for (let u = 0; u < 8; u++)
        for (let j = 0; j < 4; j++) {
          let even = 0,
            odd = 0
          for (let k = 0; k < 8; k += 2) {
            even += (basis[8 * j + k] ?? 0) * (freq[8 * k + u] ?? 0)
            odd += (basis[8 * j + k + 1] ?? 0) * (freq[8 * k + 8 + u] ?? 0)
          }
          tmp[8 * j + u] = Math.floor((even + odd + 1024) / 2048)
          tmp[8 * (7 - j) + u] = Math.floor((even - odd + 1024) / 2048)
        }
      for (let j = 0; j < 8 && y + j < height; j++)
        for (let i = 0; i < 4; i++) {
          let even = 0,
            odd = 0
          for (let k = 0; k < 8; k += 2) {
            even += (basis[8 * i + k] ?? 0) * (tmp[8 * j + k] ?? 0)
            odd += (basis[8 * i + k + 1] ?? 0) * (tmp[8 * j + k + 1] ?? 0)
          }
          const pos = (y + j) * width + x
          if (x + i < width) pixels[pos + i] = 128 + Math.floor((even + odd + 131072) / 262144)
          if (x + 7 - i < width)
            pixels[pos + 7 - i] = 128 + Math.floor((even - odd + 131072) / 262144)
        }
    }
  return pixels
}

function chroma(c: Uint8ClampedArray, a: number, b: number, d: number, e: number, bias: number) {
  return ((9 * (c[a] ?? 0) + 3 * ((c[b] ?? 0) + (c[d] ?? 0)) + (c[e] ?? 0) + bias) >> 4) - 128
}

export async function nitfGrayJpeg(data: Uint8Array, width: number, height: number) {
  const jpeg = await coefficients(data, width, height)
  const gray = jpeg?.components[0]
  if (
    !jpeg ||
    jpeg.progressive ||
    jpeg.colorTransform !== 'gray' ||
    jpeg.components.length !== 1 ||
    !gray ||
    gray.horizontalSampling !== 1 ||
    gray.verticalSampling !== 1
  )
    throw unsupportedOperation('Expected sequential grayscale NITF JPEG')
  if (jpeg.width !== width || jpeg.height !== height) throw invalidInput('NITF JPEG size mismatch')
  return new Uint8Array(plane(gray, width, height).buffer)
}

function coefficients(data: Uint8Array, width: number, height: number) {
  return parseJpegCoefficientImage(
    new MemorySource(data),
    resolveLimits({ maxWidth: width, maxHeight: height, maxPixels: width * height }),
    8 * 1024 * 1024,
  )
}

export async function rmfJpeg(data: Uint8Array, width: number, height: number) {
  const jpeg = await coefficients(data, width, height)
  if (!jpeg || jpeg.progressive || jpeg.colorTransform !== 'ycbcr' || jpeg.components.length !== 3)
    throw unsupportedOperation('Expected sequential YCbCr RMF JPEG')
  if (jpeg.width !== width || jpeg.height !== height) throw invalidInput('RMF JPEG size mismatch')
  const [luma, blue, red] = jpeg.components
  if (
    !luma ||
    !blue ||
    !red ||
    luma.horizontalSampling !== 2 ||
    luma.verticalSampling !== 2 ||
    blue.horizontalSampling !== 1 ||
    blue.verticalSampling !== 1 ||
    red.horizontalSampling !== 1 ||
    red.verticalSampling !== 1
  )
    throw unsupportedOperation('Expected 4:2:0 RMF JPEG')
  const w = Math.ceil(width / 2),
    h = Math.ceil(height / 2)
  const Y = plane(luma, width, height),
    Cb = plane(blue, w, h),
    Cr = plane(red, w, h)
  const rgb = new Uint8ClampedArray(width * height * 3)
  let p = 0
  for (let y = 0; y < height; y++) {
    const top = (y >> 1) * w
    const other = Math.min(h - 1, Math.max(0, (y >> 1) + (y % 2 ? 1 : -1))) * w
    for (let x = 0; x < width; x++) {
      const left = x >> 1
      const near = Math.min(w - 1, Math.max(0, left + (x % 2 ? 1 : -1)))
      const bias = x % 2 ? 7 : 8
      const cb = chroma(Cb, top + left, top + near, other + left, other + near, bias)
      const cr = chroma(Cr, top + left, top + near, other + left, other + near, bias)
      const value = Y[y * width + x] ?? 0
      rgb[p++] = value + ((91881 * cr + 32768) >> 16)
      rgb[p++] = value + ((32768 - 22554 * cb - 46802 * cr) >> 16)
      rgb[p++] = value + ((116130 * cb + 32768) >> 16)
    }
  }
  return new Uint8Array(rgb.buffer)
}
