/** Preload for the untimed smoke run. Compare only the modules the workflows actually load. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const lab = process.argv[2]
assert(lab && process.argv[3] === 'smoke')
const files = new Set<string>()
registerHooks({
  load(url, context, next) {
    if (url.startsWith('file:')) {
      const path = relative(lab, fileURLToPath(url))
      if (/^(base|candidate)\/src\//.test(path)) files.add(path)
    }
    return next(url, context)
  },
})
process.on('beforeExit', () => {
  for (const [name, revision] of [
    ['base', '77cd6007493c3aa84942e0dfef3e14377d990bb9'],
    ['candidate', 'HEAD'],
  ] as const) {
    const loaded = [...files].filter((file) => file.startsWith(`${name}/`))
    assert(loaded.length > 0)
    for (const file of loaded) {
      const version = `${revision}:${file.slice(name.length + 1)}`
      const data = execFileSync('git', ['show', version], { maxBuffer: 8 * 1024 * 1024 })
      assert(data.equals(readFileSync(resolve(lab, file))), `Source changed in ${version}`)
    }
    console.error(`${name} matched ${loaded.length} modules at ${revision}`)
  }
})
