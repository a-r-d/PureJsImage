import type { SpectralCube } from '../../../src/scientific/astronomy/cube.ts'
import { type AstroFrame, astroPlane } from '../../../src/scientific/astronomy/frame.ts'
import { createSpectralAxis, type SpectralAxis } from '../../../src/scientific/astronomy/wcs.ts'
import type { FitsDocument, FitsHdu } from '../../../src/scientific/formats/fits.ts'
import { readSkyGrid } from './sky-grid.ts'

export function spectralUnits(axis: SpectralAxis) {
  const units = new Map<string, number>([[axis.unit, 1]])
  const scales =
    axis.type === 'WAVE'
      ? { m: 1, mm: 1e-3, um: 1e-6, nm: 1e-9, Angstrom: 1e-10 }
      : axis.type === 'FREQ'
        ? { Hz: 1, kHz: 1e3, MHz: 1e6, GHz: 1e9, THz: 1e12 }
        : { 'm/s': 1, 'km/s': 1000 }
  for (const [unit, scale] of Object.entries(scales)) units.set(unit, axis.siScale / scale)
  return units
}

// Keep one bounded selection in memory. FITS planes are always stored as XY,
// so transpose once when the channels run along rows or columns.
export async function readSpectralMap(
  doc: FitsDocument,
  hdu: FitsHdu,
  number: number,
  fixed: number,
  signal: AbortSignal,
) {
  const axis = createSpectralAxis(hdu, number)
  const dims = hdu.dimensions
  const channels = dims[number - 1] ?? 0
  const [nx = 0, ny = 0, nz = 0] = dims
  const width = number === 1 ? ny : nx,
    height = number <= 2 ? nz : ny
  if (
    width > 2048 ||
    height > 2048 ||
    channels > 2048 ||
    width * height > 1048576 ||
    width * height * channels > 6291456
  )
    throw new Error(
      'Choose a smaller cube. Use up to 2,048 pixels per side, 2,048 channels, 1,048,576 pixels per map and 6,291,456 samples total.',
    )
  const planes: AstroFrame[] = []
  const slices = number <= 2 ? nz : channels
  const packed =
    number <= 2
      ? Array.from({ length: channels }, () => new Float64Array(width * height))
      : undefined
  let intensityUnit: string | undefined
  for (let i = 0; i < slices; i++) {
    if (i % 32 === 0) await new Promise((resolve) => setTimeout(resolve, 0))
    signal.throwIfAborted()
    const indices = dims.length === 3 ? [i] : number === 4 ? [fixed, i] : [i, fixed]
    const image = await doc.openImageSlice(hdu.index, indices)
    intensityUnit = image.channels[0]?.unit
    const frame = await astroPlane(image).read({ x: 0, y: 0, width: nx, height: ny }, signal)
    if (!packed) planes.push(frame)
    else
      for (const [channel, data] of packed.entries()) {
        let offset = number === 1 ? channel : channel * nx
        const stride = number === 1 ? nx : 1
        for (let x = 0; x < width; x++, offset += stride)
          data[i * width + x] = frame.mask?.[offset] === 0 ? NaN : (frame.data[offset] ?? NaN)
      }
  }
  if (packed) for (const data of packed) planes.push({ width, height, data })
  const units = spectralUnits(axis)
  const grid = number > 2 ? readSkyGrid(hdu) : undefined
  function inUnit(unit: string): SpectralCube {
    const scale = units.get(unit)
    if (!scale) throw new Error('Choose a spectral unit.')
    return {
      width,
      height,
      channels,
      unit,
      ...(intensityUnit ? { intensityUnit } : {}),
      channel(index) {
        const source = planes[index]
        if (!source) throw new Error('Missing channel')
        return {
          center: axis.pixelToWorld(index) * scale,
          width: Math.abs(axis.step) * scale,
          source,
        }
      },
    }
  }
  return { width, height, channels, planes, axis, grid, inUnit, units }
}
