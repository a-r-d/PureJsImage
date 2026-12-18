import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import { gridView } from './terrain-grid.ts'

// The row number and continued run lengths use most-significant group first.
// The first run byte reserves the high payload bits for a one-based color.
function scan(
  bytes: Uint8Array,
  start: number,
  row: number,
  width: number,
  bits: number,
  colors: number,
  out?: Uint8Array,
) {
  let pos = start
  function next() {
    const b = bytes[pos++]
    if (b === undefined) throw invalidInput('Truncated BSB row')
    return b
  }
  function extended(first: number, mask: number) {
    let v = first & mask,
      groups = 1
    for (let part = first; part & 128; ) {
      if (++groups > 4) throw invalidInput('Excessive BSB row field')
      part = next()
      v = v * 128 + (part & 127)
    }
    return v
  }
  if (extended(next(), 127) !== row + 1) throw invalidInput('Unexpected BSB row number')
  const shift = 7 - bits,
    mask = (1 << shift) - 1
  let x = 0
  while (true) {
    const first = next()
    if (!first) break
    const color = (first & 127) >> shift
    const end = x + extended(first, mask) + 1
    if (!color || color > colors || end > width)
      throw invalidInput('Invalid BSB run or palette index')
    out?.fill(color - 1, x, end)
    x = end
  }
  if (x !== width) throw invalidInput('Incomplete BSB scanline')
  return pos
}

export async function chartRows(
  source: ImageSource,
  start: number,
  width: number,
  height: number,
  bits: number,
  colors: number,
  options: AbortOptions,
) {
  const tail = source.size - 4 * (height + 1)
  const indexed =
    tail >= start &&
    gridView(await readExactly(source, source.size - 4, 4, options)).getUint32(0) === tail
  const offsets = new Uint32Array(height + 1)
  if (indexed) {
    const table = gridView(await readExactly(source, tail, (height + 1) * 4, options))
    const first = table.getUint32(0)
    if (first < start || first - start > 16 || first > tail)
      throw invalidInput('Invalid BSB raster start')
    if (
      first > start &&
      (await readExactly(source, start, first - start, options)).some((b) => b !== 32)
    )
      throw invalidInput('Unexpected BSB raster padding')
    for (let i = 0; i <= height; i++) {
      const offset = table.getUint32(i * 4)
      const size = offset - (offsets[i - 1] ?? 0)
      if (offset > tail || (i > 0 && (size < 3 || size > 4 * width + 4)))
        throw invalidInput('Invalid BSB line directory')
      offsets[i] = offset
    }
  } else {
    // The index is optional. Scan a bounded encoded stream once, retaining
    // only offsets so later crops read their individual rows.
    if (source.size - start > 8388608) throw limitExceeded('Unindexed BSB raster exceeds 8 MiB')
    const bytes = await readExactly(source, start, source.size - start, options)
    let pos = 0
    for (let i = 0; i < height; i++) {
      throwIfAborted(options.signal)
      offsets[i] = start + pos
      pos = scan(bytes, pos, i, width, bits, colors)
    }
    if (pos !== bytes.length) throw invalidInput('Unexpected bytes after BSB rows')
    offsets[height] = source.size
  }
  return {
    indexed,
    async readTile(i: number, w: number, _h: number, request: AbortOptions) {
      const offset = offsets[i],
        end = offsets[i + 1]
      if (offset === undefined || end === undefined || width !== w)
        throw invalidInput('Invalid BSB row')
      const data = await readExactly(source, offset, end - offset, request)
      throwIfAborted(request.signal)
      const out = new Uint8Array(w)
      if (scan(data, 0, i, w, bits, colors, out) !== data.length)
        throw invalidInput('BSB row disagrees with directory')
      return out
    },
  }
}
