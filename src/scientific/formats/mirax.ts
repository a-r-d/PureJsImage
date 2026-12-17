import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificResource,
} from '../reader.ts'
import { viewOf } from '../readers/microscopy-shared.ts'

interface RecordLocation {
  readonly offset: number
  readonly length: number
  readonly file: number
}

export interface MiraxPart {
  readonly order: number
  readonly x: number
  readonly y: number
  readonly sx: number
  readonly sy: number
}

interface Tile extends RecordLocation {
  readonly resource: ScientificResource
  readonly parts: readonly MiraxPart[]
}

const parseIni = (bytes: Uint8Array) => {
  let ini: string
  try {
    ini = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw invalidInput('Expected UTF-8 MIRAX Slidedat.ini')
  }
  const fields = new Map<string, string>()
  const lines = ini.split('\n', 32769)
  if (lines.length > 32768) throw limitExceeded('Too many MIRAX Slidedat.ini lines')
  const identifier = /^[a-zA-Z0-9_.-]{1,128}$/
  let group = ''
  for (const raw of lines) {
    const line = raw.trim()
    if (!line || line.startsWith(';')) continue
    if (line.startsWith('[') && line.endsWith(']')) {
      group = line.slice(1, -1)
      if (!identifier.test(group)) throw invalidInput('Invalid MIRAX Slidedat.ini section')
      continue
    }
    const equals = line.indexOf('=')
    if (equals < 1 || !group) throw invalidInput('Invalid MIRAX Slidedat.ini field')
    const name = line.slice(0, equals).trim()
    if (!identifier.test(name)) throw invalidInput('Invalid MIRAX Slidedat.ini key')
    const key = `${group}/${name}`
    if (fields.size >= 16384) throw limitExceeded('Too many MIRAX fields')
    if (fields.has(key)) throw invalidInput('Duplicate MIRAX Slidedat.ini field')
    fields.set(key, line.slice(equals + 1).trim())
  }
  const field = (key: string) => {
    const value = fields.get(key)
    if (!value) throw invalidInput(`Missing MIRAX ${key}`)
    return value
  }
  const number = (key: string) => {
    const text = field(key)
    if (!/^\d+(?:\.\d+)?$/.test(text) || !Number.isFinite(Number(text)))
      throw invalidInput(`Invalid MIRAX ${key}`)
    return Number(text)
  }
  const integer = (key: string, max: number, minimum = 1) => {
    const value = number(key)
    if (!Number.isSafeInteger(value) || value < minimum) throw invalidInput(`Invalid MIRAX ${key}`)
    if (value > max) throw limitExceeded(`MIRAX ${key} exceeds ${max}`)
    return value
  }
  const slideId = field('GENERAL/SLIDE_ID')
  if (!/^[A-Fa-f0-9]{32}$/.test(slideId)) throw invalidInput('Invalid MIRAX slide identifier')
  if (
    field('GENERAL/CURRENT_SLIDE_VERSION') !== '1.9' ||
    field('GENERAL/SLIDE_TYPE') !== 'SLIDE_TYPE_BRIGHTFIELD' ||
    field('HIERARCHICAL/INDEXFILE') !== 'Index.dat' ||
    field('HIERARCHICAL/HIER_0_NAME') !== 'Slide zoom level'
  )
    throw unsupportedOperation('Expected a MIRAX 1.9 brightfield slide with a zoom index')
  if ((fields.get('GENERAL/SLIDE_CREATION_FINISHED') ?? 'True') !== 'True')
    throw invalidInput('Incomplete MIRAX slide')
  const layer = fields.get('HIERARCHICAL/HIER_0_SECTION') ?? 'LAYER_0_SECTION'
  if ((fields.get(`${layer}/SQRT2_RESIZED`) ?? 'False') !== 'False')
    throw unsupportedOperation('MIRAX square-root resampling is unsupported')
  const levels = integer('HIERARCHICAL/HIER_0_COUNT', 32)
  const section = field('HIERARCHICAL/HIER_0_VAL_0_SECTION')
  if (!identifier.test(section)) throw invalidInput('Invalid MIRAX level section')
  const base = `${section}/`
  if (field(`${base}IMAGE_FORMAT`) !== 'JPEG')
    throw unsupportedOperation('MIRAX requires JPEG at level 0')
  const columns = integer('GENERAL/IMAGENUMBER_X', 262144)
  const rows = integer('GENERAL/IMAGENUMBER_Y', 262144)
  const divisions = integer('GENERAL/CameraImageDivisionsPerSide', 8)
  const concat = 2 ** integer(`${base}IMAGE_CONCAT_FACTOR`, 4, 0)
  const tileWidth = integer(`${base}DIGITIZER_WIDTH`, 1024)
  const tileHeight = integer(`${base}DIGITIZER_HEIGHT`, 1024)
  const parts = Math.max(1, concat / divisions)
  if (
    columns % divisions ||
    rows % divisions ||
    columns % concat ||
    rows % concat ||
    !Number.isInteger(parts) ||
    parts > 4 ||
    (concat < divisions && divisions % concat) ||
    tileWidth % parts ||
    tileHeight % parts
  )
    throw unsupportedOperation('MIRAX camera and JPEG grids must divide evenly')
  const cameraCount = (columns * rows) / (divisions * divisions)
  if (cameraCount > 262144) throw limitExceeded('Too many MIRAX camera positions')
  const axis = (id: 'X' | 'Y', cells: number, tile: number) => {
    const step = number(`${base}MICROMETER_PER_PIXEL_${id}`)
    const overlap = Math.ceil(number(`${base}OVERLAP_${id}`))
    if (step <= 0 || overlap >= tile * divisions)
      throw invalidInput('Invalid MIRAX calibration or camera overlap')
    // The nominal canvas uses the pre-concatenation grid. Individual fields
    // are positioned by the camera table, never by this nominal overlap.
    const length = Math.floor((cells * tile - (cells / divisions - 1) * overlap) / concat)
    return { length, step }
  }
  const nonhier = integer('HIERARCHICAL/NONHIER_COUNT', 64)
  let positionIndex: number | undefined
  let ordinal = 0
  for (let i = 0; i < nonhier; i++) {
    const prefix = `HIERARCHICAL/NONHIER_${i}_`
    const count = integer(`${prefix}COUNT`, 1024)
    if (field(`${prefix}NAME`) === 'VIMSLIDE_POSITION_BUFFER') {
      if (positionIndex !== undefined || count !== 1 || field(`${prefix}VAL_0`) !== 'default')
        throw unsupportedOperation('Expected a single default MIRAX position buffer')
      positionIndex = ordinal
    }
    ordinal += count
  }
  if (positionIndex === undefined)
    throw unsupportedOperation('MIRAX requires a VIMSLIDE_POSITION_BUFFER')
  const fileCount = integer('DATAFILE/FILE_COUNT', 256)
  const filenames = Array.from({ length: fileCount }, (_, i) => fields.get(`DATAFILE/FILE_${i}`))
  return {
    slideId,
    section,
    levels,
    positionIndex,
    columns,
    rows,
    divisions,
    concat,
    tileWidth,
    tileHeight,
    parts,
    cameraCount,
    x: axis('X', columns, tileWidth),
    y: axis('Y', rows, tileHeight),
    filenames,
  }
}

// Index.dat has separate hierarchical and non-hierarchical page trees.
// Only the first zoom level and the named position record are relevant.
const parseIndex = (bytes: Uint8Array, slide: ReturnType<typeof parseIni>) => {
  if (new TextDecoder().decode(bytes.subarray(0, 37)) !== `01.02${slide.slideId}`)
    throw invalidInput('MIRAX index version or slide identifier mismatch')
  const view = viewOf(bytes)
  const word = (at: number) => {
    if (at < 37 || at + 4 > bytes.length) throw invalidInput('MIRAX index pointer out of bounds')
    return view.getUint32(at, true)
  }
  const pages = new Set<number>()
  const records = function* (table: number, ordinal: number, stride: number) {
    const root = word(table)
    if (root < 45) throw invalidInput('Invalid MIRAX index root')
    let page = word(root + 4 * ordinal)
    if (word(page) !== 0) throw invalidInput('Invalid MIRAX initial index page')
    while (page) {
      if (pages.has(page)) throw invalidInput('Repeated MIRAX index page')
      if (pages.size >= 8192) throw limitExceeded('Too many MIRAX index pages')
      pages.add(page)
      const count = word(page)
      if (page + 8 + count * stride > bytes.length) throw invalidInput('Truncated MIRAX index page')
      for (let i = 0; i < count; i++) yield page + 8 + i * stride
      page = word(page + 4)
    }
  }
  const location = (at: number): RecordLocation => ({
    offset: word(at),
    length: word(at + 4),
    file: word(at + 8),
  })
  let positions: RecordLocation | undefined
  for (const at of records(41, slide.positionIndex, 20)) {
    if (positions || word(at) || word(at + 4)) throw invalidInput('Invalid MIRAX position index')
    positions = location(at + 8)
  }
  if (!positions || positions.length !== slide.cameraCount * 9)
    throw invalidInput('MIRAX position buffer does not match camera grid')
  const images = new Map<number, RecordLocation>()
  for (const at of records(37, 0, 16)) {
    const index = word(at)
    if (
      index >= slide.columns * slide.rows ||
      index % slide.concat ||
      Math.floor(index / slide.columns) % slide.concat ||
      images.has(index)
    )
      throw invalidInput('Invalid or duplicate MIRAX tile index')
    if (images.size >= 131072 || (images.size + 1) * slide.parts ** 2 > 262144)
      throw limitExceeded('Too many MIRAX tiles')
    const record = location(at + 4)
    if (record.length > 1024 * 1024) throw limitExceeded('MIRAX JPEG exceeds 1 MiB')
    images.set(index, record)
  }
  // Reject aliased records, including a JPEG that points into the camera table.
  const ranges = [positions, ...images.values()].sort(
    (a, b) => a.file - b.file || a.offset - b.offset,
  )
  let previous: RecordLocation | undefined
  for (const range of ranges) {
    if (previous?.file === range.file && previous.offset + previous.length > range.offset)
      throw invalidInput('Overlapping MIRAX data records')
    previous = range
  }
  return { positions, images }
}

const checkDataHeader = (header: Uint8Array, id: string, file: number) => {
  const serial = String(file).padStart(3, '0')
  // Saved slides may encode the two fixed-width ASCII fields as truncated
  // UTF-16LE. Only 16 characters of the slide identifier survive in that case.
  const text = new TextDecoder().decode(header)
  if (text === `01.01${id}${serial}`) return
  const wide = (value: string) => value.split('').join('\0').slice(0, value.length)
  if (text !== `01.01${wide(id)}${wide(serial)}`)
    throw invalidInput('MIRAX data header or slide identifier mismatch')
}

export const readMirax = async (context: Readonly<ScientificOpenContext>) => {
  const name = normalizeScientificRelativeName(context.primary.name)
  if (!/[^/]\.mrxs$/i.test(name)) throw invalidInput('Expected a named .mrxs slide')
  const directory = name.slice(0, -5)
  const resources = [context.primary]
  const companion = async (file: string) => {
    throwIfAborted(context.signal)
    const name = normalizeScientificRelativeName(`${directory}/${file}`)
    const resource = await context.companions?.resolve({ kind: 'relative-name', name }, context)
    if (!resource) throw invalidInput(`Missing MIRAX companion ${name}`)
    resources.push(resource)
    return resource
  }
  const ini = await companion('Slidedat.ini')
  if (ini.source.size > 1024 * 1024) throw limitExceeded('MIRAX Slidedat.ini exceeds 1 MiB')
  const slide = parseIni(await readExactly(ini.source, 0, ini.source.size, context))
  const index = await companion('Index.dat')
  if (index.source.size > 16 * 1024 * 1024) throw limitExceeded('MIRAX Index.dat exceeds 16 MiB')
  const { positions, images } = parseIndex(
    await readExactly(index.source, 0, index.source.size, context),
    slide,
  )
  const data = new Map<number, ScientificResource>()
  const files = new Set([positions.file])
  for (const image of images.values()) files.add(image.file)
  for (const file of files) {
    if (file >= slide.filenames.length) throw invalidInput('MIRAX data file index is out of range')
    const filename = `Data${String(file).padStart(4, '0')}.dat`
    if (slide.filenames[file] !== filename) throw invalidInput('Unexpected MIRAX data filename')
    const resource = await companion(filename)
    checkDataHeader(await readExactly(resource.source, 0, 40, context), slide.slideId, file)
    data.set(file, resource)
  }
  const sourceFor = ({ file, offset, length }: RecordLocation) => {
    const resource = data.get(file)
    if (!resource || offset < 296 || length < 4 || offset + length > resource.source.size)
      throw invalidInput('MIRAX data record out of bounds')
    return resource
  }
  const table = viewOf(
    await readExactly(sourceFor(positions).source, positions.offset, positions.length, context),
  )
  throwIfAborted(context.signal)
  for (let i = 0; i < table.byteLength; i += 9)
    if (table.getUint8(i) > 1) throw invalidInput('Invalid MIRAX camera flag')
  const { columns, divisions, concat, parts } = slide
  const partWidth = slide.tileWidth / parts
  const partHeight = slide.tileHeight / parts
  const tiles: Tile[] = []
  for (const [id, record] of images) {
    const resource = sourceFor(record)
    const col = id % columns
    const row = Math.floor(id / columns)
    const first = Math.floor(row / divisions) * (columns / divisions) + Math.floor(col / divisions)
    const fragments: MiraxPart[] = []
    // A JPEG may contain pieces of several cameras. Conversely, a single
    // camera may have multiple JPEGs placed relative to its measured origin.
    for (let j = 0; j < parts; j++)
      for (let i = 0; i < parts; i++) {
        const camera = first + j * (columns / divisions) + i
        const at = camera * 9
        if (!table.getUint8(at)) continue
        const x = table.getInt32(at + 1, true) + ((col % divisions) * slide.tileWidth) / concat
        const y = table.getInt32(at + 5, true) + ((row % divisions) * slide.tileHeight) / concat
        if (x >= slide.x.length || x + partWidth <= 0 || y >= slide.y.length || y + partHeight <= 0)
          continue
        // Resolve overlaps by row-major *fragment* order. A later tile
        // row in the left camera can cover the right camera's earlier row.
        const order = id + (j * columns + i) * divisions
        fragments.push({ order, x, y, sx: i * partWidth, sy: j * partHeight })
      }
    if (fragments.length) tiles.push({ ...record, resource, parts: fragments })
  }
  if (!tiles.length) throw invalidInput('No active MIRAX image tiles')
  return { grid: slide, tiles, partWidth, partHeight, resources, ini }
}
