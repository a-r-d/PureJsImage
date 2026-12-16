import { describe, expect, it } from 'vitest'
import {
  chartLogSizeRange,
  encodedSweepKey,
  formats,
  matchedBytes,
  targets,
} from '../benchmark/quality/model.ts'
import report from '../docs-astro/src/data/quality-curves.json' with { type: 'json' }

const point = (setting: number | null, bytes: number, ssimulacra2: number) => ({
  setting,
  bytes,
  ssimulacra2,
})

describe('matched quality', () => {
  it('interpolates in log bytes and takes the cheaper crossing when scores reverse', () => {
    const curve = [point(1, 100, 40), point(40, 400, 60), point(80, 100, 20)]
    expect(matchedBytes(curve, 50)).toBe(200)
    expect(matchedBytes(curve.slice(1), 50)).toBe(283)
    expect(matchedBytes([...curve].reverse(), 50)).toBe(200)
  })

  it('chooses the smaller exact match and leaves unbracketed targets empty', () => {
    const curve = [point(1, 100, 40), point(2, 80, 40)]
    expect(matchedBytes(curve, 40)).toBe(80)
    expect(matchedBytes(curve, 39)).toBeNull()
    expect(matchedBytes(curve, 41)).toBeNull()
    expect(matchedBytes([], 40)).toBeNull()
  })

  it('keeps the no-options default separate from the adjustable curve', () => {
    const points = [point(1, 100, 40), point(null, 1000, 100)]
    expect(matchedBytes(points, 100)).toBe(1000)
    expect(matchedBytes(points, 70)).toBeNull()
    expect(matchedBytes([point(null, 32, 49)], 50)).toBeNull()
  })
})

describe('chart display', () => {
  it('uses file sizes from the closed 20 to 95 score range for the log axis', () => {
    const inBand = [point(20, 1024, 20), point(null, 102400, 95)]
    expect(chartLogSizeRange([point(1, 1, -300), ...inBand, point(100, 2 ** 22, 100)])).toEqual(
      chartLogSizeRange(inBand),
    )
    const range = chartLogSizeRange(inBand)
    expect(range?.min).toBeLessThan(0)
    expect(range?.max).toBeGreaterThan(2)
    const single = chartLogSizeRange([point(null, 10240, 50)])
    expect(single?.min).toBeLessThan(1)
    expect(single?.max).toBeGreaterThan(1)
    expect(chartLogSizeRange([point(1, 20, 19.9), point(100, 2 ** 22, 95.1)])).toBeUndefined()
  })

  it('groups byte-identical sweeps even when their defaults differ', () => {
    const sample = (setting: number | null, encodedSha256: string) => ({ setting, encodedSha256 })
    const sweep = [sample(50, 'a'), sample(100, 'b')]
    const key = encodedSweepKey([...sweep, sample(null, 'a')])
    expect(encodedSweepKey([...sweep, sample(null, 'b')])).toBe(key)
    expect(encodedSweepKey([sample(50, 'a'), sample(100, 'c')])).not.toBe(key)
    expect(encodedSweepKey([sample(49, 'a'), sample(100, 'b')])).not.toBe(key)
    expect(encodedSweepKey([sample(null, 'a')])).not.toBe(encodedSweepKey([sample(null, 'b')]))
  })
})

it('checks the JPEG defaults and shared curves described on the quality page', () => {
  for (const chart of report.charts.filter((c) => c.format === 'jpeg')) {
    const sweep = (name: string, quality: number) => {
      const points = chart.series.find((s) => s.encoder === name)?.points
      if (!points) throw new Error(`Missing ${name} measurements for ${chart.image}`)
      const expected = points.find((p) => p.setting === quality)?.encodedSha256
      expect(expected).toBeDefined()
      expect(points.find((p) => p.setting === null)?.encodedSha256).toBe(expected)
      return encodedSweepKey(points)
    }
    const reference = sweep('jpeg-js', 50)
    expect(sweep('image-js', 50)).toBe(reference)
    expect(sweep('Jimp', 100)).not.toBe(reference)
  }
})

it('publishes every format and image with encoder defaults, measured points and reproducible summaries', () => {
  const hash = /^[0-9a-f]{64}$/u
  expect(report.schemaVersion).toBe(1)
  expect(report.targets).toEqual(targets)
  expect(report.metrics.libjxl).toBe('0.12.0')
  expect(report.metrics.sha256.ssimulacra2).toMatch(hash)
  expect(report.metrics.sha256.butteraugli_main).toMatch(hash)
  expect(report.purejsimageRevision).toMatch(/^[0-9a-f]{40}$/u)
  expect(report.packages.sharp).toBe(report.sharpLibraries.sharp)
  const ids = report.images.map((image) => image.id)
  expect(new Set(ids).size).toBe(ids.length)
  expect(ids).toEqual(
    expect.arrayContaining([
      'tundra-4000x3000',
      'avif-fox-profile0-1204x800',
      'kodim03',
      'transparent-logo-1200x480',
      'workbench-screen',
    ]),
  )
  expect(report.charts).toHaveLength(report.images.length * formats.length)
  for (const image of report.images) {
    expect(image.sha256).toMatch(hash)
    expect(image.rgbSha256).toMatch(hash)
    expect(image.rgbaSha256).toMatch(hash)
    expect(image.width * image.height).toBeGreaterThan(0)
    for (const format of formats) {
      const selections = report.charts.filter((c) => c.format === format && c.image === image.id)
      expect(selections).toHaveLength(1)
      const series = selections[0]?.series ?? []
      const names = series.map((s) => s.encoder)
      expect(new Set(names).size).toBe(names.length)
      expect(names).toEqual(
        expect.arrayContaining(['PureJsImage TS', 'jSquash', 'wasm-vips', 'ImageScript']),
      )
      if (format !== 'jxl') expect(names).toContain('Sharp')
      if (format === 'jpeg' || format === 'webp') expect(names).toContain('PureJsImage WASM')
      if (format === 'jpeg')
        expect(names).toEqual(expect.arrayContaining(['Jimp', 'jpeg-js', 'image-js']))
      if (format === 'avif') expect(names).toContain('ts-avif')
      for (const s of series) {
        expect(s.points.filter((p) => p.setting === null)).toHaveLength(1)
        expect(new Set(s.points.map((p) => p.setting)).size).toBe(s.points.length)
        expect(s.matchedBytes).toEqual(targets.map((t) => matchedBytes(s.points, t)))
        expect(s.points.length).toBeGreaterThan(4)
        for (const p of s.points) {
          expect(p.setting === null || Number.isFinite(p.setting)).toBe(true)
          expect(Number.isSafeInteger(p.bytes)).toBe(true)
          expect(p.bytes).toBeGreaterThan(0)
          expect(p.encodedSha256).toMatch(hash)
          expect(Number.isFinite(p.ssimulacra2)).toBe(true)
          expect(Number.isFinite(p.butteraugli)).toBe(true)
          expect(p.butteraugli).toBeGreaterThanOrEqual(0)
          expect(p.psnr === 'Infinity' || Number.isFinite(p.psnr)).toBe(true)
        }
      }
    }
  }
})
