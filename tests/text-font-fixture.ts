// A small original font for Node and browser tests. One em is 16 design units.
const words = (...values: number[]): number[] => values.flatMap((v) => [(v >>> 8) & 255, v & 255])
const longs = (...values: number[]): number[] => values.flatMap((v) => words(v >>> 16, v))
const wordAt = (a: number[], at: number, value: number) => {
  a.splice(at, 2, ...words(value))
}

type Point = readonly [number, number, boolean?]
function simple(...contours: Point[][]): number[] {
  const points = contours.flat()
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1])
  let end = -1
  const data = words(
    contours.length,
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs),
    Math.max(...ys),
    ...contours.map((c) => {
      end += c.length
      return end
    }),
    0,
  )
  data.push(...points.map((p) => (p[2] === false ? 0 : 1)))
  for (const coords of [xs, ys]) {
    let prev = 0
    for (const n of coords) {
      data.push(...words(n - prev))
      prev = n
    }
  }
  return data
}

export function textFontFixture(
  options: {
    cff?: CffFixtureOptions
    cmap?: 4 | 12
    longLoca?: boolean
    gpos?: number[]
    compactSquare?: boolean
    square?: Point[][]
    composite?: number[]
  } = {},
): Uint8Array<ArrayBuffer> {
  const glyphs = [
    simple([
      [0, 0],
      [0, 2],
      [2, 2],
      [2, 0],
    ]), // missing glyph
    [], // space
    options.compactSquare
      ? [...words(1, 0, 0, 8, 8, 4, 0), 0x39, 1, 0x35, 0x33, 0x15, 8, 8, 8]
      : simple(
          ...(options.square ?? [
            [
              [0, 0],
              [0, 8],
              [8, 8],
              [8, 0],
            ],
          ]),
        ), // A is a square
    simple([
      [0, 0],
      [0, 8],
      [8, 0],
    ]), // B has a diagonal edge
    options.composite ?? [
      ...words(-1, 0, 0, 12, 8),
      ...words(35, 2, 0, 0),
      ...words(11, 2, 8, 0, 8192),
    ], // C: square + half-scale square
    simple(
      [
        [0, 0],
        [0, 8],
        [8, 8],
        [8, 0],
      ],
      [
        [2, 2],
        [6, 2],
        [6, 6],
        [2, 6],
      ],
    ), // D has a hole
    simple([
      [0, 0],
      [4, 8, false],
      [8, 0],
    ]), // E is a quadratic arch
    simple(
      [
        [0, 0],
        [0, 8],
        [6, 8],
        [6, 0],
      ],
      [
        [2, 0],
        [2, 8],
        [8, 8],
        [8, 0],
      ],
    ), // F: overlapping contours
  ]
  const glyf: number[] = [],
    offsets: number[] = []
  for (const glyph of glyphs) {
    offsets.push(glyf.length)
    glyf.push(...glyph)
    if (glyf.length & 1) glyf.push(0)
  }
  offsets.push(glyf.length)
  const cmap =
    options.cmap === 4
      ? [
          ...words(0, 1, 3, 1),
          ...longs(12),
          ...words(4, 42, 0, 6, 4, 1, 2, 32, 70, 65535, 0, 32, 65, 65535, 0, -63, 1, 6, 0, 0, 1),
        ]
      : [
          ...words(0, 1, 3, 10),
          ...longs(12),
          ...words(12, 0),
          ...longs(52, 0, 3, 32, 32, 1, 65, 70, 2, 0x1f600, 0x1f600, 4),
        ]
  const head = [
    ...longs(0x10000, 0x10000, 0, 0x5f0f3cf5),
    ...words(0, 16),
    ...Array<number>(16).fill(0),
    ...words(0, 0, 12, 8, 0, 8, 2, options.longLoca ? 1 : 0, 0),
  ]
  const os2 = Array<number>(96).fill(0)
  wordAt(os2, 0, 4)
  wordAt(os2, 4, 400)
  wordAt(os2, 6, 5)
  wordAt(os2, 62, 128)
  wordAt(os2, 68, 12)
  wordAt(os2, 70, -4)
  wordAt(os2, 72, 2)
  wordAt(os2, 74, 12)
  wordAt(os2, 76, 4)
  const tables: Record<string, number[]> = {
    head,
    glyf,
    cmap,
    'OS/2': os2,
    hhea: [...longs(0x10000), ...words(14, -2, 0, 14, 0, 0, 12, 1, 0, 0, 0, 0, 0, 0, 0, 8)],
    hmtx: words(4, 0, 4, 0, 10, 0, 10, 0, 14, 0, 10, 0, 10, 0, 10, 0),
    maxp: [...longs(0x10000), ...words(8, 8, 2, 8, 2, 1, 0, 0, 0, 0, 0, 0, 2, 1)],
    loca: options.longLoca ? longs(...offsets) : words(...offsets.map((n) => n / 2)),
    kern: words(0, 1, 0, 20, 1, 1, 6, 0, 0, 2, 3, -2),
    name: [...words(0, 1, 18, 3, 1, 0x409, 1, 8, 0), ...words(84, 101, 115, 116)],
    post: [...longs(0x30000), ...Array<number>(28).fill(0)],
    ...(options.gpos && { GPOS: options.gpos }),
  }
  if (options.cff) {
    delete tables.glyf
    delete tables.loca
    tables.maxp = [...longs(0x5000), ...words(8)]
    tables['CFF '] = cffFixture(options.cff)
  }
  const entries = Object.entries(tables).sort(([a], [b]) => (a < b ? -1 : 1))
  const count = entries.length
  const power = Math.floor(Math.log2(count))
  const bytes = new Uint8Array(
    12 + count * 16 + entries.reduce((sum, [, data]) => sum + Math.ceil(data.length / 4) * 4, 0),
  )
  const view = new DataView(bytes.buffer)
  const checksum = (at: number, length: number) => {
    let sum = 0
    for (let i = 0; i < length; i += 4) sum = (sum + view.getUint32(at + i)) >>> 0
    return sum
  }
  bytes.set([
    ...longs(options.cff ? 0x4f54544f : 0x10000),
    ...words(count, 16 * 2 ** power, power, 16 * (count - 2 ** power)),
  ])
  let offset = 12 + count * 16,
    entry = 12,
    headAt = 0
  for (const [tag, data] of entries) {
    if (tag === 'head') headAt = offset
    bytes.set(data, offset)
    bytes.set(
      [
        ...Array.from(tag, (c) => c.charCodeAt(0)),
        ...longs(checksum(offset, data.length), offset, data.length),
      ],
      entry,
    )
    entry += 16
    offset += Math.ceil(data.length / 4) * 4
  }
  view.setUint32(headAt + 8, 0xb1b0afba - checksum(0, bytes.length))
  return bytes
}

export function tableOffset(font: Uint8Array, tag: string): number {
  const v = new DataView(font.buffer, font.byteOffset, font.byteLength)
  for (let i = 0; i < v.getUint16(4); i++) {
    const at = 12 + i * 16
    if (String.fromCharCode(...font.subarray(at, at + 4)) === tag) return v.getUint32(at + 8)
  }
  throw new Error(`Fixture lacks ${tag}`)
}

/** A default Latin kern feature, with A/B given a -4 xAdvance adjustment. */
export function pairPositioningFixture(format: 1 | 2, extended = false): number[] {
  const scriptList = [...words(1), ...longs(0x6c61746e), ...words(8, 4, 0, 0, 65535, 1, 0)]
  const featureList = [...words(1), ...longs(0x6b65726e), ...words(8, 0, 1, 0)]
  const pair =
    format === 1
      ? words(1, 18, 4, 0, 1, 12, 1, 3, -4, 1, 1, 2)
      : words(2, 24, 4, 0, 30, 40, 2, 2, 0, 0, 0, -4, 1, 1, 2, 2, 1, 2, 2, 1, 1, 3, 1, 1)
  const lookupList = [
    ...words(1, 4, extended ? 9 : 2, 0, 1, 8),
    ...(extended ? [...words(1, 2), ...longs(8)] : []),
    ...pair,
  ]
  return [
    ...longs(0x10000),
    ...words(10, 10 + scriptList.length, 10 + scriptList.length + featureList.length),
    ...scriptList,
    ...featureList,
    ...lookupList,
  ]
}

export function attachedComposite(): number[] {
  // Attach the second square's upper-left point to the first square's upper-right point.
  // The first component supplies the composite's advance (10 instead of 14).
  return [...words(-1, 0, 0, 16, 8), ...words(35 | 512, 2, 0, 0), ...words(1, 2, 2, 1)]
}

interface CffFixtureOptions {
  cid?: 0 | 3
  fdSelection?: number[]
  charstring?: number[]
  localSubrs?: number[][]
}

function cffIndex(objects: number[][]): number[] {
  if (!objects.length) return [0, 0]
  const offsets = [1]
  let end = 1
  for (const obj of objects) {
    end += obj.length
    offsets.push(end)
  }
  return [...words(objects.length), 2, ...words(...offsets), ...objects.flat()]
}

function cffFixture(options: CffFixtureOptions): number[] {
  const small = (...n: number[]) => n.map((v) => v + 139)
  const offset = (n: number) => [29, ...longs(n)]
  // Coordinates use the same 16-unit em as the TrueType fixture.
  const unit = [30, 0x0a, 0x06, 0x25, 0xff] // 0.0625
  const matrix = [...unit, 139, 139, ...unit, 139, 139, 12, 7]
  const cid = options.cid !== undefined
  const ros = cid ? [...small(0, 1, 0), 12, 30] : []
  const header = [1, 0, 4, 2, ...cffIndex([[84, 101, 115, 116]])]
  const priv = [...offset(6), 19] // relative offset of local Subrs INDEX
  const privatePair = (at: number) => [...small(priv.length), ...offset(at), 18]
  const top = (chars: number, charset: number, p: number, fdArray: number, select: number) =>
    cffIndex([
      [
        ...ros,
        ...matrix,
        ...offset(charset),
        15,
        ...offset(chars),
        17,
        ...(cid ? [...offset(fdArray), 12, 36, ...offset(select), 12, 37] : privatePair(p)),
      ],
    ])
  // One global subroutine calls whichever local subroutine belongs to the glyph.
  const globals = cffIndex([[32, 10, 11]])
  const strings = cffIndex([])
  const charset = [0, ...words(1, 34, 125, 36, 37, 38, 39)] // GID 2=A, GID 3=acute
  const square = (size: number) => [...small(0, size, size, 0, 0, -size), 5, 11]
  const locals = cffIndex(options.localSubrs ?? [square(8)])
  const smallLocals = cffIndex([square(4)])
  const hintedSquare = [
    ...small(10, 0, 2),
    1, // explicit width, one horizontal stem
    ...small(0, 2),
    19,
    0xc0, // implied vertical stem and a mask byte
    20,
    0x40,
    ...small(0, 0),
    21,
    32,
    29,
    14,
  ]
  const arch = [...small(0, 0), 21, ...small(0, 8, 8, 0, 0, -8), 8, 14]
  const accented = [...small(2, 8, 65), 247, 86, 14] // 194 = acute in StandardEncoding
  const chars = cffIndex([
    [14],
    [14],
    options.charstring ?? hintedSquare,
    [...small(0, 0), 21, ...small(0, 2, 2, 0, 0, -2), 5, 14],
    cid ? hintedSquare : accented,
    hintedSquare,
    arch,
    [14],
  ])
  const select =
    options.fdSelection ??
    (options.cid === 0
      ? [0, 0, 0, 0, 0, 1, 1, 1, 1]
      : [3, ...words(2, 0), 0, ...words(4), 1, ...words(8)])
  const fdArray = (p: number, q: number) => cffIndex([privatePair(p), privatePair(q)])
  const base = header.length + top(0, 0, 0, 0, 0).length + strings.length + globals.length
  const charsAt = base + charset.length
  const fdAt = charsAt + chars.length
  const selectAt = fdAt + (cid ? fdArray(0, 0).length : 0)
  const privAt = selectAt + (cid ? select.length : 0)
  return [
    ...header,
    ...top(charsAt, base, privAt, fdAt, selectAt),
    ...strings,
    ...globals,
    ...charset,
    ...chars,
    ...(cid ? [...fdArray(privAt, privAt + priv.length + locals.length), ...select] : []),
    ...priv,
    ...locals,
    ...(cid ? [...priv, ...smallLocals] : []),
  ]
}

/** Package the original test SFNT, using the platform zlib encoder as a test oracle. */
export async function woffFixture(
  sfnt: Uint8Array<ArrayBuffer>,
  compress = true,
): Promise<Uint8Array<ArrayBuffer>> {
  const source = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength)
  const count = source.getUint16(4)
  const directory = new Uint8Array(44 + 20 * count)
  const header = new DataView(directory.buffer)
  header.setUint32(0, 0x774f4646)
  header.setUint32(4, source.getUint32(0))
  header.setUint16(12, count)
  header.setUint32(16, sfnt.length)
  header.setUint16(20, 1)
  const blocks: Uint8Array[] = []
  let offset = directory.length
  for (let i = 0; i < count; i++) {
    const table = 12 + 16 * i,
      entry = 44 + 20 * i
    const pos = source.getUint32(table + 8),
      length = source.getUint32(table + 12)
    const original = sfnt.subarray(pos, pos + length)
    let bytes = original
    if (compress) {
      const stream = new Blob([original]).stream().pipeThrough(new CompressionStream('deflate'))
      const zipped = new Uint8Array(await new Response(stream).arrayBuffer())
      if (zipped.length < original.length) bytes = zipped
    }
    header.setUint32(entry, source.getUint32(table))
    header.setUint32(entry + 4, offset)
    header.setUint32(entry + 8, bytes.length)
    header.setUint32(entry + 12, length)
    header.setUint32(entry + 16, source.getUint32(table + 4))
    const block = new Uint8Array(Math.ceil(bytes.length / 4) * 4)
    block.set(bytes)
    blocks.push(block)
    offset += block.length
  }
  header.setUint32(8, offset)
  const file = new Uint8Array(offset)
  file.set(directory)
  offset = directory.length
  for (const block of blocks) {
    file.set(block, offset)
    offset += block.length
  }
  return file
}
