import type { OmeZarrStackPlan } from '../../../../src/scientific/ome-zarr/index.ts'
import type { StackPreview } from './conversion-model.ts'

const stops = [
  [67, 50, 147],
  [50, 99, 182],
  [7, 152, 150],
  [139, 214, 112],
  [255, 229, 128],
]
const colors = new Uint8ClampedArray(256 * 4)
for (let i = 0; i < 256; i++) {
  const position = (i * (stops.length - 1)) / 255
  const index = Math.floor(position)
  for (let k = 0; k < 3; k++) {
    const a = stops[index]?.[k] ?? 0
    const b = stops[index + 1]?.[k] ?? a
    colors[4 * i + k] = a + (b - a) * (position - index)
  }
  colors[4 * i + 3] = 255
}

export const lengthUnit = (key: string) => {
  switch (key) {
    case 'nanometer':
      return 'nm'
    case 'micrometer':
      return 'µm'
    case 'millimeter':
      return 'mm'
    case 'centimeter':
      return 'cm'
    case 'meter':
      return 'm'
    case 'angstrom':
      return 'Å'
    default:
      return key
  }
}

function plotValue(n: number) {
  if (!Number.isFinite(n)) return 'n/a'
  const magnitude = Math.abs(n)
  return magnitude && (magnitude < 0.001 || magnitude >= 10000)
    ? n.toExponential(3)
    : String(+n.toPrecision(5))
}

export function drawPlane(canvas: HTMLCanvasElement, plane: StackPreview, plan: OmeZarrStackPlan) {
  const { values, width, height } = plane
  let min = Infinity
  let max = -Infinity
  for (const value of values) {
    if (!Number.isFinite(value)) continue
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  const pixels = new ImageData(width, height)
  const data = pixels.data
  for (let i = 0; i < values.length; i++) {
    const value = values[i] ?? Number.NaN
    if (!Number.isFinite(value)) continue
    const color = max > min ? Math.round(255 * ((value - min) / (max - min))) : 128
    data[4 * i] = colors[color * 4] ?? 0
    data[4 * i + 1] = colors[color * 4 + 1] ?? 0
    data[4 * i + 2] = colors[color * 4 + 2] ?? 0
    data[4 * i + 3] = 255
  }
  const source = document.createElement('canvas')
  source.width = width
  source.height = height
  const raw = source.getContext('2d')
  const plot = canvas.getContext('2d')
  if (!raw || !plot) throw new Error('A 2D canvas is required for the preview.')
  raw.putImageData(pixels, 0, 0)
  canvas.width = Math.max(540, Math.round(canvas.clientWidth * 2))
  canvas.height = Math.round(canvas.width / 1.85)
  const w = canvas.width / 2
  const h = canvas.height / 2
  const small = width <= 4 && height <= 4
  const margin = small ? 44 : 84
  const room = w - margin - 7
  const chartHeight = h - 39
  // Keep the cells legible in the example. Elsewhere use square sample pixels.
  const chartWidth = small ? room : Math.min(room, chartHeight * (width / height))
  const left = margin + (room - chartWidth) / 2
  const heightUsed = small ? chartHeight : chartWidth * (height / width)
  const top = 9 + (chartHeight - heightUsed) / 2
  plot.scale(2, 2)
  plot.imageSmoothingEnabled = false
  plot.drawImage(source, left, top, chartWidth, heightUsed)
  plot.textAlign = 'center'
  plot.textBaseline = 'middle'
  if (small) {
    plot.font = `600 ${Math.min(19, Math.max(12, Math.floor(w / 23)))}px monospace`
    const cellWidth = chartWidth / width
    const cellHeight = heightUsed / height
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = y * width + x
        const value = values[index] ?? Number.NaN
        plot.fillStyle = (data[4 * index + 1] ?? 0) > 142 ? '#081029' : '#ffffff'
        plot.fillText(
          plotValue(value),
          left + (x + 0.5) * cellWidth,
          top + (y + 0.5) * cellHeight,
          cellWidth - 6,
        )
        plot.strokeStyle = '#141629'
        plot.strokeRect(left + x * cellWidth, top + y * cellHeight, cellWidth, cellHeight)
      }
    }
  }
  plot.fillStyle = '#e4eaf7'
  plot.font = '12px monospace'
  for (let i = 0; i < (small ? width : Math.min(2, width)); i++) {
    const x = small ? i : i * (width - 1)
    const label = plotValue(plan.translation[3] + x * plan.scale[3])
    plot.textAlign = small ? 'center' : i === 0 ? 'left' : 'right'
    const line = small || chartWidth > 150
    const xPos = line ? left + ((x + 0.5) * chartWidth) / width : margin + i * room
    plot.fillText(label, xPos, h - 14, room / (small ? width : 2))
  }
  plot.textAlign = 'right'
  for (let i = 0; i < (small ? height : Math.min(2, height)); i++) {
    const y = small ? i : i * (height - 1)
    const label = plotValue(plan.translation[2] + y * plan.scale[2])
    const pos = top + ((y + 0.5) * heightUsed) / height
    const yPos = heightUsed < 36 ? pos + (i === 0 ? -9 : 9) : pos
    plot.fillText(label, left - 9, Math.min(h - 38, Math.max(24, yPos)), left - 10)
  }
  plot.fillStyle = '#8bd8eb'
  plot.fillText('X →', left - 8, h - 14)
  plot.textAlign = 'left'
  plot.fillText('Y ↓', 6, 8)
  canvas.setAttribute(
    'aria-label',
    `Source XY plane, ${width} columns by ${height} rows. ${small ? Array.from(values).join(', ') : `Values from ${plotValue(min)} to ${plotValue(max)}.`}`,
  )
  return { min: plotValue(min), max: plotValue(max) }
}
