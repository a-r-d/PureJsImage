import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { ascii, gridReader, gridSize, gridText } from './terrain-grid.ts'

function header(s: string) {
  return (
    /^(?:(?:19|20)(?:\d\d| {2})){2}(?:19|20)$/u.test(s.slice(11, 21)) &&
    /^ *\d{1,3}$/u.test(s.slice(21, 24)) &&
    /^ *\d{1,3}$/u.test(s.slice(24, 27))
  )
}
function coordinate(s: string) {
  if (!/^\d{6,7} *$/u.test(s)) throw invalidInput('Invalid JDEM coordinate')
  const dms = Number(s)
  const degrees = Math.floor(dms / 10000),
    minutes = Math.floor(dms / 100) % 100,
    seconds = dms % 100
  if (minutes >= 60 || seconds >= 60) throw invalidInput('Invalid JDEM degree fields')
  return degrees + minutes / 60 + seconds / 3600
}
export const jdemReader = gridReader(
  'jdem',
  'Japanese DEM',
  ['mem'],
  27,
  (b, name) => name.endsWith('.mem') && header(ascii(b)),
  async (context) => {
    const file = await gridText(context)
    if (!header(file) || file.length < 1011)
      throw unsupportedOperation('Expected a JDEM mesh header')
    const width = Number(file.slice(21, 24)),
      height = Number(file.slice(24, 27))
    const n = gridSize(width, height)
    const south = coordinate(file.slice(29, 36)),
      west = coordinate(file.slice(36, 43))
    const north = coordinate(file.slice(43, 50)),
      east = coordinate(file.slice(50, 57))
    const stride = 11 + width * 5
    if (
      north <= south ||
      east <= west ||
      north > 90 ||
      east > 180 ||
      file.length !== 1011 + height * stride
    )
      throw invalidInput('Invalid JDEM grid bounds or record length')
    const payload = new Float32Array(n)
    for (let i = 0; i < height; i++) {
      const row = 1011 + stride * i
      const ending = file.slice(row + stride - 2, row + stride)
      if (
        (ending !== '  ' && ending !== '\r\n') ||
        file.slice(row, row + 6) !== file.slice(0, 6) ||
        file.slice(row + 6, row + 9) !== String(i + 1).padStart(3, '0')
      )
        throw invalidInput('Incorrect JDEM mesh or row number')
      for (let x = 0; x < width; x++) {
        const pos = row + 9 + 5 * x
        const s = file.slice(pos, pos + 5)
        if (!/^ *-?\d+$/u.test(s)) throw invalidInput('Invalid JDEM height')
        payload[i * width + x] = Number(s) / 10
      }
    }
    return {
      width,
      height,
      type: 'float32',
      payload,
      elevation: true,
      encoding: 'JDEM decimetres',
      unit: 'm',
      datum: 'Tokyo',
      transform: [(east - west) / width, 0, west, 0, (south - north) / height, north],
    }
  },
)
