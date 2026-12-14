import { rasterBlockToNumericTile } from 'purejsimage/scientific'
import { openFits } from 'purejsimage/scientific/readers/fits'

const input = document.createElement('input')
input.type = 'file'
const output = document.createElement('output')
document.body.append(input, output)

input.addEventListener('change', async () => {
  const selected = input.files?.[0]
  if (!selected) return
  input.disabled = true
  try {
    const file = await openFits(selected)
    const hdu = file.hdus.find((h) => h.canOpenScientificRaster && h.dimensions.length >= 2)
    if (!hdu) throw new Error('No supported image found')
    const indices = hdu.dimensions.slice(2).map(() => 0)
    const image = await file.openImageSlice(hdu.index, indices)
    const x = Math.floor(image.sizeX / 2)
    const y = Math.floor(image.sizeY / 2)
    for await (const block of image.readPlane({ x, y, width: 1, height: 1, z: 0, t: 0 })) {
      const tile = rasterBlockToNumericTile(block)
      output.value = `Pixel (${x}, ${y}) = ${tile.data[0]}`
      tile.release()
    }
  } catch (error) {
    output.value = error instanceof Error ? error.message : 'Could not read this file'
  } finally {
    input.disabled = false
  }
})
