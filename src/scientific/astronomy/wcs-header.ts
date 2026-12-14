import { invalidInput, unsupportedOperation } from '../../errors.ts'

/** Primary WCS cards on a FITS HDU or its scientific metadata. */
export interface WcsHeader {
  readonly cards: readonly { readonly keyword: string; readonly value?: unknown }[]
}

export const finite = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw invalidInput(`Expected finite WCS ${label}`)
  return value
}

// The primary WCS only. Repeated HISTORY, COMMENT, etc. are not coordinate cards.
const coordinate =
  /^(?:(?:CTYPE|CUNIT|CRVAL|CRPIX|CDELT|CROTA|CPDIS|CQDIS|DP|DQ|D2IM(?:DIS)?|DET2IM)\d+|LONPOLE|LATPOLE|WCSAXES|RADESYS|RADECSYS|EQUINOX|EPOCH|RESTFRQ|RESTWAV|RESTFREQ|SPECSYS|(?:A|B|AP|BP)_(?:ORDER|DMAX|\d+_\d+)|P[VS]\d+_\d+|WAT[012]_\d+)$/u

export const readWcsHeader = (header: WcsHeader, selects: (axis: number) => boolean) => {
  if (!Array.isArray(header?.cards)) throw invalidInput('Expected FITS WCS cards')
  const values = new Map<string, unknown>()
  let cd = false
  let pc = false
  for (const card of header.cards) {
    if (typeof card?.keyword !== 'string') throw invalidInput('Invalid FITS WCS card')
    const { keyword, value } = card
    if (/^(?:CD|PC)\d{6}$/u.test(keyword)) throw unsupportedOperation('Legacy FITS WCS matrix')
    const matrix = /^(CD|PC)(\d+)_(\d+)$/u.exec(keyword)
    if (matrix) {
      if (!/^(?:CD|PC)[1-9]\d{0,2}_[1-9]\d{0,2}$/u.test(keyword))
        throw invalidInput(`Invalid FITS matrix keyword ${keyword}`)
      if (matrix[1] === 'CD') cd = true
      else pc = true
      if (
        selects(Number(matrix[2])) !== selects(Number(matrix[3])) &&
        finite(value, keyword) !== 0
      ) {
        throw unsupportedOperation('FITS WCS axes must be separable')
      }
    } else if (!coordinate.test(keyword)) continue
    if (values.has(keyword)) throw invalidInput(`Duplicate FITS WCS card ${keyword}`)
    values.set(keyword, value)
  }
  if (cd && pc) throw unsupportedOperation('Mixed CD and PC matrices')
  const number = (key: string, fallback?: number) =>
    finite(values.has(key) ? values.get(key) : fallback, key)
  const string = (key: string, fallback?: string) => {
    const value = values.has(key) ? values.get(key) : fallback
    if (typeof value !== 'string') throw invalidInput(`Expected FITS WCS string ${key}`)
    return value.trimEnd()
  }
  // FITS WCS paper I, section 2.1. CDELT cards accompanying CD are ignored.
  const matrix = (i: number, j: number) =>
    cd ? number(`CD${i}_${j}`, 0) : number(`CDELT${i}`, 1) * number(`PC${i}_${j}`, i === j ? 1 : 0)
  const axes = number('WCSAXES', 999)
  if (!Number.isInteger(axes) || axes < 1 || axes > 999) throw invalidInput('Invalid FITS WCSAXES')
  return { number, string, matrix, axes, cd, values }
}

export type WcsCards = ReturnType<typeof readWcsHeader>

export const equatorialFrame = ({ string, number, values }: WcsCards) => {
  if (values.has('EPOCH'))
    throw unsupportedOperation('Legacy FITS EPOCH requires an explicit modern WCS')
  const equinox = values.has('EQUINOX') ? number('EQUINOX') : undefined
  const fallback = equinox === undefined ? 'ICRS' : equinox < 1984 ? 'FK4' : 'FK5'
  const frame = string('RADESYS', string('RADECSYS', fallback))
  if (values.has('RADECSYS') && string('RADECSYS') !== frame)
    throw invalidInput('Conflicting FITS reference frames')
  if (
    frame === 'ICRS' ||
    (frame === 'FK5' && (equinox ?? 2000) === 2000) ||
    (frame === 'FK4' && (equinox ?? 1950) === 1950)
  )
    return frame
  throw unsupportedOperation(`Unsupported FITS frame or equinox ${frame}`)
}
