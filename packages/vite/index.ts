import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import type { Plugin } from 'vite'
import { createJpegBudget, type JpegBudgetOptions } from '../shared/jpeg-budget.ts'

export type { JpegBudgetOptions }

const jpeg = /\.jpe?g$/i

/** Enforce a per-file JPEG limit during Vite production builds. */
export default function jpegBudget(options: JpegBudgetOptions = {}): Plugin {
  const { compress, maxBytes, minQuality, maxQuality, maxAttempts } = createJpegBudget(options)
  // Rolldown names assets synchronously at emission, before async generateBundle hooks.
  // Keep its source hash and vary the URL with the recipe that determines the output.
  // Bump this revision when changing the codec or compression steps.
  const recipe = createHash('sha256')
    .update(
      JSON.stringify(['purejsimage-0.24-jpeg-1', maxBytes, minQuality, maxQuality, maxAttempts]),
    )
    .digest('hex')
    .slice(0, 12)
  return {
    name: 'purejsimage:jpeg-budget',
    apply: 'build',
    enforce: 'post',
    outputOptions: {
      order: 'post',
      handler(output) {
        const names = output.assetFileNames
        if (!names) return
        output.assetFileNames = (asset) => {
          const pattern = typeof names === 'function' ? names(asset) : names
          if (!asset.names.some((name) => jpeg.test(name)) || asset.source.length <= maxBytes)
            return pattern
          return pattern.replace(/\[hash(?::\d+)?\]/, `${recipe}-$&`)
        }
      },
    },
    generateBundle: {
      order: 'post',
      async handler(_, bundle) {
        for (const asset of Object.values(bundle)) {
          if (asset.type !== 'asset' || !jpeg.test(asset.fileName)) continue
          const input = asset.source
          if (typeof input === 'string')
            throw new Error(`${asset.fileName}: expected binary JPEG data`)
          const output = await compress(asset.fileName, input)
          if (output !== input) asset.source = output
        }
      },
    },
    writeBundle: {
      order: 'post',
      async handler(output, bundle) {
        const directory = output.dir ?? dirname(output.file ?? '.')
        for (const asset of Object.values(bundle)) {
          if (asset.type !== 'asset' || !jpeg.test(asset.fileName)) continue
          const name = asset.fileName
          const path = resolve(directory, name)
          if ((await stat(path)).size > maxBytes)
            throw new Error(`${name}: written JPEG exceeds maxBytes=${maxBytes}`)
        }
      },
    },
  }
}
