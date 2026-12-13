import { expect, it } from 'vitest'
import study from '../benchmark/ordinary/jpeg-2026/results.json' with { type: 'json' }
import { GET } from '../docs-astro/src/pages/blog/javascript-image-processing-benchmarks-2026/trials.csv.ts'

it('publishes all JPEG benchmark trials and reports the measured medians', async () => {
  const response = GET()
  expect(response.headers.get('content-type')).toContain('text/csv')
  const records = (await response.text()).trim().split('\r\n').slice(1)
  expect(records).toHaveLength(100)
  for (const input of ['baseline', 'progressive']) {
    const rows = study.results.filter((row) => row.input === input)
    expect(rows.map((row) => row.engine).sort()).toEqual([
      'imagescript',
      'jimp',
      'jsquash',
      'purejsimage',
      'sharp',
    ])
    for (const row of rows) {
      for (const mode of ['cold', 'warm'] as const) {
        const prefix = `${input},${row.engine},${mode},`
        const trials = records.filter((line) => line.startsWith(prefix))
        expect(trials).toHaveLength(5)
        for (const [i, trial] of row[mode].trials.entries()) {
          expect(trials[i]).toBe(
            `${prefix}${i + 1},${trial.wallMs},${trial.peakRssBytes},${row.outputBytes},${row.psnrDb},${row.progressive},${row.sha256}`,
          )
        }
        const median = (column: number) =>
          trials.map((line) => Number(line.split(',')[column])).sort((a, b) => a - b)[2]
        expect(median(4)).toBe(row[mode].medianMs)
        expect(median(5)).toBe(row[mode].medianPeakMiB * 1024 * 1024)
      }
    }
  }
})
