import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { FitsTable, FitsTableCell } from '../formats/fits-tables.ts'
import { type HealpixOrdering, healpixCount, healpixIndex } from './healpix-geometry.ts'
import type { SkyGrid } from './reproject.ts'
import { type CelestialFrame, convertCelestial, WcsDomainError } from './wcs.ts'
import { equatorialFrame, readWcsHeader, type WcsHeader } from './wcs-header.ts'

export interface HealpixValues {
  readonly data: Float64Array
  readonly mask: Uint8Array
}

export interface HealpixMap {
  readonly nside: number
  readonly ordering: HealpixOrdering
  readonly frame: CelestialFrame
  readonly unit?: string
  /** Pixel numbers follow the map ordering. Duplicate queries retain their input order. */
  read(indices: readonly number[] | Float64Array, signal?: AbortSignal): Promise<HealpixValues>
}

export interface HealpixMapOptions extends AbortOptions {
  /** Zero-based column or case-insensitive name. Defaults to the first data column. */
  readonly column?: string | number
  /** Defaults to the first column on an EXPLICIT map. */
  readonly indexColumn?: string | number
  /** Override the equatorial frame for COORDSYS C, or supply a missing COORDSYS. */
  readonly frame?: CelestialFrame
  /** Maximum rows to index on opening an EXPLICIT map. Defaults to 1,000,000. */
  readonly maxIndexRows?: number
  /** Maximum pixels requested in one read. Defaults to 1,048,576. */
  readonly maxPixels?: number
}

const columnAt = (table: FitsTable, selector: string | number) => {
  const columns = table.columns.filter((column) =>
    typeof selector === 'number'
      ? column.index === selector
      : column.name?.toUpperCase() === selector.toUpperCase(),
  )
  const column = columns[0]
  if (!column || columns.length !== 1) throw invalidInput('Missing or ambiguous HEALPix column')
  if (column.descriptor || !['B', 'I', 'J', 'K', 'E', 'D'].includes(column.code))
    throw unsupportedOperation('Expected fixed numeric HEALPix columns')
  return column
}

function scalar(value: FitsTableCell | undefined): number {
  if (value === null || value === undefined) return NaN
  if (typeof value === 'number') return value
  if (typeof value === 'bigint' && Number.isSafeInteger(Number(value))) return Number(value)
  throw unsupportedOperation('HEALPix measurement cannot be represented exactly as a Number')
}

function limit(value: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 0x7fffffff)
    throw invalidInput('Invalid HEALPix resource limit')
  return value
}

function mapFrame(
  system: unknown,
  frame: CelestialFrame | undefined,
  hdu: WcsHeader,
): CelestialFrame {
  if (frame !== undefined && !['ICRS', 'FK5', 'FK4', 'Galactic'].includes(frame))
    throw invalidInput('Unknown HEALPix frame')
  if (system === 'G' && (!frame || frame === 'Galactic')) return 'Galactic'
  if (system === 'C' && frame !== 'Galactic') {
    if (frame) return frame
    // Other table coordinates and matrices do not describe the HEALPix grid.
    const cards = hdu.cards.filter(({ keyword }) =>
      /^(RADESYS|RADECSYS|EQUINOX|EPOCH)$/u.test(keyword),
    )
    return equatorialFrame(readWcsHeader({ cards }, () => false))
  }
  if (system === undefined && frame) return frame
  throw unsupportedOperation(
    'Expected compatible HEALPix COORDSYS C or G, or an explicit frame for a missing COORDSYS',
  )
}

/** Open a fixed-resolution HEALPix BINTABLE. Implicit maps remain lazy. For
 * sparse explicit maps, index pixel numbers once and read the values on demand. */
export async function openHealpixMap(
  table: FitsTable,
  options: HealpixMapOptions = {},
): Promise<HealpixMap> {
  const { signal } = options
  throwIfAborted(signal)
  const maxIndexRows = limit(options.maxIndexRows ?? 1_000_000)
  const maxPixels = limit(options.maxPixels ?? 1_048_576)
  const card = (name: string) => {
    const entries = table.hdu.cards.filter((c) => c.keyword === name)
    if (entries.length > 1) throw invalidInput(`Duplicate HEALPix keyword ${name}`)
    return entries[0]?.value
  }
  const ordering = card('ORDERING')
  if (
    table.kind !== 'binary' ||
    card('PIXTYPE') !== 'HEALPIX' ||
    (ordering !== 'NESTED' && ordering !== 'RING')
  )
    throw unsupportedOperation('Expected a RING or NESTED HEALPix binary table')
  const nside = card('NSIDE')
  if (typeof nside !== 'number') throw invalidInput('Missing HEALPix NSIDE')
  const count = healpixCount(nside)
  const frame = mapFrame(card('COORDSYS'), options.frame, table.hdu)
  const scheme = card('INDXSCHM') ?? (card('OBJECT') === 'PARTIAL' ? undefined : 'IMPLICIT')
  if (scheme !== 'IMPLICIT' && scheme !== 'EXPLICIT')
    throw unsupportedOperation('Unsupported HEALPix indexing scheme')
  const key = scheme === 'EXPLICIT' ? columnAt(table, options.indexColumn ?? 0) : undefined
  const dataColumn = columnAt(table, options.column ?? (key?.index === 0 ? 1 : 0))
  const repeat = dataColumn.repeat
  if (repeat < 1 || repeat > 65_536) throw limitExceeded('HEALPix vector length outside [1, 65536]')
  const bad = card('BAD_DATA')
  if (bad !== undefined && (typeof bad !== 'number' || !Number.isFinite(bad)))
    throw invalidInput('Invalid HEALPix BAD_DATA')
  const missing = bad ?? -1.6375e30
  const rawMissing = dataColumn.code === 'E' ? Math.fround(missing) : missing
  const rows = new Map<number, number>()
  if (key) {
    if (
      key.index === dataColumn.index ||
      key.repeat !== 1 ||
      repeat !== 1 ||
      !['B', 'I', 'J', 'K'].includes(key.code)
    )
      throw unsupportedOperation(
        'Explicit HEALPix maps require one integer index and one scalar measurement per row',
      )
    if (table.rowCount > maxIndexRows || table.rowCount > count)
      throw limitExceeded('HEALPix explicit index exceeds its row limit')
    for (let start = 0; start < table.rowCount; start += 4096) {
      const keys = await table.readColumn(key.index, {
        start,
        count: Math.min(4096, table.rowCount - start),
        ...(signal ? { signal } : {}),
      })
      throwIfAborted(signal)
      for (let i = 0; i < keys.length; i++) {
        const id = scalar(keys[i])
        if (!Number.isSafeInteger(id) || id < 0 || id >= count || rows.has(id))
          throw invalidInput('Invalid or repeated HEALPix index')
        rows.set(id, start + i)
      }
    }
  } else if (
    options.indexColumn !== undefined ||
    table.rowCount * repeat !== count ||
    (card('FIRSTPIX') ?? 0) !== 0 ||
    (card('LASTPIX') ?? count - 1) !== count - 1
  ) {
    throw unsupportedOperation('Implicit HEALPix maps must span the full sky without padding')
  }
  return Object.freeze({
    nside,
    ordering,
    frame,
    ...(dataColumn.unit ? { unit: dataColumn.unit } : {}),
    async read(indices: readonly number[] | Float64Array, abort?: AbortSignal) {
      throwIfAborted(abort)
      if (indices.length > maxPixels) throw limitExceeded('HEALPix query exceeds maxPixels')
      const data = new Float64Array(indices.length).fill(NaN)
      const mask = new Uint8Array(indices.length)
      const byRow = new Map<number, number[]>()
      for (let i = 0; i < indices.length; i++) {
        const index = indices[i]
        if (index === undefined || !Number.isSafeInteger(index) || index < 0 || index >= count)
          throw invalidInput('HEALPix query index out of range')
        const row = key ? rows.get(index) : Math.floor(index / repeat)
        if (row === undefined) continue
        const group = byRow.get(row)
        if (group) group.push(i)
        else byRow.set(row, [i])
      }
      const sorted = Array.from(byRow.keys()).sort((a, b) => a - b)
      const batch = Math.min(4096, Math.floor(65536 / repeat))
      for (let i = 0; i < sorted.length; ) {
        const start = sorted[i] ?? 0
        let length = 1
        while (length < batch && sorted[i + length] === start + length) length++
        const values = await table.readColumn(dataColumn.index, {
          start,
          count: length,
          ...(abort ? { signal: abort } : {}),
        })
        throwIfAborted(abort)
        for (let k = 0; k < length; k++) {
          const cell = values[k]
          for (const target of byRow.get(start + k) ?? []) {
            const v = scalar(Array.isArray(cell) ? cell[(indices[target] ?? 0) % repeat] : cell)
            if (Number.isFinite(v) && v !== missing && v !== rawMissing) {
              data[target] = v
              mask[target] = 1
            }
          }
        }
        i += length
      }
      return { data, mask }
    },
  })
}

export interface SphericalViewOptions extends AbortOptions {
  /** Maximum pixels in the output view. Defaults to 1,048,576. */
  readonly maxPixels?: number
}

/** Compute an output-sized nearest-cell map once. A negative index marks a WCS domain gap. */
export function skyGridIndices(
  target: SkyGrid,
  nside: number,
  frame: CelestialFrame,
  ordering: HealpixOrdering,
  options: SphericalViewOptions,
) {
  throwIfAborted(options.signal)
  const { width, height, wcs } = target
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
    throw invalidInput('Invalid spherical raster dimensions')
  if (width * height > limit(options.maxPixels ?? 1_048_576))
    throw limitExceeded('Spherical raster exceeds maxPixels')
  const ids = new Float64Array(width * height)
  for (let y = 0; y < height; y++) {
    throwIfAborted(options.signal)
    for (let x = 0; x < width; x++) {
      try {
        const p = wcs.pixelToSky(x, y)
        const q = frame === wcs.frame ? p : convertCelestial(p.lon, p.lat, wcs.frame, frame)
        ids[y * width + x] = healpixIndex(nside, q.lon, q.lat, ordering)
      } catch (error) {
        if (!(error instanceof WcsDomainError)) throw error
        ids[y * width + x] = -1
      }
    }
  }
  return ids
}

/** Nearest-cell sampling. This does not redistribute integrated flux. */
export async function projectHealpix(
  map: HealpixMap,
  target: SkyGrid,
  options: SphericalViewOptions = {},
) {
  const indices = skyGridIndices(target, map.nside, map.frame, map.ordering, options)
  const valid = indices.filter((id) => id >= 0)
  const values = await map.read(valid, options.signal)
  const data = new Float64Array(indices.length).fill(NaN)
  const mask = new Uint8Array(indices.length)
  let j = 0
  for (let i = 0; i < indices.length; i++) {
    if ((indices[i] ?? -1) < 0) continue
    if (values.mask[j]) {
      data[i] = values.data[j] ?? NaN
      mask[i] = 1
    }
    j++
  }
  return { width: target.width, height: target.height, data, mask }
}
