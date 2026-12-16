// Keep the Rec. 709 numerator exact for byte samples. Rounding each weighted
// term in floating point can move an exact half step below a threshold.
export const rec709Luma = (red: number, green: number, blue: number): number =>
  (2126 * red + 7152 * green + 722 * blue) / 10000
