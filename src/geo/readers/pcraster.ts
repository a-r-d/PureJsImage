import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import { ascii, gridReader, gridSize, gridView } from './terrain-grid.ts'

const signature = 'RUU CROSS SYSTEM MAP FORMAT'
const directions = [
  'Southwest',
  'South',
  'Southeast',
  'West',
  'Pit',
  'East',
  'Northwest',
  'North',
  'Northeast',
]
const categories = directions.map((label, i) => ({ value: i + 1, label }))

// A CSF local drain direction is a keypad code, not a continuous measurement.
// Check only the requested cells. Keep both pit and missing codes intact.
function directionSource(source: ImageSource): ImageSource {
  return {
    size: source.size,
    async read(offset, length, options) {
      const bytes = await source.read(offset, length, options)
      for (let i = 0; i < bytes.length; i++) {
        const value = bytes[i] ?? 0
        if ((value < 1 || value > 9) && value !== 255)
          throw invalidInput('Invalid PCRaster local drain direction')
      }
      return bytes
    },
  }
}

export const pcrasterReader = gridReader(
  'pcraster',
  'PCRaster',
  ['map'],
  signature.length,
  (prefix) => ascii(prefix) === signature,
  async (context) => {
    const { source } = context.primary
    if (source.size < 256) throw invalidInput('Incomplete PCRaster header')
    const header = await readExactly(source, 0, 256, context)
    if (ascii(header.subarray(0, signature.length)) !== signature)
      throw invalidInput('Expected a CSF map')
    const view = gridView(header)
    const little = view.getUint32(46, true) === 1
    if (!little && view.getUint32(46, false) !== 1)
      throw invalidInput('Missing PCRaster byte order')
    if (
      view.getUint16(32, little) !== 2 ||
      view.getUint16(44, little) !== 1 ||
      view.getUint32(40, little) !== 0
    )
      throw unsupportedOperation('Expected a CSF 2 raster without attribute tables')
    if (view.getUint16(64, little) !== 0xf0 || view.getUint16(66, little) !== 0)
      throw unsupportedOperation('Expected a PCRaster VS_LDD map stored as unsigned bytes')
    if (view.getUint16(38, little) !== 1 || view.getFloat64(124, little) !== 0)
      throw unsupportedOperation('Expected an unrotated north-up PCRaster grid')
    const height = view.getUint32(100, little),
      width = view.getUint32(104, little)
    const count = gridSize(width, height, 2147483647)
    if (source.size !== 256 + count)
      throw invalidInput('PCRaster cell count disagrees with file size')
    const west = view.getFloat64(84, little),
      north = view.getFloat64(92, little),
      step = view.getFloat64(108, little)
    if (
      !(step > 0) ||
      step !== view.getFloat64(116, little) ||
      !Number.isFinite(west + width * step) ||
      !Number.isFinite(north - height * step)
    )
      throw invalidInput('Invalid PCRaster bounds or cell size')
    return {
      width,
      height,
      type: 'uint8',
      noData: 255,
      payload: { source: directionSource(source), start: 256 },
      transform: [step, 0, west, 0, -step, north],
      bands: [
        {
          name: 'Local drain direction',
          colorInterpretation: 'undefined',
          categorical: true,
          categories,
        },
      ],
      encoding: 'CSF 2',
      evidence: { valueScale: 'VS_LDD', headerByteOrder: little ? 'little-endian' : 'big-endian' },
    }
  },
)
