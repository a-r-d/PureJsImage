// Node 24 after npm run build. Figures are generated from measurements and live FITS data.
import { readFile, writeFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import {
  type AstroFrame,
  astroPlane,
  createCelestialWcs,
  luptonRgb,
  reprojectSky,
} from 'purejsimage/scientific/astronomy'
import { openFits } from 'purejsimage/scientific/readers/fits'
import stack from './stack-results.json' with { type: 'json' }
import tiles from './tiles.json' with { type: 'json' }

const folder = 'benchmark/astronomy/'
const median = (values: number[]) => {
  const sorted = values.sort((a, b) => a - b)
  return (
    ((sorted[Math.floor((values.length - 1) / 2)] ?? 0) +
      (sorted[Math.floor(values.length / 2)] ?? 0)) /
    2
  )
}
const svg = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 980 616" width="980" height="616" font-family="system-ui, sans-serif" fill="#17333f"><title>Hubble FITS storage, region reads and mean stack memory</title><desc>Rice compression reduces file size and read count but increases window latency in memory. Mean stacking 1,152 MiB of generated exposures used 157.3 MiB peak process memory.</desc><rect width="980" height="616" fill="#faf9f5"/><path fill="#112b39" d="M0 0h980v82H0z"/><text x="34" y="34" fill="#9cd8cb" font-size="14">PUREJSIMAGE   /   ASTRONOMY   /   NODE 24.22.3</text><text x="34" y="65" fill="white" font-weight="650" font-size="24">Hubble M51 · F555W storage and window reads</text>`,
]
const label = (x: number, y: number, t: string, size = 16, anchor = 'start') =>
  svg.push(`<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${size}">${t}</text>`)
const bar = (x: number, y: number, size: number, color: string) =>
  svg.push(`<rect x="${x}" y="${y - 13}" width="${size}" height="14" rx="2" fill="${color}"/>`)
label(34, 116, 'Encoding')
label(202, 116, 'Whole file · KiB')
label(521, 116, 'Reads')
label(658, 116, 'Window · KiB')
label(943, 116, 'Time · ms', 16, 'end')
for (const [i, row] of tiles.measurements.entries()) {
  const t = row.timings[0]
  if (!t) throw new Error('Missing tile metrics')
  const y = 151 + 36 * i
  label(34, y, row.mode)
  bar(202, y, t.outputBytes / 2750, '#108478')
  label(487, y, (t.outputBytes / 1024).toFixed(1), 16, 'end')
  label(548, y, String(t.requests), 16, 'middle')
  bar(658, y, t.sourceBytes / 170, '#3558ad')
  label(834, y, (t.sourceBytes / 1024).toFixed(1), 16, 'end')
  label(943, y, median(row.timings.slice(1).map((t) => t.regionMs)).toFixed(2), 16, 'end')
}
label(
  34,
  337,
  '696 × 472 unsigned pixels. Window times are warm medians for a 48 × 48 region in memory.',
  15,
)
svg.push('<path stroke="#aac4c8" d="M34 360H945"/>')
label(34, 402, 'Mean stacking · generated Float32 exposures', 22)
label(34, 445, 'Frames')
label(240, 445, 'Total input · MiB')
label(621, 445, 'Peak process RSS · MiB')
for (const [i, t] of stack.tasks.filter((t) => t.method === 'mean').entries()) {
  const y = 482 + i * 38
  label(34, y, `${t.count} × ${t.side}²`)
  bar(240, y, t.bytes / (1024 ** 2 * 4.5), '#108478')
  label(575, y, (t.bytes / 1024 ** 2).toFixed(1), 16, 'end')
  bar(621, y, t.peakRssKiB / 720, '#3558ad')
  label(943, y, (t.peakRssKiB / 1024).toFixed(1), 16, 'end')
}
label(
  34,
  593,
  'Each run used a fresh process. Input bytes are cumulative. Timings vary with shared CPU load.',
  15,
)
await writeFile(`${folder}storage.svg`, `${svg.join('\n')}\n</svg>\n`)

async function observation(filter: string) {
  const input = await readFile(`docs-astro/public/fixtures/astronomy/m51-${filter}.fits`)
  const image = await (await openFits(input)).openImage(0)
  return { source: astroPlane(image), wcs: createCelestialWcs(image.hdu) }
}
const red = await observation('f814w'),
  green = await observation('f555w'),
  blue = await observation('f435w')
const { width, height } = green.source
const target = { width, height, wcs: green.wcs }
const g = await green.source.read({ x: 0, y: 0, width, height })
function balance(frame: AstroFrame) {
  const sorted = Float64Array.from(frame.data).filter(Number.isFinite).sort()
  const low = sorted[Math.floor(sorted.length * 0.01)] ?? 0
  const high = sorted[Math.floor(sorted.length * 0.99)] ?? 1
  return { ...frame, data: Float64Array.from(frame.data, (v) => (v - low) / (high - low)) }
}
const visible = balance(g)
const stretch = { stretch: 0.22, q: 6 }
const left = luptonRgb(visible, visible, visible, stretch)
const right = luptonRgb(
  balance(await reprojectSky(red, target)),
  visible,
  balance(await reprojectSky(blue, target)),
  stretch,
)
const combined = new Uint8Array(2 * width * height * 4)
for (let i = 0; i < height; i++) {
  const start = 4 * width * i,
    offset = 8 * width * (height - 1 - i)
  combined.set(left.subarray(start, start + 4 * width), offset)
  combined.set(right.subarray(start, start + 4 * width), offset + 4 * width)
}
await createImageLibrary([pngCodec])
  .fromRaw(combined, { width: width * 2, height, format: 'rgba8' })
  .png()
  .toFile(`${folder}m51.png`)
