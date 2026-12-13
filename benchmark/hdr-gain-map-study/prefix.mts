// Test one hypothetical change to the pinned writer without patching the install.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

const writer = new URL('./jpeg-output.js', import.meta.resolve('purejsimage/hdr')).href
let substitutions = 0
registerHooks({
  load(url, nextContext, nextLoad) {
    if (url !== writer) return nextLoad(url, nextContext)
    const source = readFileSync(new URL(url), 'utf8')
    assert.equal(
      createHash('sha256').update(source).digest('hex'),
      '5f6534b40fe7ebb5b951c2c4f6dd1d8d0c874698976b6721fb336a94d867d28c',
    )
    const edited = source.replaceAll('xmlns:h=', 'xmlns:hdrgm=').replace(/\bh:/gu, () => {
      substitutions++
      return 'hdrgm:'
    })
    return { format: 'module', source: edited, shortCircuit: true }
  },
})
const { openGainMapImage } = await import('purejsimage/hdr')
assert.equal(substitutions, 8)
const source = await openGainMapImage(readFileSync(0))
try {
  const width = Number(process.argv[2])
  const height = Number(process.argv[3])
  const jpeg = await source
    .resize({ width, height })
    .jpeg({ baseQuality: 80, gainMapQuality: 80, metadataMode: 'ultra-hdr' })
  process.stdout.write(jpeg)
} finally {
  source.close()
}
