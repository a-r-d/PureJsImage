import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { decimal, gridSize } from './terrain-grid.ts'

// Only the ERStorage raster grammar. Block names and field names are scoped:
// an algorithm, external DataFile or another nested raster is not a label.
const fields = new Map([
  [
    'DatasetHeader',
    ['Version', 'Name', 'LastUpdated', 'DataSetType', 'DataType', 'ByteOrder', 'HeaderOffset'],
  ],
  ['CoordinateSpace', ['Datum', 'Projection', 'CoordinateType', 'Rotation']],
  [
    'RasterInfo',
    [
      'CellType',
      'NrOfLines',
      'NrOfCellsPerLine',
      'NrOfBands',
      'RegistrationCellX',
      'RegistrationCellY',
      'NullCellValue',
    ],
  ],
  ['BandId', ['Value']],
  ['CellInfo', ['Xdimension', 'Ydimension']],
  ['RegistrationCoord', ['Longitude', 'Latitude', 'Eastings', 'Northings']],
])
const parents = new Map([
  ['DatasetHeader', ''],
  ['CoordinateSpace', 'DatasetHeader'],
  ['RasterInfo', 'DatasetHeader'],
  ['CellInfo', 'RasterInfo'],
  ['BandId', 'RasterInfo'],
  ['RegistrationCoord', 'RasterInfo'],
])

function label(text: string) {
  const groups = new Set<string>()
  const values = new Map<string, string>()
  const bands: string[] = []
  let group = ''
  for (const line of text.split(/[\r\n]+/u)) {
    const row = line.trim()
    if (!row) continue
    const block = /^(\w+)\s+(Begin|End)$/u.exec(row)
    if (block?.[1]) {
      const name = block[1]
      const parent = parents.get(name)
      if (parent === undefined) throw unsupportedOperation('Unsupported ERS block')
      if (block[2] === 'Begin') {
        if (parent !== group || (name !== 'BandId' && groups.has(name)))
          throw invalidInput('Misplaced or repeated ERS block')
        group = name
        groups.add(group)
      } else {
        if (group !== name) throw invalidInput('Mismatched ERS block end')
        if (group === 'BandId') {
          const band = values.get('Value')
          if (!band || band.length > 128) throw invalidInput('Invalid ERS band name')
          bands.push(band)
          values.delete('Value')
        }
        group = parent
      }
      continue
    }
    // An unquoted value may contain spaces, as in LastUpdated. It must start
    // with a non-space so the regex cannot split spaces two ways and backtrack
    // quadratically on a long line.
    const match = /^(\w+)\s*=\s*(?:"([^"]*)"|([^"\s][^"]*))$/u.exec(row)
    const key = match?.[1],
      value = match?.[2] ?? match?.[3]
    if (!key || !value || values.has(key)) throw invalidInput('Invalid or duplicate ERS field')
    if (!fields.get(group)?.includes(key)) throw unsupportedOperation('Unsupported ERS field')
    values.set(key, value)
  }
  if (group || !groups.has('DatasetHeader')) throw invalidInput('Incomplete ERS label')
  return { values, bands }
}

function degrees(value: string | undefined, max: number) {
  const parts = value?.split(':')
  if (
    parts?.length !== 3 ||
    !/^[+-]?\d+$/u.test(parts[0] ?? '') ||
    !/^\d+$/u.test(parts[1] ?? '') ||
    !/^\d+(?:\.\d+)?$/u.test(parts[2] ?? '')
  )
    throw invalidInput('Expected ERS degrees, minutes and seconds')
  const d = decimal(parts[0]),
    m = decimal(parts[1]),
    s = decimal(parts[2])
  const angle = Math.abs(d) + m / 60 + s / 3600
  if (m >= 60 || s < 0 || s >= 60 || angle > max) throw invalidInput('Invalid ERS angle')
  // GDAL treats -0:15:00 as positive. Do not silently choose a hemisphere.
  if (Object.is(d, -0) && angle !== 0)
    throw unsupportedOperation('Ambiguous negative-zero ERS angle')
  return d < 0 ? -angle : angle
}

export function parseErsHeader(text: string) {
  if (/[^\t\r\n -~]/u.test(text)) throw invalidInput('Expected an ASCII ERS label')
  const { values, bands } = label(text)
  const get = (key: string) => values.get(key)
  const number = (key: string) => decimal(get(key))
  if (
    get('DataSetType') !== 'ERStorage' ||
    get('DataType') !== 'Raster' ||
    (get('Version') !== '5.0' && get('Version') !== '6.0')
  )
    throw unsupportedOperation('Expected an ERStorage 5.0 or 6.0 raster')
  const width = number('NrOfCellsPerLine'),
    height = number('NrOfLines')
  const cells = gridSize(width, height, 2147483647)
  const count = number('NrOfBands')
  const offset = decimal(get('HeaderOffset') ?? '0')
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647)
    throw invalidInput('Invalid ERS header offset')
  const rgb = get('CellType') === 'Signed8BitInteger'
  if (
    rgb
      ? count !== 3 ||
        bands.length !== 3 ||
        bands[0] !== 'Red' ||
        bands[1] !== 'Green' ||
        bands[2] !== 'Blue' ||
        get('ByteOrder') !== 'LSBFirst' ||
        values.has('NullCellValue')
      : get('CellType') !== 'IEEE4ByteReal' ||
        get('ByteOrder') !== 'MSBFirst' ||
        count !== 1 ||
        bands.length !== 1
  )
    throw unsupportedOperation('Expected ERS signed-byte RGB or a big-endian float32 band')
  const noData = values.has('NullCellValue') ? number('NullCellValue') : undefined
  if (noData !== undefined && !Number.isFinite(Math.fround(noData)))
    throw invalidInput('ERS null marker exceeds float32')
  if (values.has('RegistrationCellX') !== values.has('RegistrationCellY'))
    throw invalidInput('Incomplete ERS registration cell')
  if (
    !/^0:0:0(?:\.0+)?$/u.test(get('Rotation') ?? '') ||
    decimal(get('RegistrationCellX') ?? '0') !== 0 ||
    decimal(get('RegistrationCellY') ?? '0') !== 0
  )
    throw unsupportedOperation('Expected unrotated ERS registration at cell (0,0)')
  const dx = number('Xdimension'),
    dy = number('Ydimension')
  const datum = get('Datum'),
    projection = get('Projection')
  const projected = get('CoordinateType') === 'EN'
  if (
    projected
      ? datum !== 'NAD27' ||
        projection !== 'NUTM11' ||
        values.has('Longitude') ||
        values.has('Latitude')
      : get('CoordinateType') !== 'LATLONG' ||
        datum !== 'GDA94' ||
        projection !== 'GEODETIC' ||
        values.has('Eastings') ||
        values.has('Northings')
  )
    throw unsupportedOperation('Unsupported ERS coordinate space')
  const x = projected ? number('Eastings') : degrees(get('Longitude'), 180)
  const y = projected ? number('Northings') : degrees(get('Latitude'), 90)
  if (!(dx > 0 && dy > 0) || !Number.isFinite(x + width * dx) || !Number.isFinite(y - height * dy))
    throw invalidInput('Invalid ERS cell dimensions')
  return {
    width,
    height,
    bands,
    offset,
    rgb,
    noData,
    projected,
    size: offset + cells * (rgb ? 3 : 4),
    transform: [dx, 0, x, 0, -dy, y] as const,
  }
}
