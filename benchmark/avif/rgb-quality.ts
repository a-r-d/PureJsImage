/** Non-overlapping 8x8 windows on BT.709 luma, including partial edge windows. */
export const rgbQuality = (source: Uint8Array, decoded: Uint8Array, w: number, h: number) => {
  if (source.length !== w * h * 3 || decoded.length !== source.length)
    throw new Error('Invalid RGB raster')
  let squaredError = 0,
    ssim = 0,
    windows = 0
  for (let y = 0; y < h; y += 8)
    for (let x = 0; x < w; x += 8) {
      let sx = 0,
        sy = 0,
        sxx = 0,
        syy = 0,
        sxy = 0,
        count = 0
      for (let j = y; j < Math.min(y + 8, h); j++)
        for (let i = x; i < Math.min(x + 8, w); i++) {
          const offset = (j * w + i) * 3
          let a = 0,
            b = 0
          for (let c = 0; c < 3; c++) {
            const ref = source[offset + c] ?? 0,
              actual = decoded[offset + c] ?? 0
            squaredError += (ref - actual) ** 2
            const weight = c === 0 ? 0.2126 : c === 1 ? 0.7152 : 0.0722
            a += weight * ref
            b += weight * actual
          }
          sx += a
          sy += b
          sxx += a * a
          syy += b * b
          sxy += a * b
          count++
        }
      const mx = sx / count,
        my = sy / count
      const c1 = 6.5025,
        c2 = 58.5225
      ssim +=
        ((2 * mx * my + c1) * (2 * (sxy / count - mx * my) + c2)) /
        ((mx * mx + my * my + c1) * (sxx / count - mx * mx + syy / count - my * my + c2))
      windows++
    }
  return { psnr: 10 * Math.log10((255 ** 2 * source.length) / squaredError), ssim: ssim / windows }
}
