// Use the same pixels for the build-time images and the browser's independent Canvas test.
export const width = 32
export const height = 24

export function landscape() {
  const sky = [127, 158, 255, 255]
  const sun = [255, 211, 98, 255]
  const snow = [255, 247, 229, 255]
  const ridge = [85, 66, 184, 255]
  const hill = [42, 35, 105, 255]
  const lake = [61, 210, 202, 255]
  const pixels = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let color = sky
      if ((x - 6) ** 2 + (y - 6) ** 2 < 13) color = sun
      if (y >= 4 + Math.abs(x - 21)) color = y < 9 ? snow : ridge
      if (y >= 11 + Math.abs(x - 9) / 2) color = hill
      if (y >= 18) color = lake
      if ((y === 20 && x >= 4 && x < 13) || (y === 22 && x >= 17 && x < 25)) color = snow
      pixels.set(color, (y * width + x) * 4)
    }
  }
  return pixels
}
