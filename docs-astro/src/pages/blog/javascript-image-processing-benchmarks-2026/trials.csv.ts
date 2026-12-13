import study from '../../../../../benchmark/ordinary/jpeg-2026/results.json' with { type: 'json' }

export const prerender = true

export function GET(): Response {
  const lines = [
    'input,library,mode,trial,wall_ms,peak_rss_bytes,output_bytes,psnr_db,progressive_output,output_sha256',
  ]
  for (const row of study.results) {
    for (const mode of ['cold', 'warm'] as const) {
      for (const [index, trial] of row[mode].trials.entries()) {
        lines.push(
          [
            row.input,
            row.engine,
            mode,
            index + 1,
            trial.wallMs,
            trial.peakRssBytes,
            row.outputBytes,
            row.psnrDb,
            row.progressive,
            row.sha256,
          ].join(','),
        )
      }
    }
  }
  return new Response(`${lines.join('\r\n')}\r\n`, {
    headers: { 'Content-Type': 'text/csv; charset=utf-8' },
  })
}
