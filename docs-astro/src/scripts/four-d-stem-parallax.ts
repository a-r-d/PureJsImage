import { throwIfAborted } from '../../../src/abort.ts'
import { invalidInput, limitExceeded } from '../../../src/errors.ts'
import type { ScientificDataset } from '../../../src/scientific/dataset.ts'
import {
  numericTileSampleOffset,
  rasterBlockToNumericTile,
} from '../../../src/scientific/numeric-tile.ts'
import {
  type FourDStemAxisRoles,
  validateFourDStemAxisRoles,
} from '../../../src/analysis/four-d-stem.ts'

/** Defocus-only geometry with aligned detector and scan axes and isotropic sampling. */
export interface ParallaxGeometry {
  readonly scanStepNm: number
  readonly detectorStepPerNm: number
  readonly wavelengthNm: number
  /** Negative is under-focus, following Küçükoğlu et al. */
  readonly defocusNm: number
  /** Bright-field disk center in detector pixel-center coordinates; top left is (0, 0). */
  readonly centerX: number
  readonly centerY: number
  readonly radiusPixels: number
  readonly upsample: 1 | 2 | 4
}

export interface ParallaxRegion {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

// Nearest-pixel rounding preserves inversion symmetry on half-pixel ties.
const roundShift = (value: number): number => Math.sign(value) * Math.round(Math.abs(value))

const maxAxis = 64
const maxDetectorPixels = 262_144
const maxSamples = 32_000_000
const maxTransformPixels = 524_288

const fft = (
  real: Float64Array,
  imag: Float64Array,
  offset: number,
  stride: number,
  size: number,
  inverse: boolean,
): void => {
  for (let i = 1, j = 0; i < size; i += 1) {
    let bit = size >> 1
    while ((j & bit) !== 0) {
      j ^= bit
      bit >>= 1
    }
    j ^= bit
    if (i < j) {
      const a = offset + i * stride
      const b = offset + j * stride
      const valueR = real[a] ?? 0
      const valueI = imag[a] ?? 0
      real[a] = real[b] ?? 0
      imag[a] = imag[b] ?? 0
      real[b] = valueR
      imag[b] = valueI
    }
  }
  for (let length = 2; length <= size; length *= 2) {
    const half = length / 2
    for (let j = 0; j < half; j += 1) {
      const angle = ((inverse ? 2 : -2) * Math.PI * j) / length
      const wr = Math.cos(angle)
      const wi = Math.sin(angle)
      for (let i = j; i < size; i += length) {
        const a = offset + i * stride
        const b = a + half * stride
        const br = (real[b] ?? 0) * wr - (imag[b] ?? 0) * wi
        const bi = (real[b] ?? 0) * wi + (imag[b] ?? 0) * wr
        real[b] = (real[a] ?? 0) - br
        imag[b] = (imag[a] ?? 0) - bi
        real[a] = (real[a] ?? 0) + br
        imag[a] = (imag[a] ?? 0) + bi
      }
    }
  }
}

const paddedSize = (extent: number): number => {
  let size = 1
  while (size < extent) size *= 2
  return size
}

const flipPhase = (
  real: Float64Array,
  imag: Float64Array,
  width: number,
  height: number,
  pitch: number,
  coefficient: number,
): void => {
  for (let y = 0; y < height; y += 1) fft(real, imag, y * width, 1, width, false)
  for (let x = 0; x < width; x += 1) fft(real, imag, x, width, height, false)
  for (let y = 0; y < height; y += 1) {
    const qy = Math.min(y, height - y) / height / pitch
    for (let x = 0; x < width; x += 1) {
      const qx = Math.min(x, width - x) / width / pitch
      const flip = Math.sign(Math.sin(coefficient * (qx * qx + qy * qy)))
      const i = y * width + x
      real[i] = (real[i] ?? 0) * flip
      imag[i] = (imag[i] ?? 0) * flip
    }
  }
  for (let x = 0; x < width; x += 1) fft(real, imag, x, width, height, true)
  for (let y = 0; y < height; y += 1) fft(real, imag, y * width, 1, width, true)
}

/** Preview Eq. (deposit) with known defocus. Consumes one detector ROI per scan position. */
export const previewFourDStemParallax = async (
  dataset: ScientificDataset,
  roles: FourDStemAxisRoles,
  region: ParallaxRegion,
  geometry: ParallaxGeometry,
  signal?: AbortSignal,
): Promise<{ width: number; height: number; pixels: Float64Array }> => {
  throwIfAborted(signal)
  const axes = validateFourDStemAxisRoles(dataset.descriptor, roles)
  const size = (axisId: string): number =>
    dataset.descriptor.axes.find((axis) => axis.id === axisId)?.length ?? 0
  const { x, y, width, height } = region
  const {
    scanStepNm,
    detectorStepPerNm,
    wavelengthNm,
    defocusNm,
    centerX,
    centerY,
    radiusPixels,
    upsample,
  } = geometry
  if (
    ![x, y, width, height].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1 ||
    x + width > size(axes.navigationX) ||
    y + height > size(axes.navigationY)
  )
    throw invalidInput('Parallax scan region is outside the dataset')
  if (width > maxAxis || height > maxAxis)
    throw limitExceeded('Parallax region exceeds 64 × 64 positions')
  if (
    ![scanStepNm, detectorStepPerNm, wavelengthNm, radiusPixels].every(
      (value) => Number.isFinite(value) && value > 0,
    ) ||
    !Number.isFinite(defocusNm) ||
    defocusNm === 0 ||
    !Number.isFinite(centerX) ||
    centerX < 0 ||
    centerX >= size(axes.detectorX) ||
    !Number.isFinite(centerY) ||
    centerY < 0 ||
    centerY >= size(axes.detectorY) ||
    (upsample !== 1 && upsample !== 2 && upsample !== 4)
  )
    throw invalidInput('Parallax requires calibrated geometry and nonzero defocus')
  if (dataset.descriptor.axes.length !== 4 || dataset.descriptor.components.length !== 1) {
    throw invalidInput('Parallax requires a single-component dataset with four axes')
  }
  const left = Math.max(0, Math.ceil(centerX - radiusPixels))
  const top = Math.max(0, Math.ceil(centerY - radiusPixels))
  const right = Math.min(size(axes.detectorX) - 1, Math.floor(centerX + radiusPixels))
  const bottom = Math.min(size(axes.detectorY) - 1, Math.floor(centerY + radiusPixels))
  const detectorWidth = right - left + 1
  const detectorHeight = bottom - top + 1
  const detectorPixels = detectorWidth * detectorHeight
  if (detectorWidth <= 0 || detectorHeight <= 0) throw invalidInput('Empty bright-field disk')
  if (detectorPixels > maxDetectorPixels || detectorPixels * width * height > maxSamples) {
    throw limitExceeded('Parallax detector region or sample count exceeds the preview limit')
  }
  // chi(k) = pi * wavelength * C1,0 * |k|², so grad(chi)/(2*pi) = wavelength * C1,0 * k.
  const pitch = scanStepNm / upsample
  const defocusScale = wavelengthNm * defocusNm
  const shiftScale = (defocusScale * detectorStepPerNm) / pitch
  const maxShift = Math.ceil(Math.abs(shiftScale) * radiusPixels)
  const maxPhase = (Math.PI * Math.abs(defocusScale) * 0.5) / pitch / pitch
  if (
    !(pitch > 0) ||
    !Number.isFinite(maxPhase) ||
    defocusScale === 0 ||
    !Number.isSafeInteger(maxShift) ||
    maxShift > 256
  ) {
    throw limitExceeded('Parallax calibration exceeds the preview numerical bounds')
  }
  const outputWidth = width * upsample
  const outputHeight = height * upsample
  // A halo keeps all deposits inside the FFT grid. Crop back to the selected scan region.
  const fftWidth = paddedSize(outputWidth + 2 * maxShift)
  const fftHeight = paddedSize(outputHeight + 2 * maxShift)
  const fftPixels = fftWidth * fftHeight
  if (fftPixels > maxTransformPixels)
    throw limitExceeded('Parallax Fourier grid exceeds the preview limit')
  const real = new Float64Array(fftPixels)
  const imag = new Float64Array(fftPixels)
  const offsets = new Int32Array(detectorPixels).fill(-2_147_483_648)
  const noOffset = -2_147_483_648
  let included = 0
  for (let dy = top; dy <= bottom; dy += 1) {
    for (let dx = left; dx <= right; dx += 1) {
      if (Math.hypot(dx - centerX, dy - centerY) > radiusPixels) continue
      const shiftX = roundShift((dx - centerX) * shiftScale)
      const shiftY = roundShift((dy - centerY) * shiftScale)
      offsets[(dy - top) * detectorWidth + dx - left] = shiftY * fftWidth + shiftX
      included += 1
    }
  }
  if (included === 0) throw invalidInput('Empty bright-field disk')
  for (let sy = 0; sy < height; sy += 1) {
    for (let sx = 0; sx < width; sx += 1) {
      throwIfAborted(signal)
      const base = (sy * upsample + maxShift) * fftWidth + sx * upsample + maxShift
      for await (const block of dataset.readPlane({
        displayAxes: [axes.detectorX, axes.detectorY],
        fixedIndices: [
          { axisId: axes.navigationX, index: sx + x },
          { axisId: axes.navigationY, index: sy + y },
        ],
        x: left,
        y: top,
        width: detectorWidth,
        height: detectorHeight,
        ...(signal === undefined ? {} : { signal }),
      })) {
        if (
          block.x < left ||
          block.y < top ||
          block.x + block.width > right + 1 ||
          block.y + block.height > bottom + 1 ||
          block.format.channels !== 1
        ) {
          block.release?.()
          throw invalidInput(
            'Detector reader returned a block outside the requested parallax region',
          )
        }
        const tile = rasterBlockToNumericTile(block, signal === undefined ? {} : { signal })
        try {
          for (let ty = 0; ty < tile.height; ty += 1) {
            const row = (ty + tile.y - top) * detectorWidth + tile.x - left
            for (let tx = 0; tx < tile.width; tx += 1) {
              const offset = offsets[row + tx]
              if (offset === undefined || offset === noOffset) continue
              const value = tile.data[numericTileSampleOffset(tile, tx, ty, 0)]
              if (
                typeof value !== 'number' ||
                !Number.isFinite(value) ||
                value === dataset.descriptor.noDataValue
              ) {
                throw invalidInput(
                  'Parallax requires finite numeric detector intensities with no missing values',
                )
              }
              const next = (real[base + offset] ?? 0) + value
              if (!Number.isFinite(next)) throw limitExceeded('Parallax deposit overflow')
              real[base + offset] = next
            }
          }
        } finally {
          tile.release()
        }
      }
    }
  }
  throwIfAborted(signal)
  flipPhase(real, imag, fftWidth, fftHeight, pitch, Math.PI * defocusScale)
  const pixels = new Float64Array(outputWidth * outputHeight)
  for (let oy = 0; oy < outputHeight; oy += 1) {
    for (let ox = 0; ox < outputWidth; ox += 1) {
      const value = (real[(oy + maxShift) * fftWidth + ox + maxShift] ?? 0) / fftPixels
      if (!Number.isFinite(value)) throw limitExceeded('Parallax Fourier transform overflow')
      pixels[oy * outputWidth + ox] = value
    }
  }
  return { width: outputWidth, height: outputHeight, pixels }
}
