import { invalidInput } from '../errors.ts'

// Expand the four bits of each nibble into the low bits of four byte lanes.
const spreadBits = Uint32Array.from(
  { length: 16 },
  (_, i) => (i & 1) | ((i & 2) << 7) | ((i & 4) << 14) | ((i & 8) << 21),
)

/** Invert complete bit planes directly into an existing output block. */
export const bitUnshuffle = (
  encoded: Uint8Array,
  elementBytes: number,
  output: Uint8Array,
  offset: number,
  label: string,
): void => {
  if (encoded.byteLength % elementBytes !== 0) {
    throw invalidInput(`${label} bitshuffled payload is not aligned to the element size`)
  }
  const elements = encoded.byteLength / elementBytes
  if (elements % 8 !== 0) {
    throw invalidInput(`${label} bitshuffled payload must contain a multiple of 8 elements`)
  }
  const rowBytes = elements / 8
  if (offset < 0 || offset + encoded.byteLength > output.byteLength) {
    throw invalidInput(`${label} bitshuffled payload exceeds the output block`)
  }
  for (let group = 0; group < rowBytes; group += 1) {
    const outputGroup = offset + group * 8 * elementBytes
    for (let byte = 0; byte < elementBytes; byte += 1) {
      const row = byte * 8 * rowBytes + group
      // Transpose an 8 x 8 bit tile into two words of four output bytes each.
      let lo = 0
      let hi = 0
      for (let bit = 0; bit < 8; bit++) {
        const packed = encoded[row + bit * rowBytes] ?? 0
        lo |= (spreadBits[packed & 15] ?? 0) << bit
        hi |= (spreadBits[packed >>> 4] ?? 0) << bit
      }
      const base = outputGroup + byte
      for (let i = 0; i < 4; i++) {
        output[base + i * elementBytes] = lo >>> (i * 8)
        output[base + (i + 4) * elementBytes] = hi >>> (i * 8)
      }
    }
  }
}
