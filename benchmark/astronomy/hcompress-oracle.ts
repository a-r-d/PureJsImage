// Run the optional reference comparisons in docs/astronomy-hcompress.md with Node 24.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fitsTileDecoders as tileDecoders } from '../../src/scientific/astronomy/fits-tiles.ts'
import { openFits } from '../../src/scientific/readers/fits.ts'
import { readRasterSample } from '../../src/scientific/samples.ts'
import { encodeFitsCompressed } from '../../src/scientific/writers/fits.ts'

const directory = '.tmp/astronomy-hcompress'
await mkdir(directory, { recursive: true })
const width = 39
const height = 28
const size = width * height
const tile = [17, 11] as const
const dimensions = [width, height]
const verify = process.argv.includes('--verify')
const results = []
for (const compression of ['HCOMPRESS_1', 'PLIO_1'] as const) {
  for (const Samples of [Uint8Array, Int16Array, Int32Array]) {
    const values = new Samples(size)
    for (let i = 0; i < size; i++) {
      if (compression === 'PLIO_1') {
        const maximum = Samples === Uint8Array ? 255 : Samples === Int16Array ? 32767 : 16777215
        values[i] = i === 0 ? maximum : i % 10 === 0 ? i ** 3 % maximum : i % 4 === 0 ? 1 : 0
      } else {
        values[i] = i === 0 ? -2147483648 : i === 1 ? 2147483647 : i * 786433 - 500000000
      }
    }
    const prefix = `${directory}/${compression}-${Samples.name}`
    if (!verify) {
      const encoded = await encodeFitsCompressed({ compression, dimensions, tile, values })
      await writeFile(`${prefix}.fits`, encoded)
      await writeFile(`${prefix}.bin`, new Uint8Array(values.buffer))
      results.push({ compression, type: Samples.name, bytes: encoded.byteLength })
      continue
    }
    const file = await openFits(await readFile(`${prefix}-astropy.fits`), { tileDecoders })
    const dataset = await file.openImage(1)
    const seen = new Uint8Array(size)
    for await (const block of dataset.readPlane({ z: 0, t: 0 })) {
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.length)
      for (let y = 0; y < block.height; y++) {
        for (let x = 0; x < block.width; x++) {
          const offset = y * block.stride + x * values.BYTES_PER_ELEMENT
          const sample = readRasterSample(block.data, view, offset, block.format.sampleType)
          const i = (y + block.y) * width + x + block.x
          assert.equal(sample, values[i])
          assert.equal(seen[i], 0)
          seen[i] = 1
        }
      }
    }
    assert.ok(seen.every(Boolean))
    results.push({ compression, type: Samples.name, matched: size })
  }
}
console.log(JSON.stringify(results))
