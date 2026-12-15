import type { Compiler } from 'webpack'
import { createJpegBudget, type JpegBudgetOptions } from '../shared/jpeg-budget.ts'

export type { JpegBudgetOptions } from '../shared/jpeg-budget.ts'

const pluginName = 'JpegBudgetPlugin'

export default class JpegBudgetPlugin {
  readonly #budget: ReturnType<typeof createJpegBudget>

  constructor(options: JpegBudgetOptions = {}) {
    this.#budget = createJpegBudget(options)
  }

  apply(compiler: Compiler): void {
    const { Compilation, WebpackError, sources } = compiler.webpack
    // Keep URLs in sync with the final bytes in development builds too.
    compiler.options.optimization.realContentHash ??= true
    compiler.hooks.thisCompilation.tap(pluginName, (compilation) => {
      compilation.hooks.processAssets.tapPromise(
        { name: pluginName, stage: Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_HASH - 1 },
        async () => {
          // Recheck even cached or previously minimized assets against this build's settings.
          for (const { name, source, info } of compilation.getAssets()) {
            if (!/^[^?#]*\.jpe?g(?:[?#].*)?$/i.test(name)) continue
            try {
              const input = source.buffer()
              const output = await this.#budget.compress(name, input)
              if (output === input) continue
              const hashes = info.contenthash
              if (hashes) {
                if (!compiler.options.optimization.realContentHash)
                  throw new Error(
                    `${name} requires optimization.realContentHash for rewritten JPEGs`,
                  )
                // webpack skips short hashes when rewriting references in other assets.
                if ((Array.isArray(hashes) ? hashes : [hashes]).some((hash) => hash.length < 6))
                  throw new Error(`${name} requires at least six characters in [contenthash]`)
              }
              const bytes = Buffer.from(output.buffer, output.byteOffset, output.byteLength)
              compilation.updateAsset(name, new sources.RawSource(bytes), { minimized: true })
            } catch (cause) {
              const error = new WebpackError(cause instanceof Error ? cause.message : String(cause))
              error.file = info.sourceFilename ?? name
              compilation.errors.push(error)
            }
          }
        },
      )
    })
  }
}
