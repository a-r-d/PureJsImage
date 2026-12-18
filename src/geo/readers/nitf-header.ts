import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { ScientificOpenContext } from '../../scientific/reader.ts'
import { readExactly } from '../../source.ts'
import type { GeoAffineTransform } from '../contracts.ts'
import { ascii } from './terrain-grid.ts'

export const nitfSignature = 'NITF02.10'

function fields(text: string, offset: number) {
  const take = (length: number) => {
    if (offset + length > text.length) throw invalidInput('Truncated NITF header field')
    const part = text.slice(offset, offset + length)
    offset += length
    return part
  }
  const integer = (length: number) => {
    const field = take(length)
    if (!/^\d+$/u.test(field)) throw invalidInput('Invalid NITF decimal field')
    return Number(field)
  }
  const finish = () => {
    // User-defined and extended headers use byte counts including any overflow reference.
    for (let i = 0; i < 2; i++) {
      const n = integer(5)
      if (n > 0 && n < 3) throw invalidInput('Invalid NITF extension length')
      take(n)
    }
    if (!/^ *$/u.test(text.slice(offset))) throw invalidInput('Unexpected NITF header tail')
  }
  return { take, integer, finish }
}

function geographic(nodes: string, width: number, height: number): GeoAffineTransform | undefined {
  const f = fields(nodes, 0)
  function angle(lat: boolean) {
    const degrees = f.integer(lat ? 2 : 3),
      minutes = f.integer(2),
      seconds = f.integer(2),
      hemisphere = f.take(1)
    const arc = degrees * 3600 + minutes * 60 + seconds
    if (
      !(lat ? 'NS' : 'EW').includes(hemisphere) ||
      minutes > 59 ||
      seconds > 59 ||
      arc > (lat ? 90 : 180) * 3600
    )
      throw invalidInput('Invalid NITF geographic coordinates')
    return 'SW'.includes(hemisphere) ? -arc : arc
  }
  const pair = () => ({ y: angle(true), x: angle(false) })
  const nw = pair(),
    ne = pair(),
    se = pair(),
    sw = pair()
  if ([ne, se, sw].every((p) => p.x === nw.x && p.y === nw.y)) return undefined
  if (
    width === 1 ||
    height === 1 ||
    nw.x !== sw.x ||
    ne.x !== se.x ||
    nw.y !== ne.y ||
    sw.y !== se.y ||
    ne.x <= nw.x ||
    nw.y <= sw.y
  )
    throw unsupportedOperation('Expected north-up NITF geographic pixel centers')
  const dx = (ne.x - nw.x) / 3600 / (width - 1),
    dy = (nw.y - sw.y) / 3600 / (height - 1)
  return [dx, 0, nw.x / 3600 - dx / 2, 0, -dy, nw.y / 3600 + dy / 2]
}

function parseImage(text: string, start: number, size: number) {
  if (!text.startsWith('IM') || text[290] !== '0')
    throw unsupportedOperation('Expected an unencrypted NITF image')
  const f = fields(text, 333)
  const height = f.integer(8),
    width = f.integer(8),
    type = f.take(3).trim(),
    rep = f.take(8).trim(),
    category = f.take(8).trim(),
    bits = f.integer(2)
  f.take(1)
  const coords = f.take(1)
  if (coords !== ' ' && coords !== 'G')
    throw unsupportedOperation('Unsupported NITF coordinate encoding')
  const transform = coords === 'G' ? geographic(f.take(60), width, height) : undefined
  f.take(80 * f.integer(1))
  const compression = f.take(2)
  if (!['NC', 'C3', 'C8'].includes(compression))
    throw unsupportedOperation('Unsupported NITF compression')
  if (compression !== 'NC') f.take(4)
  const count = f.integer(1) || f.integer(5)
  if (!count || count > 3) throw unsupportedOperation('Expected one to three NITF bands')
  const labels = [],
    subtypes = []
  for (let i = 0; i < count; i++) {
    labels.push(f.take(2).trim())
    subtypes.push(f.take(6).trim())
    if (f.take(1) !== 'N') throw unsupportedOperation('NITF band filters are unsupported')
    f.take(3)
    if (f.integer(1)) throw unsupportedOperation('NITF lookup tables are unsupported')
  }
  if (f.take(1) !== '0') throw unsupportedOperation('NITF sync codes are unsupported')
  const mode = f.take(1)
  const cols = f.integer(4),
    rows = f.integer(4)
  const tw = f.integer(4) || width,
    th = f.integer(4) || height
  const depth = f.integer(2)
  f.take(20)
  f.finish()
  if (!width || !height || Math.ceil(width / tw) !== cols || Math.ceil(height / th) !== rows)
    throw invalidInput('Invalid NITF block geometry')
  const blocks = rows * cols
  if (blocks > 1048576 || tw * th > 1048576)
    throw limitExceeded('Excessive NITF block size or count')
  const rgb = rep === 'RGB' && count === 3 && labels.join(',') === 'R,G,B'
  const gray = rep === 'MONO' && count === 1
  const iq =
    type === 'R' &&
    rep === 'NODISPLY' &&
    category === 'SAR' &&
    count === 2 &&
    subtypes.join(',') === 'I,Q'
  if (
    depth !== bits ||
    (mode !== 'B' && mode !== 'P') ||
    !(iq
      ? bits === 32 && mode === 'P' && !transform && blocks === 1 && tw === width && th === height
      : type === 'INT' && bits === 8 && (rgb || gray))
  )
    throw unsupportedOperation('Unsupported NITF sample layout')
  if (compression === 'NC') {
    if (size !== blocks * tw * th * count * (bits / 8))
      throw invalidInput('Incorrect NITF block extent')
  } else if (!gray || blocks !== 1 || tw !== width || th !== height || size > 8388608)
    throw unsupportedOperation('Expected one bounded grayscale NITF codestream')
  return { width, height, tw, th, start, size, mode, compression, transform, rgb, iq }
}

export async function nitfImages(context: ScientificOpenContext) {
  const { source } = context.primary
  const read = async (offset: number, n: number) =>
    ascii(await readExactly(source, offset, n, context))
  const head = await read(0, 363)
  if (!head.startsWith(nitfSignature) || head[296] !== '0')
    throw unsupportedOperation('Expected unencrypted NITF 2.1')
  const prefix = fields(head, 342)
  const size = prefix.integer(12),
    header = prefix.integer(6),
    count = prefix.integer(3)
  if (size !== source.size || header < 363 || header > size)
    throw invalidInput('Invalid NITF file extent')
  if (!count || count > 64) throw unsupportedOperation('Expected one to 64 NITF images')
  const directory = fields(await read(363, header - 363), 0)
  let p = header
  const segments = []
  for (let i = 0; i < count; i++) {
    const length = directory.integer(6),
      bytes = directory.integer(10)
    if (length < 439 || !bytes || p + length + bytes > size)
      throw invalidInput('Invalid NITF image segment extent')
    segments.push({ offset: p, length, bytes })
    p += length + bytes
  }
  // Graphics, reserved, text, data extensions and reserved extensions.
  for (const [sub, body] of [
    [4, 6],
    [0, 0],
    [4, 5],
    [4, 9],
    [4, 7],
  ] as const) {
    const n = directory.integer(3)
    if (n && !sub) throw unsupportedOperation('Unexpected NITF reserved segments')
    for (let i = 0; i < n; i++) p += directory.integer(sub) + directory.integer(body)
  }
  directory.finish()
  if (p !== size) throw invalidInput('NITF segment lengths do not cover the file')
  const images = []
  for (const { offset, length, bytes } of segments)
    images.push(parseImage(await read(offset, length), offset + length, bytes))
  return images
}
