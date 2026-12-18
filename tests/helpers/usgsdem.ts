// USGS type A and B records for a 5 by 5 point grid. The posts in a
// profile run from south to north. Their start and count vary by column.
function fixed(values: number[], width = 6) {
  return values.map((n) => String(n).padStart(width)).join('')
}
function reals(values: number[], width = 24) {
  return values
    .map((n) =>
      n
        .toExponential(width === 24 ? 15 : 6)
        .replace(
          /e([+-])(\d+)$/u,
          (_, sign: string, exp: string) => `D${sign}${exp.padStart(2, '0')}`,
        )
        .padStart(width),
    )
    .join('')
}
export function demHeader(width = 5, separator = '\n', phase = 0) {
  const east = 502000.25 + (width - 1) * 12.5
  const south = 4099980 + phase,
    north = 4100100 + phase
  const header =
    'TEST GRID'.padEnd(144) +
    fixed([1, 1, 1, 11]) +
    reals(Array(15).fill(0)) +
    fixed([2, 2, 4]) +
    reals([502000.25, south, 502000.25, north, east, north, east, south, -8, 123, 0]) +
    fixed([0]) +
    reals([12.5, 30, 1], 12) +
    fixed([1, width])
  return `${header.padEnd(886)} 0 1 1`.padEnd(1024) + separator
}
export function demProfile(
  column: number,
  index: number,
  values: number[],
  separator = '\n',
  phase = 0,
) {
  const header =
    fixed([1, column + 1, values.length, 1]) +
    reals([
      502000.25 + column * 12.5,
      4099980 + phase + 30 * index,
      0,
      Math.min(...values),
      Math.max(...values),
    ])
  return (header + fixed(values)).padEnd(1024) + separator
}
export function demBytes(separator = '\n', phase = 0) {
  const columns: [number, number[]][] = [
    [0, [16, 23, -2, 8, 7]],
    [1, [8, 9, 10]],
    [0, [-8, 0]],
    [4, [34]],
    [2, [123, -32767, 77]],
  ]
  return new TextEncoder().encode(
    demHeader(columns.length, separator, phase) +
      columns.map(([index, values], x) => demProfile(x, index, values, separator, phase)).join(''),
  )
}
