import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { ascii, gridReader, gridView } from './terrain-grid.ts'

const headerBytes = 3428
const side = 121
const columnBytes = 8 + side * 2 + 4
function origin(dms: string, longitude: boolean) {
  const direction = dms[7]
  if (!/^\d{7}[NSEW]$/u.test(dms) || !direction || !(longitude ? 'EW' : 'NS').includes(direction))
    throw invalidInput('Invalid DTED origin')
  const deg = Number(dms.slice(0, 3)),
    min = Number(dms.slice(3, 5)),
    sec = Number(dms.slice(5, 7))
  if (min >= 60 || sec >= 60) throw invalidInput('Invalid DTED origin minutes or seconds')
  return (deg + min / 60 + sec / 3600) * (direction === 'W' || direction === 'S' ? -1 : 1)
}
export const dtedReader = gridReader(
  'dted',
  'DTED Level 0',
  ['dt0'],
  144,
  (b) => ascii(b.subarray(0, 4)) === 'UHL1' && ascii(b.subarray(139, 144)) === 'DTED0',
  async (context) => {
    const { source } = context.primary
    const columns = (source.size - headerBytes) / columnBytes
    if (!Number.isInteger(columns) || columns < 1 || columns > side)
      throw unsupportedOperation('Expected DTED Level 0 profiles')
    const bytes = await readExactly(source, 0, source.size, context)
    const header = ascii(bytes.subarray(0, headerBytes)),
      v = gridView(bytes)
    const datum = header.slice(224, 229)
    if (
      !header.startsWith('UHL1') ||
      header.slice(80, 83) !== 'DSI' ||
      header.slice(728, 731) !== 'ACC' ||
      header.slice(139, 144) !== 'DTED0' ||
      !['WGS72', 'WGS84'].includes(datum) ||
      header.slice(47, 55) !== '01210121' ||
      header.slice(20, 28) !== '03000300'
    )
      throw unsupportedOperation('Expected 121 by 121 DTED Level 0 on WGS 72 or WGS 84')
    const west = origin(header.slice(4, 12), true)
    const south = origin(header.slice(12, 20), false)
    if (west < -180 || west > 179 || south < -90 || south > 89)
      throw invalidInput('DTED tile outside geographic bounds')
    const payload = new Int16Array(side * side).fill(-32767)
    const present = new Set<number>()
    for (let i = 0; i < columns; i++) {
      const pos = headerBytes + columnBytes * i
      // The physical block counter and longitude profile number differ on sparse grids.
      const x = v.getUint16(pos + 4)
      if (
        v.getUint32(pos) !== 0xaa000000 + i ||
        x >= side ||
        present.has(x) ||
        v.getUint16(pos + 6) !== 0
      )
        throw invalidInput('Invalid DTED profile index')
      present.add(x)
      let sum = 0
      for (let j = 0; j < columnBytes - 4; j++) sum += v.getUint8(pos + j)
      if (sum !== v.getUint32(pos + columnBytes - 4))
        throw invalidInput('DTED profile checksum mismatch')
      for (let y = 0; y < side; y++) {
        const word = v.getUint16(pos + 8 + 2 * y)
        payload[(side - 1 - y) * side + x] = word & 0x8000 ? -(word & 0x7fff) : word
      }
    }
    const step = 1 / (side - 1)
    return {
      width: side,
      height: side,
      type: 'int16',
      payload,
      noData: -32767,
      datum: datum === 'WGS72' ? 'WGS 72' : 'WGS 84',
      elevation: true,
      unit: 'm',
      encoding: 'DTED signed magnitude',
      registration: 'pixel-is-point',
      transform: [step, 0, west, 0, -step, south + 1],
    }
  },
)
