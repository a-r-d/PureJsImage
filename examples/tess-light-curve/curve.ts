import type { FitsTableRow } from 'purejsimage/scientific/readers/fits'

function median(values: number[]) {
  values.sort((a, b) => a - b)
  const middle = Math.floor(values.length / 2)
  const high = values[middle]
  if (high === undefined) throw new Error('No measurements in this interval')
  return values.length % 2 ? high : ((values[middle - 1] ?? high) + high) / 2
}

// Huang et al., Table 1. TIME is measured in days relative to BJD 2457000.
const epoch = 1325.504
const period = 6.2679

export function fold(rows: readonly FitsTableRow[]) {
  const clean = []
  for (const [time, flux, quality] of rows) {
    if (typeof time !== 'number' || !Number.isFinite(time)) continue
    if (typeof flux !== 'number' || !Number.isFinite(flux) || quality !== 0) continue
    const days = time - epoch
    const hours = 24 * (days - Math.round(days / period) * period)
    clean.push({ hours, flux })
  }
  const baseline = median(clean.map((p) => p.flux))
  const points = clean
    .filter((p) => Math.abs(p.hours) <= 6)
    .map((p) => ({ hours: p.hours, ppm: (p.flux / baseline - 1) * 1e6 }))
  const center = median(points.filter((p) => Math.abs(p.hours) < 1).map((p) => p.ppm))
  return { usable: clean.length, points, center: Math.round(center) }
}

export function plot({ points, center }: ReturnType<typeof fold>) {
  const x = (hours: number) => (420 + 56 * hours).toFixed(1)
  const y = (ppm: number) => (210 - 0.2 * ppm).toFixed(1)
  const bins = Array.from({ length: 72 }, (): number[] => [])
  let dots = ''
  for (const { hours, ppm } of points) {
    const index = Math.min(71, Math.floor((hours + 6) * 6))
    bins[index]?.push(ppm)
    if (Math.abs(ppm) <= 750) dots += `M${x(hours)} ${y(ppm)}h.1`
  }

  let line = ''
  let command = 'M'
  for (const [i, bin] of bins.entries()) {
    if (!bin.length) {
      command = 'M'
      continue
    }
    line += `${command}${x(-6 + (i + 0.5) / 6)} ${y(median(bin))}`
    command = 'L'
  }
  const grid = [-600, -300, 0, 300, 600]
    .map(
      (ppm) =>
        `<path d="M84 ${y(ppm)}H756" stroke="${ppm ? '#253859' : '#496082'}"/>
    <text x="72" y="${y(ppm)}" dy="6" text-anchor="end">${ppm}</text>`,
    )
    .join('\n')
  const ticks = [-6, -3, 0, 3, 6]
    .map((hour) => `<text x="${x(hour)}" y="385">${hour}</text>`)
    .join('\n')

  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="440" viewBox="0 0 800 440">
  <title>Pi Mensae c transit, TESS Sector 1</title>
  <desc>Median brightness within one hour of the predicted transit is ${center} parts per million relative to the series median.</desc>
  <rect width="800" height="440" rx="18" fill="#091321"/>
  <g font-family="system-ui, sans-serif" fill="#c7d7eb" font-size="18" text-anchor="middle">
    <text x="24" y="37" text-anchor="start">Brightness (ppm)</text>
    <circle cx="434" cy="31" r="4" fill="#85c5ff"/>
    <text x="447" y="37" text-anchor="start">TESS samples</text>
    <path d="M595 31h25" stroke="#c1fa78" stroke-width="3"/>
    <text x="630" y="37" text-anchor="start">10 min median</text>
    ${grid}
    <path d="M420 60V360" stroke="#b2a5dd" stroke-dasharray="5 6"/>
    <path d="${dots}" stroke="#85c5ff" stroke-linecap="round" stroke-width="3" opacity=".58"/>
    <path d="${line}" stroke="#c1fa78" stroke-linejoin="round" stroke-width="3" fill="none"/>
    ${ticks}
    <text x="420" y="419">Hours from predicted transit</text>
  </g>
</svg>\n`
}
