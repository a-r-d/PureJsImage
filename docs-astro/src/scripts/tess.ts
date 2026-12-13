import { type FitsTableRow, openFits } from '../../../src/scientific/readers/fits.ts'

// Huang et al., Table 1. TESS TIME is BJD (TDB) minus 2457000.
const epoch = 1325.504
const period = 6.2679
const number = new Intl.NumberFormat('en-US')
type Measurement = { time: number; flux: number; row: number; x: number; ppm: number }

function median(values: number[]): number {
  values.sort((a, b) => a - b)
  const i = Math.floor(values.length / 2)
  const mid = values[i] ?? 0
  return values.length % 2 ? mid : ((values[i - 1] ?? mid) + mid) / 2
}

function series(
  rows: readonly FitsTableRow[],
  folded: boolean,
  corrected: boolean,
  clean: boolean,
) {
  const points: Measurement[] = []
  for (const [row, cells] of rows.entries()) {
    const time = cells[0]
    const flux = cells[corrected ? 2 : 1]
    if (
      typeof time !== 'number' ||
      typeof flux !== 'number' ||
      !Number.isFinite(time) ||
      !Number.isFinite(flux) ||
      (clean && cells[3] !== 0)
    )
      continue
    const delta = time - epoch
    const x = folded ? 24 * (delta - Math.round(delta / period) * period) : time
    points.push({ time, flux, row, x, ppm: 0 })
  }
  const baseline = median(points.map(({ flux }) => flux))
  const visible = points.filter(({ x }) => !folded || Math.abs(x) <= 6)
  for (const point of visible) point.ppm = (point.flux / baseline - 1) * 1e6
  visible.sort((a, b) => a.x - b.x)
  const left = folded ? -6 : 1325
  const right = folded ? 6 : 1354
  const binWidth = folded ? 1 / 6 : 1 / 12
  const bins = Array.from({ length: Math.ceil((right - left) / binWidth) }, (): number[] => [])
  for (const point of visible) bins[Math.floor((point.x - left) / binWidth)]?.push(point.ppm)
  const trend = bins.map((values, i) => ({
    x: left + (i + 0.5) * binWidth,
    y: values.length ? median(values) : null,
  }))
  return { visible, total: points.length, trend, left, right, folded }
}

function plot(
  canvas: HTMLCanvasElement,
  plotData: ReturnType<typeof series>,
  selected: Measurement,
) {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('The chart needs a browser with Canvas support.')
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  const ratio = Math.min(devicePixelRatio, 2)
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  ctx.scale(ratio, ratio)
  const { visible, trend, left, right, folded } = plotData
  const span = Math.max(1, width - 70)
  const x = (t: number) => 49 + ((t - left) * span) / (right - left)
  const y = (v: number) => 26 + ((750 - v) * (height - 78)) / 1500
  ctx.font = '12px system-ui'
  ctx.fillStyle = '#c3d0e2'
  ctx.fillText('ppm', 13, 15)
  ctx.textAlign = 'right'
  for (let value = -600; value <= 600; value += 300) {
    ctx.fillText(String(value), 42, y(value) + 4)
    ctx.fillStyle = value === 0 ? '#455773' : '#243046'
    ctx.fillRect(x(left), y(value), span, 1)
    ctx.fillStyle = '#c3d0e2'
  }
  ctx.textAlign = 'center'
  const ticks = width < 520 ? 4 : 8
  for (let i = 0; i <= ticks; i++) {
    const time = left + ((right - left) * i) / ticks
    const tick = folded ? time : Math.round(time)
    ctx.fillText(String(tick), x(tick), height - 29)
  }
  ctx.fillText(
    folded ? 'Hours from predicted transit' : 'Time (BJD − 2457000)',
    width / 2 + 12,
    height - 6,
  )
  ctx.save()
  ctx.beginPath()
  ctx.rect(x(left) - 1, y(750), span + 2, height - 78)
  ctx.clip()
  ctx.fillStyle = '#c8b6ff40'
  for (let i = 0; i < (folded ? 1 : 5); i++)
    ctx.fillRect(x(folded ? 0 : epoch + i * period), y(750), 1, height - 78)
  ctx.fillStyle = folded ? '#88baff85' : '#88baff42'
  const size = folded ? 2.2 : 1.5
  for (const p of visible) ctx.fillRect(x(p.x) - size / 2, y(p.ppm) - size / 2, size, size)
  ctx.lineWidth = 2.5
  ctx.lineJoin = 'round'
  ctx.strokeStyle = '#b9f578'
  ctx.beginPath()
  let start = true
  for (const bin of trend) {
    if (bin.y === null) {
      start = true
      continue
    }
    if (start) ctx.moveTo(x(bin.x), y(bin.y))
    else ctx.lineTo(x(bin.x), y(bin.y))
    start = false
  }
  ctx.stroke()
  ctx.restore()
  const cursor = x(selected.x)
  ctx.fillStyle = '#ffffff88'
  ctx.fillRect(cursor, y(750), 1, height - 78)
  ctx.fillStyle = '#ffcd74'
  ctx.beginPath()
  ctx.arc(cursor, y(Math.max(-750, Math.min(750, selected.ppm))), 4.5, 0, Math.PI * 2)
  ctx.fill()
}

export async function startTess() {
  const status = document.querySelector('#tess-status')
  const view = document.querySelector<HTMLSelectElement>('#tess-view')
  const flux = document.querySelector<HTMLSelectElement>('#tess-flux')
  const quality = document.querySelector<HTMLInputElement>('#tess-quality')
  const field = document.querySelector<HTMLFieldSetElement>('#tess-controls')
  const canvas = document.querySelector<HTMLCanvasElement>('#tess-plot')
  const reading = document.querySelector('#tess-reading')
  const slide = document.querySelector<HTMLInputElement>('#tess-cursor')
  const summary = document.querySelector('#tess-summary')
  if (!canvas || !field || !quality || !flux || !view || !status || !slide || !reading || !summary)
    return
  try {
    const response = await fetch('/fixtures/tess/pi-mensae.fits.gz')
    if (!response.ok) throw new Error('Observation download failed.')
    const file = await openFits(new Uint8Array(await response.arrayBuffer()), {
      maxInputBytes: 3_000_000,
      maxDecodedBytes: 32_000_000,
    })
    const table = await file.openTable(1)
    if (table.rowCount !== 20076) throw new Error('Unexpected TESS observation.')
    const rows = await table.readRows({
      count: table.rowCount,
      columns: ['TIME', 'SAP_FLUX', 'PDCSAP_FLUX', 'QUALITY'],
    })
    let data: ReturnType<typeof series>
    const draw = () => {
      const p = data.visible[slide.valueAsNumber]
      if (!p) return
      plot(canvas, data, p)
      const label = `Row ${p.row} · ${p.time.toFixed(5)} d · ${number.format(p.flux)} e⁻/s · ${Math.round(p.ppm)} ppm`
      slide.setAttribute('aria-valuetext', label)
      reading.textContent = label
    }
    const update = () => {
      data = series(rows, view.value === 'fold', flux.value === 'pdc', quality.checked)
      const { visible, total, folded } = data
      if (visible.length === 0) throw new Error('No usable measurements.')
      slide.max = String(visible.length - 1)
      slide.value = String(Math.floor(visible.length / 2))
      const clipped = visible.filter((p) => Math.abs(p.ppm) > 750).length
      const center = visible.filter((p) => Math.abs(p.x) < 1).map((p) => p.ppm)
      status.textContent = `${number.format(total)} usable rows of 20,076 · ${number.format(visible.length)} in view · Green line shows ${folded ? '10-minute' : '2-hour'} medians.`
      summary.textContent =
        (folded
          ? `Within one hour of transit the median brightness is ${Math.round(median(center))} ppm relative to the full series. `
          : 'Vertical lines mark predicted transits. ') +
        `The scale stays fixed at ±750 ppm. Points outside the chart remain on the slider (${clipped}).`
      draw()
    }
    update()
    field.disabled = false
    slide.disabled = false
    field.addEventListener('change', update)
    slide.addEventListener('input', draw)
    canvas.addEventListener('pointerdown', (event) => {
      const t =
        data.left +
        ((event.offsetX - 49) / Math.max(1, canvas.clientWidth - 70)) * (data.right - data.left)
      let best = Infinity
      let index = 0
      for (const [i, p] of data.visible.entries()) {
        const diff = Math.abs(p.x - t)
        if (diff < best) {
          best = diff
          index = i
        }
      }
      slide.value = String(index)
      draw()
    })
    new ResizeObserver(draw).observe(canvas)
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'Could not open the TESS file.'
    canvas.hidden = true
  }
}
