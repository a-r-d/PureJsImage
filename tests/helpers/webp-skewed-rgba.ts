// Most pixels follow a gradient with low noise. Occasional large jumps
// push the unbounded Huffman codes past VP8L's 15-bit limit.
export const skewedWebpRgba = () => {
  const width = 256
  const height = 192
  const data = new Uint8Array(width * height * 4)
  let state = 0x12345678
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
      const mask = state >>> 24 === 0 ? 255 : 15
      const offset = (y * width + x) * 4
      data[offset] = x + (state & mask)
      data[offset + 1] = y + ((state >>> 8) & mask)
      data[offset + 2] = x + y + ((state >>> 16) & mask)
      data[offset + 3] = x
    }
  }
  return { data, width, height }
}
