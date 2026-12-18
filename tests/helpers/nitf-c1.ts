// Synthetic 16 × 8 NITF 2.0 C1. Row transitions cross byte boundaries.
// Each group starts with a 1D row and has three vertical-mode rows.
// White 4, black 12. White 9, black 7. See docs/geo-tiled-rasters.md.
const rows = ['1011' + '0000111', '0101', '0111', '11', '10100' + '00011', '11', '0111', '0101']
const eol = '000000000001'
export const c1Bits =
  rows.map((bits, row) => eol + (row % 4 === 0 ? '1' : '0') + bits).join('') + `${eol}1`.repeat(7)
export const c1Start = 847

export function nitfC1(bits = c1Bits) {
  const payload = new Uint8Array(Math.ceil(bits.length / 8))
  for (let i = 0; i < payload.length; i++)
    payload[i] = Number.parseInt(bits.slice(i * 8, i * 8 + 8).padEnd(8, '0'), 2)
  const data = new Uint8Array(c1Start + payload.length)
  data.fill(32, 0, c1Start)
  const put = (at: number, text: string) => data.set(new TextEncoder().encode(text), at)
  const image = (at: number, text: string) => put(404 + at, text)
  put(0, 'NITF02.0001BF01')
  put(25, '01000000ZJAN99')
  put(119, 'U')
  put(286, '00000000000')
  put(342, `${String(data.length).padStart(12, '0')}000404001000443`)
  put(369, String(payload.length).padStart(10, '0') + '0'.repeat(25))
  image(0, 'IMTEST      01000000ZJAN99')
  image(123, 'U')
  image(284, '9999990')
  image(333, '0000000800000016INTMONO    VIS     01RN0')
  image(373, 'C12DH 1        N   00B000100010016000801')
  image(413, '00100000000000001.0 0000000000')
  data.set(payload, c1Start)
  return data
}
