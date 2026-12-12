import webpack, { type Configuration } from 'webpack'
import { jpegBudget } from './jpeg-budget.ts'

export function config(maxBytes: number): Configuration {
  return {
    mode: 'production',
    entry: './photo.jpg',
    module: { rules: [{ test: /\.(?:jpe?g|png)$/i, type: 'asset/resource' }] },
    output: { assetModuleFilename: '[name][ext]' },
    cache: { type: 'filesystem' },
    optimization: {
      minimizer: ['...', jpegBudget(maxBytes)],
    },
  }
}

if (import.meta.main) {
  webpack(config(Number(process.argv[2] ?? 150_000)), (error, stats) => {
    if (error || !stats) throw error ?? new Error('Missing webpack build results')
    console.log(stats.toString({ all: false, assets: true, errors: true, warnings: true }))
    if (stats.hasErrors()) process.exitCode = 1
  })
}
