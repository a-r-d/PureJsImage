let offsets: Uint8Array | undefined

export const getPaethOffsets = (): Uint8Array => {
  if (offsets) return offsets
  // The residual is reduced modulo 256, so one byte holds any Paeth offset.
  // Index by the two neighbor differences, each in [-255, 255].
  const paethOffsets = new Uint8Array(512 * 511)
  const aboveOffsets = Uint8Array.from({ length: 511 }, (_, index) => index - 255)
  for (let left = -255; left <= 255; left += 1) {
    const origin = (left + 255) * 512 + 255
    paethOffsets.set(aboveOffsets, origin - 255)
    // Relative to a zero corner, Paeth compares |above|, |left| and |left + above|.
    // Corner wins strictly between -2*left and -left/2. Left wins from -left/2
    // through left, including ties. Elsewhere the predictor is above.
    const middle = Math.trunc(-left / 2)
    const other = -2 * left
    const cornerStart = Math.max(-255, Math.min(other, middle) + 1)
    const cornerEnd = Math.min(256, Math.max(other, middle))
    paethOffsets.fill(0, origin + cornerStart, origin + cornerEnd)
    paethOffsets.fill(left, origin + Math.min(middle, left), origin + Math.max(middle, left) + 1)
  }

  offsets = paethOffsets
  return offsets
}

export const paethByte = (table: Uint8Array, left: number, above: number, corner: number): number =>
  corner + (table[((left - corner + 255) << 9) + above - corner + 255] ?? 0)
