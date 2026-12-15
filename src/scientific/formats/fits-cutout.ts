import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import type { ImageInput } from '../../source.ts'
import { type FitsHdu, type FitsHeaderValue, type FitsOpenOptions, openFits } from './fits.ts'
import { encodeFits } from './fits-writer.ts'

export interface FitsCutoutOptions extends FitsOpenOptions {
  /** Zero-based HDU, default 0. For compressed images this is often 1. */
  readonly hdu?: number
  /** Zero-based source pixel at the lower-index corner. */
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /** Required for cubes. One zero-based index per axis from NAXIS3 onward. */
  readonly higherAxisIndices?: readonly number[]
  /** Resolve TAN headers that have SIP coefficients without a -SIP marker. */
  readonly unmarkedSip?: 'apply' | 'ignore'
  readonly checksum?: boolean
  readonly maxOutputBytes?: number
  readonly maxTileBandBytes?: number
}

// Keep common image WCS and observing metadata. Section bounds, statistics,
// structural and table keywords apply to the original HDU only.
const axisKey =
  /^(?:(?:CRPIX|CRVAL|CDELT|CTYPE|CUNIT|CROTA|CNAME|CRDER|CSYER)\d+|(?:CD|PC|PV|PS)\d+_\d+|WCSAXES|WCSNAME|LONPOLE|LATPOLE|RADESYS|EQUINOX|SPECSYS|SSYSOBS|VELOSYS|ZSOURCE|SSYSSRC|VELANGL|RESTFRQ|RESTFREQ|RESTWAV)([A-Z]?)$/u
const sipKey = /^(?:A|B|AP|BP)_(?:ORDER|DMAX|\d+_\d+)$/u
const observationKey =
  /^(?:OBJECT|BUNIT|BTYPE|TELESCOP|INSTRUME|DETECTOR|OBSERVER|OBSERVAT|FILTER\d*|DATE-OBS|DATE-END|MJD-OBS|MJD-END|EXPTIME|EXPOSURE|GAIN|RDNOISE|AIRMASS|PHOTFLAM|PHOTPLAM|PHOTZPT|BMAJ|BMIN|BPA|EPOCH|RADECSYS|TIMESYS|MJDREF[IF]?|JDREF[IF]?|DATEREF|TIMEUNIT|TREFPOS|OBSGEO-[XYZBLH])$/u

const cutoutHeader = (
  hdu: FitsHdu,
  origin: readonly number[],
  unmarkedSip: FitsCutoutOptions['unmarkedSip'],
): Record<string, FitsHeaderValue> => {
  const coordinates = new Set<string>()
  const header: Record<string, FitsHeaderValue> = {}
  const first = hdu.cards.find((card) => card.keyword === 'CTYPE1')?.value
  const second = hdu.cards.find((card) => card.keyword === 'CTYPE2')?.value
  const tan =
    typeof first === 'string' &&
    first.endsWith('-TAN') &&
    typeof second === 'string' &&
    second.endsWith('-TAN')
  const ambiguous = tan && hdu.cards.some((card) => sipKey.test(card.keyword))
  if (ambiguous && unmarkedSip !== 'apply' && unmarkedSip !== 'ignore')
    throw unsupportedOperation(
      'Ambiguous TAN header with SIP coefficients. Set unmarkedSip explicitly.',
    )
  // WCSAXES must precede all other coordinates, including alternate WCS cards.
  for (const { keyword, value } of hdu.cards) {
    if (/^WCSAXES[A-Z]?$/u.test(keyword) && value !== undefined) header[keyword] = value
  }
  for (const { keyword, value } of hdu.cards) {
    if (/^(?:CD|PC)\d{6}$/u.test(keyword)) throw unsupportedOperation('Legacy FITS WCS matrix')
    // HST drizzled mosaics can repeat the TAN convention in legacy IRAF
    // metadata. Preserve the FITS sky grid and omit detector coordinates.
    if (
      first === 'RA---TAN' &&
      second === 'DEC--TAN' &&
      ((keyword === 'WAT0_001' && value === 'system=image') ||
        (keyword === 'WAT1_001' && value === 'wtype=tan axtype=ra') ||
        (keyword === 'WAT2_001' && value === 'wtype=tan axtype=dec'))
    )
      continue
    if (ambiguous && unmarkedSip === 'ignore' && sipKey.test(keyword)) continue
    if (
      keyword === 'CONTINUE' ||
      /^(?:CPDIS|D2IMDIS|CQDIS|DP\d|DQ\d|DET2IM|WAT\d)/u.test(keyword) ||
      ((!first || !second) && /^(?:LTM|LTV)\d/u.test(keyword)) ||
      (keyword.startsWith('CTYPE') && typeof value === 'string' && value.includes('-TAB'))
    ) {
      throw unsupportedOperation(
        'FITS cutout requires self-contained image WCS without lookup tables or IRAF transforms',
      )
    }
    const axis = axisKey.exec(keyword)
    if (!axis && !sipKey.test(keyword) && !observationKey.test(keyword)) continue
    if (value === undefined) {
      if (axis) throw invalidInput('FITS cutout WCS keyword is undefined')
      continue
    }
    if (axis) coordinates.add(axis[1] ?? '')
    header[keyword] = value
  }
  if (ambiguous && unmarkedSip === 'apply') {
    header.CTYPE1 = `${first}-SIP`
    header.CTYPE2 = `${second}-SIP`
  }
  // FITS 4.0 §8.2. The world transform depends on p - CRPIX. Subtract
  // the same zero-based crop offset from both, including implicit CRPIX=0.
  for (const suffix of coordinates) {
    for (const [index, shift] of origin.entries()) {
      const key = `CRPIX${index + 1}${suffix}`
      if (key.length > 8)
        throw unsupportedOperation('FITS alternate WCS keyword exceeds 8 characters')
      const pixel = header[key] ?? 0
      if (typeof pixel !== 'number') throw invalidInput(`Invalid FITS reference pixel ${key}`)
      header[key] = pixel - shift
    }
  }
  return header
}

/**
 * Write a region to a standalone primary HDU. Keep singleton higher axes so
 * that the original coordinate matrix still applies. The raster reader has
 * already applied any scaling and mapped integer BLANK to floating-point NaN.
 */
export const encodeFitsCutout = async (
  input: ImageInput,
  options: FitsCutoutOptions,
): Promise<Uint8Array<ArrayBuffer>> => {
  const { x, y, width, height, hdu = 0, higherAxisIndices = [], signal, checksum = false } = options
  throwIfAborted(signal)
  if (
    ![x, y, width, height, hdu].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1 ||
    hdu < 0 ||
    !Array.isArray(higherAxisIndices) ||
    higherAxisIndices.length > 997
  )
    throw invalidInput('Invalid FITS cutout region or HDU')
  const indices: number[] = Array.from(higherAxisIndices)
  const doc = await openFits(input, options)
  const source = doc.hdus[hdu]
  if (!source || source.dimensions.length < 2)
    throw invalidInput('FITS cutout requires an image with at least two axes')
  const image = await doc.openImageSlice(hdu, indices)
  if (width > image.sizeX - x || height > image.sizeY - y)
    throw invalidInput('FITS cutout is outside the image array')
  const abort = signal === undefined ? {} : { signal }
  const history = source.cards.flatMap((card) =>
    card.kind === 'history' && card.text !== undefined ? [card.text] : [],
  )
  history.push(`Cutout of HDU ${hdu} from x=${x}, y=${y} (zero-based)`)
  return encodeFits({
    ...abort,
    checksum,
    ...(options.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }),
    ...(options.maxHeaderBlocks === undefined ? {} : { maxHeaderBlocks: options.maxHeaderBlocks }),
    ...(options.maxTileBandBytes === undefined
      ? {}
      : { maxTileBandBytes: options.maxTileBandBytes }),
    dimensions: [width, height, ...indices.map(() => 1)],
    header: cutoutHeader(source, [x, y, ...indices], options.unmarkedSip),
    history,
    comments: source.cards.flatMap((card) =>
      card.kind === 'comment' && card.text !== undefined ? [card.text] : [],
    ),
    sampleType: image.sampleType,
    blocks: image.readPlane({ x, y, width, height, z: 0, t: 0, ...abort }),
  })
}
