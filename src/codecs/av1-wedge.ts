// AV1 section 10 wedge index CDFs, for the nine sizes with Wedge_Bits > 0
// (8x8 through 32x32, then 8x32 and 32x8).
export const wedgeIndexDefaults = [
  [
    2438, 4440, 6599, 8663, 11005, 12874, 15751, 18094, 20359, 22362, 24127, 25702, 27752, 29450,
    31171, 32768, 0,
  ],
  [
    806, 3266, 6005, 6738, 7218, 7367, 7771, 14588, 16323, 17367, 18452, 19422, 22839, 26127, 29629,
    32768, 0,
  ],
  [
    2779, 3738, 4683, 7213, 7775, 8017, 8655, 14357, 17939, 21332, 24520, 27470, 29456, 30529,
    31656, 32768, 0,
  ],
  [
    1684, 3625, 5675, 7108, 9302, 11274, 14429, 17144, 19163, 20961, 22884, 24471, 26719, 28714,
    30877, 32768, 0,
  ],
  [
    1142, 3491, 6277, 7314, 8089, 8355, 9023, 13624, 15369, 16730, 18114, 19313, 22521, 26012,
    29550, 32768, 0,
  ],
  [
    2742, 4195, 5727, 8035, 8980, 9336, 10146, 14124, 17270, 20533, 23434, 25972, 27944, 29570,
    31416, 32768, 0,
  ],
  [
    1727, 3948, 6101, 7796, 9841, 12344, 15766, 18944, 20638, 22038, 23963, 25311, 26988, 28766,
    31012, 32768, 0,
  ],
  [
    154, 987, 1925, 2051, 2088, 2111, 2151, 23033, 23703, 24284, 24985, 25684, 27259, 28883, 30911,
    32768, 0,
  ],
  [
    1135, 1322, 1493, 2635, 2696, 2737, 2770, 21016, 22935, 25057, 27251, 29173, 30089, 30960,
    31933, 32768, 0,
  ],
]

// Section 7.11.3.11. Use the six non-constant transition samples
// for a vertical edge and eight samples for each oblique row parity.
const vertical = Uint8Array.of(2, 7, 21, 43, 57, 62)
const even = Uint8Array.of(1, 4, 11, 27, 46, 58, 62, 63)
const odd = Uint8Array.of(1, 2, 6, 18, 37, 53, 60, 63)

const sample = (direction: number, x: number, y: number) => {
  if (direction < 2) {
    const pos = (direction ? x : y) - 29
    return pos < 0 ? 0 : (vertical[pos] ?? 64)
  }
  const transpose = direction === 2 || direction === 5
  const row = transpose ? x : y
  const col = transpose ? y : x
  const reflected = direction >= 4
  const pos = (reflected ? 63 - col : col) - 44 + ((row + 1) >> 1)
  const value = pos < 0 ? 0 : ((row & 1 ? odd : even)[pos] ?? 64)
  return reflected ? 64 - value : value
}

// Only codebook indices 4..7 depend on the block's aspect ratio.
const square = Uint8Array.of(0, 4, 2, 0, 4, 6, 1, 2, 4, 1, 6, 4)
const tall = Uint8Array.of(0, 4, 2, 0, 4, 4, 0, 4, 6, 1, 4, 4)
const wide = Uint8Array.of(1, 2, 4, 1, 4, 4, 1, 6, 4, 0, 4, 4)
const oblique = Uint8Array.from([
  2, 4, 4, 3, 4, 4, 4, 4, 4, 5, 4, 4, 2, 4, 2, 2, 4, 6, 5, 4, 2, 5, 4, 6, 3, 2, 4, 3, 6, 4, 4, 2, 4,
  4, 6, 4,
])

// Compute just the selected window instead of retaining the complete
// signed mask table for every possible block shape and direction.
export const fillAv1Wedge = (
  mask: Uint8Array,
  width: number,
  height: number,
  index: number,
  sign: number,
) => {
  const axial = index >= 4 && index < 8
  const codebook = axial ? (width === height ? square : width < height ? tall : wide) : oblique
  const start = 3 * (index < 4 ? index : index - 4)
  const direction = codebook[start] ?? 0
  const x = 32 - (((codebook[start + 1] ?? 0) * width) >> 3)
  const y = 32 - (((codebook[start + 2] ?? 0) * height) >> 3)
  const count = width + height - 1
  let sum = count >> 1
  for (let i = 0; i < width; i++) sum += sample(direction, x + i, y)
  for (let i = 1; i < height; i++) sum += sample(direction, x, y + i)
  const flip = Number(sum < 32 * count) !== sign
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const value = sample(direction, x + col, y + row)
      mask[row * 128 + col] = flip ? 64 - value : value
    }
  }
}
