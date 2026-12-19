// node benchmark/scientific/verify-sentinel-tiles.ts <T10SEG MTD_MSIL2A.xml>
// Compare with PureJsImage-corpus eb20ab0, oracles/sentinel_tiles.py.
// Never form a complete 10980 × 10980 image to check the native grid.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { endianness } from 'node:os'
import { openSentinelProduct } from '../../src/geo/readers/sentinel2-safe.ts'
import { readPlane } from '../../src/geo/satellite.ts'
import { createScientificPathContext } from '../../src/scientific/node.ts'

const path = process.argv[2]
assert(path, 'Expected the T10SEG product XML')
const keys = ['B04', 'B08', 'SCL_20m']
const product = await openSentinelProduct(await createScientificPathContext(path), (key) =>
  keys.includes(key),
)
assert(product, 'Missing NDVI companions')

try {
  const table = createHash('sha256')
  for (const key of keys) {
    const dataset = await product.openDataset(key)
    const quality = key === 'SCL_20m'
    const size = quality ? 5490 : 10980
    const step = quality ? 640 : 1024
    assert.equal(dataset.descriptor.grid.width, size)
    assert.equal(dataset.descriptor.grid.height, size)
    for (let y = 0; y < size; y += step) {
      for (let x = 0; x < size; x += step) {
        const width = Math.min(step, size - x)
        const height = Math.min(step, size - y)
        const data = await readPlane(dataset, { x, y, width, height }, quality, undefined)
        const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
        if (!quality && endianness() === 'BE') bytes.swap16()
        const digest = createHash('sha256').update(bytes).digest('hex')
        const line = `${[key, x, y, width, height, digest].join('\t')}\n`
        process.stdout.write(line)
        table.update(line)
      }
    }
  }
  assert.equal(
    table.digest('hex'),
    'd75027977268f84073ee7dd314296d7c46d4fb5b2fb29982554697f4ece02eb6',
  )
} finally {
  await product.close?.()
}
