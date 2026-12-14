/** Expand a binary16 bit pattern, including subnormals, signed zeros and non-finite values. */
export const halfFloat = (bits: number): number => {
  const sign = (bits & 0x8000) === 0 ? 1 : -1
  const exponent = (bits >>> 10) & 0x1f
  const fraction = bits & 0x03ff
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024)
  if (exponent === 0x1f) return fraction === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN
  // Normal exponents are 1..30, so the shift stays positive before applying the bias.
  return sign * (1 << exponent) * 2 ** -15 * (1 + fraction / 1024)
}
