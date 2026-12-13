// FITS Checksum Proposal, §§2–3 and Appendix A. Each input is a whole
// number of FITS records. End-around carry gives one's complement addition.
export const fitsChecksum = (bytes: Uint8Array, initial = 0): number => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let sum = initial
  for (let i = 0; i < bytes.length; i += 4) {
    sum += view.getUint32(i)
    if (sum > 0xffff_ffff) sum -= 0xffff_ffff
  }
  return sum
}

const punctuation = (byte: number): boolean => (byte > 57 && byte < 65) || (byte > 90 && byte < 97)

export const encodeFitsChecksum = (sum: number): string => {
  const result = new Uint8Array(16)
  for (let column = 0; column < 4; column++) {
    const octet = (~sum >>> (24 - 8 * column)) & 255
    const base = 48 + (octet >>> 2)
    // Split each octet into four parts. Redistribute within pairs to
    // avoid punctuation. Rotate one place for the quote in column 11.
    for (const next of [0, 8]) {
      let first = base + (next === 0 ? octet % 4 : 0)
      let second = base
      while (punctuation(first) || punctuation(second)) {
        first++
        second--
      }
      result[column + next + 1] = first
      result[(column + next + 5) % 16] = second
    }
  }
  return String.fromCharCode(...result)
}
