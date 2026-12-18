const text = (s: string) => new TextEncoder().encode(s)

// The 3 x 2 grids have distinct columns and rows so a flipped or transposed crop fails.
function surfer(binary7: boolean) {
  const bytes = new Uint8Array(binary7 ? 148 : 80)
  const v = new DataView(bytes.buffer)
  if (binary7) {
    bytes.set(text('DSRB'))
    v.setUint32(4, 4, true)
    v.setUint32(8, 1, true)
    bytes.set(text('GRID'), 12)
    v.setUint32(16, 72, true)
    v.setUint32(20, 2, true)
    v.setUint32(24, 3, true)
    for (const [i, n] of [10, 20, 2, 4, -6, 5, 0, 999].entries()) v.setFloat64(28 + 8 * i, n, true)
    bytes.set(text('DATA'), 92)
    v.setUint32(96, 48, true)
  } else {
    bytes.set(text('DSBB'))
    v.setUint16(4, 3, true)
    v.setUint16(6, 2, true)
    for (const [i, n] of [10, 14, 20, 24, -6, 5].entries()) v.setFloat64(8 + 8 * i, n, true)
  }
  for (const [i, n] of [4, 5, -6, 1, 2, 3].entries()) {
    if (binary7) v.setFloat64(100 + 8 * i, n, true)
    else v.setFloat32(56 + 4 * i, n, true)
  }
  return bytes
}

function terragen() {
  const bytes = new Uint8Array(66)
  const v = new DataView(bytes.buffer)
  bytes.set(text('TERRAGENTERRAIN SIZE'))
  v.setUint16(20, 2, true)
  bytes.set(text('SCAL'), 24)
  for (const [i, n] of [10, 20, 2].entries()) v.setFloat32(28 + i * 4, n, true)
  bytes.set(text('ALTW'), 40)
  v.setInt16(44, 256, true)
  v.setInt16(46, -3, true)
  for (const [i, n] of [7, 8, 9, 4, 5, -6, 1, 2, 3].entries()) v.setInt16(48 + i * 2, n, true)
  return bytes
}

function leveller() {
  const bytes = new Uint8Array(160)
  const v = new DataView(bytes.buffer)
  bytes.set(text('trrn\x06'))
  let pos = 5
  function tag(key: string, size: number) {
    v.setUint8(pos++, key.length)
    bytes.set(text(key), pos)
    pos += key.length
    v.setUint32(pos, size, true)
    pos += 4 + size
    return pos - size
  }
  for (const [key, value] of [
    ['hf_type', 1],
    ['hf_w', 3],
    ['hf_b', 2],
  ] as const)
    v.setUint32(tag(key, 4), value, true)
  v.setFloat64(tag('hf_worldspacing', 8), 4, true)
  const start = tag('hf_data', 24)
  for (const [i, n] of [1, 2, 3, 4, 5, -6].entries()) v.setFloat32(start + i * 4, n, true)
  return bytes.subarray(0, pos)
}

function dted() {
  // Only longitude profile 2 is present. Samples run from south to north.
  const bytes = new Uint8Array(3428 + 254)
  bytes.fill(32, 0, 3428)
  bytes.set(text('UHL10800000W0430000N03000300'))
  bytes.set(text('01210121'), 47)
  bytes.set(text('DSI'), 80)
  bytes.set(text('DTED0'), 139)
  bytes.set(text('WGS72'), 224)
  bytes.set(text('ACC'), 728)
  const v = new DataView(bytes.buffer, 3428)
  v.setUint8(0, 0xaa)
  v.setUint16(4, 2)
  v.setUint16(8 + 120 * 2, 0x8005)
  v.setUint16(8 + 119 * 2, 8)
  v.setUint32(
    250,
    bytes.subarray(3428, 3428 + 250).reduce((a, b) => a + b, 0),
  )
  return bytes
}

const jdem = text(
  '123456     19  19  19  3  2  0350000139000003600001420000'.padEnd(1011, ' ') +
    '123456001000100002000030\r\n1234560020004000050-0060\r\n',
)
const isg = text(
  'begin_of_head\nmodel type: gravimetric\nunits: meters\nreference: GRS80\n' +
    'lat min=35\nlat max=37\nlon min=120\nlon max=126\ndelta lat=1\ndelta lon=2\n' +
    'nrows=2\nncols=3\nnodata=-9999\nISG format=1.0\nend_of_head\n1 2 3\n4 5 -9999',
)
const grass = text('north: 36\nsouth: 30\neast: 7\nwest: -5\nrows: 2\ncols: 3\n1 2 3\n4 5 -6')
function gtx() {
  const bytes = new Uint8Array(40 + 24)
  const v = new DataView(bytes.buffer)
  for (const [i, n] of [39, -80, 1, 2].entries()) v.setFloat64(i * 8, n)
  v.setInt32(32, 2)
  v.setInt32(36, 3)
  for (const [i, n] of [4, 5, -6, -88.8888, 2, 3].entries()) v.setFloat32(40 + 4 * i, n)
  return bytes
}

function byn() {
  const bytes = new Uint8Array(80 + 12)
  const v = new DataView(bytes.buffer)
  for (const [i, n] of [39, 40, -80, -76].entries()) v.setInt32(i * 4, n * 3600, true)
  v.setInt16(16, 3600, true)
  v.setInt16(18, 7200, true)
  v.setInt16(22, 1, true)
  v.setFloat64(24, 100, true)
  v.setInt16(32, 2, true)
  v.setInt16(48, 1, true)
  for (const [i, n] of [32767, 2, 3, 4, 5, -6].entries()) v.setInt16(80 + 2 * i, n, true)
  return bytes
}

function ntv2(little: boolean) {
  const bytes = new Uint8Array(352 + 6 * 16 + 16)
  const v = new DataView(bytes.buffer)
  const labels = [
    'NUM_OREC',
    'NUM_SREC',
    'NUM_FILE',
    'GS_TYPE',
    'VERSION',
    'SYSTEM_F',
    'SYSTEM_T',
    'MAJOR_F',
    'MINOR_F',
    'MAJOR_T',
    'MINOR_T',
    'SUB_NAME',
    'PARENT',
    'CREATED',
    'UPDATED',
    'S_LAT',
    'N_LAT',
    'E_LONG',
    'W_LONG',
    'LAT_INC',
    'LONG_INC',
    'GS_COUNT',
  ]
  for (const [i, label] of labels.entries()) bytes.set(text(label.padEnd(8)), 16 * i)
  for (const [i, n] of [11, 11, 1].entries()) v.setInt32(i * 16 + 8, n, little)
  bytes.set(text('SECONDS '), 56)
  bytes.set(text('FROM    '), 88)
  bytes.set(text('TO      '), 104)
  bytes.set(text('ROOT    '), 184)
  bytes.set(text('NONE    '), 200)
  for (const [i, n] of [39, 40, 76, 80, 1, 2].entries())
    v.setFloat64(248 + i * 16, n * 3600, little)
  v.setInt32(344, 6, little)
  for (const [i, n] of [-6, 5, 4, 3, 2, 1].entries()) {
    for (let band = 0; band < 4; band++)
      v.setFloat32(352 + i * 16 + band * 4, n + band * 10, little)
  }
  bytes.set(text('END     '), 448)
  return bytes
}

const standard = [2, 3, 5, -6]
const bounds = [2, 0, 9, 0, -4, 26]
const step = 1 / 120

export const terrainExamples = [
  {
    id: 'gtx',
    name: 'offset.gtx',
    bytes: gtx(),
    transform: [2, 0, -80, 0, -1, 40],
    expected: standard,
  },
  {
    id: 'byn',
    name: 'nodes.byn',
    bytes: byn(),
    transform: [2, 0, -80, 0, -1, 40],
    expected: standard,
  },
  {
    id: 'ntv2',
    name: 'little.gsb',
    bytes: ntv2(true),
    transform: [2, 0, -80, 0, -1, 40],
    expected: standard,
  },
  {
    id: 'ntv2',
    name: 'big.gsb',
    bytes: ntv2(false),
    transform: [2, 0, -80, 0, -1, 40],
    expected: standard,
  },
  {
    id: 'surfer',
    name: 'text.grd',
    bytes: text('DSAA\n3 2\n10 14\n20 24\n-6 5\n4 5 -6\n1 2 3\n'),
    transform: bounds,
    expected: standard,
  },
  { id: 'surfer', name: 'binary.grd', bytes: surfer(false), transform: bounds, expected: standard },
  { id: 'surfer', name: 'v7.grd', bytes: surfer(true), transform: bounds, expected: standard },
  {
    id: 'grass-ascii',
    name: 'cell.asc',
    bytes: grass,
    transform: [4, 0, -5, 0, -3, 36],
    expected: standard,
  },
  {
    id: 'isg',
    name: 'geoid.isg',
    bytes: isg,
    transform: [2, 0, 120, 0, -1, 37],
    expected: [2, 3, 5, -9999],
  },
  {
    id: 'gxf',
    name: 'plain.gxf',
    bytes: text('#POIN\n3\n#ROWS\n2\n#GRID\n4 5 -6\n1 2 3\n'),
    transform: [1, 0, -0.5, 0, -1, 1.5],
    expected: standard,
  },
  // Two base-90 digits per token. Double quote repeats a pair, exclamation denotes dummy.
  {
    id: 'gxf',
    name: 'packed.gxf',
    bytes: text(
      '#POINTS\n3\n#ROWS\n2\n#SENSE\n1\n#TRANSFORM\n0.5, -1\n#GTYPE\n2\n#GRID\n""%(\n&%\n!!%&%\'',
    ),
    transform: [1, 0, -0.5, 0, -1, 1.5],
    expected: [-0.5, 0, 44, 44],
  },
  {
    id: 'leveller',
    name: 'height.ter',
    bytes: leveller(),
    transform: [4, 0, -2, 0, 4, 0],
    expected: standard,
  },
  {
    id: 'terragen',
    name: 'square.ter',
    bytes: terragen(),
    transform: [10, 0, 5, 0, 20, 10],
    expected: standard,
  },
  {
    id: 'jdem',
    name: 'mesh.mem',
    bytes: jdem,
    transform: [1, 0, 139, 0, -0.5, 36],
    expected: standard,
  },
  {
    id: 'dted',
    name: 'sparse.dt0',
    bytes: dted(),
    transform: [step, 0, -80, 0, -step, 44],
    expected: [-32767, -5, -32767, 8],
  },
]
