// The first run spans 296 pixels. Rows 128 to 130 have two-byte numbers.
export function chartBytes(layout: 'pixel' | 'conic' | 'transverse', indexed = true) {
  const seven = layout !== 'conic'
  const bits = seven ? 7 : 3
  const lines = [
    '! Synthetic test chart',
    `VER/${seven ? '2.0' : '3.0'}`,
    'BSB/NA=Test,NU=1,RA=300,130,DU=100',
  ]
  if (layout === 'conic') {
    lines.push(
      'KNP/SC=10000,GD=,PR=LAMBERT CONFORMAL CONIC,PP=140',
      '    PI=0.0,SK=0.0,TA=90',
      'KNQ/PC=LE,P2=-25,P3=-35',
      'REF/1,1,1,-29,139',
      'REF/2,300,1,-29,141',
      'REF/3,300,130,-31,141',
      'REF/4,1,130,-31,139',
    )
  } else if (layout === 'transverse') {
    lines.push(
      'KNP/SC=10000,GD=WGS84,PR=TRANSVERSE MERCATOR,PP=18,UN=METERS',
      'KNQ/PC=TC,P1=18,P2=1,P3=0',
      'REF/1,1,1,59,18',
      'REF/2,300,1,59,18.01',
      'REF/3,1,130,58.99,18',
    )
  } else lines.push('KNP/SC=10000,GD=WGS84,PR=Mercator,PP=18')
  lines.push(`IFM/${bits}`, 'RGB/1,10,20,30', 'RGB/2,17,42,99', 'RGB/3,11,101,201', '')
  const data = [...new TextEncoder().encode(lines.join('\r\n')), 26, 0, bits]
  const offsets: number[] = []
  for (let i = 1; i <= 130; i++) {
    offsets.push(data.length)
    if (i >= 128) data.push(129)
    data.push(i & 127)
    const first = i % 2 ? 1 : 3
    if (seven) data.push(128 + first, 130, 39, 2, 2, 3, 1, 0)
    else data.push(130 + 16 * first, 39, 33, 48, 16, 0)
  }
  if (indexed) {
    offsets.push(data.length)
    for (const offset of offsets) data.push(0, 0, offset >> 8, offset & 255)
  }
  return Uint8Array.from(data)
}
