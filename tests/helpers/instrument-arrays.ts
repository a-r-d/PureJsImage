import { createNetCdfClassicFixture } from './netcdf-classic-fixture.ts'

const text = (s: string) => new TextEncoder().encode(s)
function fixture(size: number, header = '') {
  const bytes = new Uint8Array(size)
  bytes.set(text(header))
  return { bytes, v: new DataView(bytes.buffer) }
}
export function jobinYvonFixture() {
  const xml = text(
    '<LSX_Data><LSX_Tree><LSX><F ID="0x6D707974">Spectr</F><F ID="0x7C696E75">nm</F><F ID="0x7D6CD4DB" Size="3">512 505 500</F></LSX></LSX_Tree><LSX_Matrix Format="6" Size="3"><LSX_Row Index="0" Size="3">3 5 9</LSX_Row></LSX_Matrix></LSX_Data>',
  )
  return xml
}

export function trivistaFixture() {
  const bytes = text(
    '<XmlMain><Documents><Document DocType="Spectra"><xDim Length="3"><Calibration Unit="Nanometer" ValueArray="3|400|407|410"/></xDim><yDim Length="1"/><zDim Length="2"/><Data><Frame xDim="3" yDim="1" TimeStamp="0">1;2;3</Frame><Frame xDim="3" yDim="1" TimeStamp="1000">4;5;6</Frame></Data></Document></Documents></XmlMain>',
  )
  return bytes
}

export function spxFixture() {
  const xml =
    '<TRTSpectrum><Class Type="TRTSpectrum"><CalibAbs>-0.25</CalibAbs><CalibLin>0.01</CalibLin><ChannelCount>3</ChannelCount><Channels>0,4294967297,15</Channels></Class></TRTSpectrum>'
  return xml
}

export function semperFixture() {
  const { bytes, v } = fixture(48)
  v.setUint32(0, 12, true)
  v.setUint32(16, 12, true)
  ;[3, 2, 1, 1, 1, 20000].forEach((n, i) => {
    v.setUint16(4 + i * 2, n, true)
  })
  for (const pos of [20, 30, 34, 44]) v.setUint32(pos, 6, true)
  ;[-2, 0, 300, 5, 7, 255].forEach((n, i) => {
    v.setInt16(24 + i * 2 + (i >= 3 ? 8 : 0), n, true)
  })
  return bytes
}

export function tvipsFixture() {
  const { bytes, v } = fixture(304)
  ;[256, 2, 3, 2, 16].forEach((n, i) => {
    v.setUint32(4 * i, n, true)
  })
  v.setUint32(48, 12, true)
  v.setUint16(280, 99, true)
  v.setUint16(302, 1025, true)
  return bytes
}

export function geDetectorFixture() {
  const { bytes, v } = fixture(44, 'ADEPT\0')
  v.setUint32(12, 30, true)
  v.setUint32(18, 2, true)
  ;[1, 3, 2, 16].forEach((n, i) => {
    v.setUint16(22 + 2 * i, n, true)
  })
  v.setUint16(38, 65530, true)
  return bytes
}

export function hamamatsuImgFixture() {
  const { bytes, v } = fixture(216, 'IM')
  v.setUint16(2, 128, true)
  v.setUint16(4, 3, true)
  v.setUint16(6, 2, true)
  v.setUint16(12, 3, true)
  bytes.set(text('ScalingXScalingFile="Other",ScalingYScalingFile="Focus mode"'), 64)
  v.setUint32(212, 4000000000, true)
  return bytes
}

export function kcdFixture() {
  const { bytes, v } = fixture(
    4124,
    'No1 \nX dimension = 3\nY dimension = 2\nNumber of readouts = 2\nData type = u16\n',
  )
  v.setUint16(4104, 65535, true)
  v.setUint16(4116, 2, true)
  return bytes
}

export function fit2dFixture(little = true) {
  const { bytes, v } = fixture(2048, '\\$FFF_START:00000000')
  bytes.set(text(`\\$BIG_ENDIAN:00000000s${little ? '00000005FALSE' : '00000004TRUE'}`), 512)
  bytes.set(text('\\data_array:00000001ar00000020000000020000000300000002'), 1024)
  v.setFloat32(1540, -1.25, little)
  return bytes
}

export function fit2dMaskFixture() {
  const { bytes, v } = fixture(1032, 'M\0\0\0A\0\0\0S\0\0\0K\0\0\0')
  v.setUint32(16, 3, true)
  v.setUint32(20, 2, true)
  bytes.set([253, 255, 255, 255, 2], 1024)
  return bytes
}

export function mpaFixture() {
  const header = 'ctm=1\nmpafmt=asc\n[MAP0]\nxdim=3\nrange=6\n[CDAT0,6]\n'
  return header
}

export function minc1Fixture() {
  const names = ['zspace', 'yspace', 'xspace']
  const { bytes } = createNetCdfClassicFixture({
    version: 1,
    dimensions: names.map((name) => ({ name, length: 2 })),
    variables: [
      {
        name: 'image',
        dimensions: names,
        type: 'byte',
        values: [0, 1, 2, 3, 4, 5, -1, -128],
        attributes: [
          { name: 'signtype', type: 'char', values: 'unsigned' },
          { name: 'varid', type: 'char', values: 'MINC standard variable' },
          { name: 'dimorder', type: 'char', values: names.join(',') },
        ],
      },
    ],
  })
  if (!bytes) throw Error('Missing NetCDF fixture')
  return bytes
}

export function grib1Fixture() {
  const { bytes, v } = fixture(92, 'GRIB')
  bytes[6] = 92
  bytes[7] = 1
  bytes[10] = 28
  bytes[15] = 192
  bytes[35] = 1
  bytes[38] = 32
  bytes[43] = 3
  bytes[45] = 2
  bytes[52] = 128
  bytes[60] = 1
  bytes[62] = 2
  bytes[63] = 64
  bytes[70] = 7
  bytes[71] = 2
  bytes[74] = 0xbc
  bytes[77] = 13
  bytes[78] = 1
  bytes[80] = 1
  v.setUint32(81, 0x41100000)
  bytes[85] = 3
  v.setUint16(86, 0b0010100111001010)
  bytes.set(text('7777'), 88)
  return bytes
}

export function al3dFixture() {
  const { bytes, v } = fixture(536, 'AliconaImaging\0\r\n')
  const tags = {
    Version: '1',
    TagCount: '5',
    DepthImageOffset: '512',
    Cols: '2',
    Rows: '3',
    PixelSizeXMeter: '0.00001',
    PixelSizeYMeter: '0.00002',
  }
  Object.entries(tags).forEach(([key, value], i) => {
    bytes.set(text(key), 17 + i * 52)
    bytes.set(text(value), 37 + i * 52)
  })
  v.setFloat32(524, -0.25, true)
  return bytes
}

export function bcrfFixture() {
  const { bytes, v } = fixture(4120)
  const header =
    'fileformat = bcrf_unicode\nheadersize = 2048\nintelmode = 1\nxpixels = 3\nypixels = 2\nxlength = 15\nylength = 20\nxunit = nm\nyunit = nm\nzunit = um\nbit2nm = 1\n'
  Array.from(header).forEach((c, i) => {
    v.setUint16(2 * i, c.charCodeAt(0), true)
  })
  v.setFloat32(4100, 1.25, true)
  return bytes
}

export function frtFixture() {
  const { bytes, v } = fixture(94, 'FRTM_GLIDERV1.00')
  let pos = 18
  function block(id: number, size: number) {
    v.setUint16(pos, id, true)
    v.setUint32(pos + 2, size, true)
    pos += 6 + size
    return pos - size
  }
  const shape = block(102, 12)
  ;[3, 2, 16].forEach((value, i) => {
    v.setUint32(shape + i * 4, value, true)
  })
  const pitch = block(103, 16)
  v.setFloat64(pitch, 30, true)
  v.setFloat64(pitch + 8, 40, true)
  const scale = block(108, 12)
  v.setUint32(scale, 5, true)
  v.setFloat64(scale + 4, 0.25, true)
  const data = block(11, 12)
  v.setUint16(data + 4, 10, true)
  v.setUint16(data + 8, 20, true)
  return bytes
}

export function mdtFixture() {
  const { bytes, v } = fixture(152)
  bytes.set([1, 176, 147, 255])
  v.setUint32(33, 119, true)
  v.setUint16(53, 77, true)
  for (const at of [59, 69]) {
    v.setFloat32(at, 2, true)
    v.setInt16(at + 4, -2, true)
  }
  v.setFloat32(75, 500, true)
  v.setFloat32(79, 250, true)
  v.setInt16(83, -1, true)
  v.setUint16(134, 3, true)
  v.setUint16(136, 2, true)
  v.setInt16(146, -3, true)
  return bytes
}

export function miFixture() {
  const header =
    'fileType Image\nxPixels 3\nyPixels 2\nxLength 1e-6\nyLength 2e-6\nscanUp TRUE\nbufferLabel Topography\nbufferUnit um\nbufferRange 20\ndata BINARY_32\n'
  const { bytes, v } = fixture(header.length + 24, header)
  v.setInt32(header.length + 16, -1073741824, true)
  return bytes
}

export function opdFixture() {
  const { bytes, v } = fixture(164)
  bytes.set(text('Directory'), 2)
  v.setUint32(20, 120, true)
  ;['Pixel_size', 'Aspect', 'Wavelength', 'Raw'].forEach((name, i) => {
    bytes.set(text(name), 26 + i * 24)
    v.setUint32(44 + i * 24, i === 3 ? 30 : 4, true)
  })
  ;[1, 2, 500000].forEach((n, i) => {
    v.setFloat32(122 + 4 * i, n, true)
  })
  ;[3, 2, 4].forEach((n, i) => {
    v.setUint16(134 + 2 * i, n, true)
  })
  for (let i = 0; i < 6; i++) v.setFloat32(140 + i * 4, i, true)
  return bytes
}

export function opdxFixture() {
  const word = (n: number) => [n & 255, (n >>> 8) & 255, 0, 0]
  const name = (s: string) => [...word(s.length), ...text(s)]
  const field = (key: string, type: number, payload: number[], format?: string) => [
    ...name(key),
    type,
    ...(format ? name(format) : []),
    1,
    payload.length,
    ...payload,
  ]
  const end = [0, 0, 0, 0, 127, 255, 255]
  const double = (n: number) => {
    const { bytes, v } = fixture(8)
    v.setFloat64(0, n, true)
    return [...bytes]
  }
  const data = [
    ...field('DataKind', 18, [...text('Height')]),
    ...name('NumPoints'),
    11,
    ...word(3),
    ...word(0),
    ...field('DataScale', 19, [...double(500), ...name('Nanometer')]),
    ...field(
      'Array',
      64,
      [13, ...word(8), ...double(-1), ...double(0), ...double(5)],
      'double * __ptr64',
    ),
    ...end,
  ]
  const bytes = Uint8Array.from([
    ...text('VCA DATA\x01\0\0U'),
    ...field('1D_Data', 125, [...field('Raw', 70, data), ...end]),
  ])
  return bytes
}

export function pluFixture() {
  const { bytes, v } = fixture(532, 'Mon Jun 10 10:12:23 2024')
  for (const i of [388, 500]) v.setUint32(i, 2, true)
  for (const i of [392, 504, 428]) v.setUint32(i, 3, true)
  for (const i of [404, 408]) v.setFloat32(i, 1, true)
  v.setFloat32(524, -7.25, true)
  return bytes
}

export function vkFixture() {
  const { bytes, v } = fixture(1080, 'VK4_')
  v.setUint32(12, 80, true)
  v.setUint32(36, 260, true)
  ;[2, 4, 8, 3, 2, 32, 0, 24].forEach((n, i) => {
    v.setUint32(248 + 4 * i, n, true)
  })
  v.setUint32(1056, 0x40000000, true)
  return bytes
}

export function sdfFixture() {
  const { bytes, v } = fixture(129, 'bISO-1.0')
  v.setUint16(42, 3, true)
  v.setUint16(44, 2, true)
  bytes[79] = 7
  ;[1e-6, 2e-6, 0.5e-6].forEach((n, i) => {
    v.setFloat64(46 + i * 8, n, true)
  })
  for (let i = 0; i < 6; i++) v.setFloat64(81 + i * 8, i * 2 - 1, true)
  return bytes
}
