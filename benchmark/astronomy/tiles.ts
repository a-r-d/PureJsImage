// Each mode runs in a fresh process. Timing excludes the source read and correctness checks.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { fitsTileDecoders as tileDecoders } from '../../src/scientific/astronomy/fits-tiles.ts'
import { type FitsDataset, openFits } from '../../src/scientific/formats/fits.ts'
import { encodeFits, encodeFitsCompressed } from '../../src/scientific/writers/fits.ts'

const modes = ['IMAGE', 'RICE_1', 'GZIP_1', 'GZIP_2', 'HCOMPRESS_1'] as const
const selected = modes.find((mode) => mode === process.argv[2])
const hash = (array: Uint8Array) => createHash('sha256').update(array).digest('hex')
const region = { x: 159, y: 77, width: 48, height: 48 }

async function read(
  image: FitsDataset,
  z: number,
  window = { x: 0, y: 0, width: image.sizeX, height: image.sizeY },
) {
  assert.equal(image.sampleType, 'uint16')
  const bytes = new Uint8Array(window.width * window.height * 2)
  for await (const block of image.readPlane({ ...window, t: 0, z })) {
    for (let y = 0; y < block.height; y++) {
      const target = ((block.y + y - window.y) * window.width + block.x - window.x) * 2
      bytes.set(block.data.subarray(y * block.stride, y * block.stride + block.width * 2), target)
    }
  }
  return bytes
}

if (!selected) {
  const measurements = modes.map(
    (mode) =>
      JSON.parse(
        execFileSync(process.execPath, [import.meta.filename, mode], { encoding: 'utf8' }),
      ) as unknown,
  )
  console.log(
    JSON.stringify(
      {
        node: process.version,
        cpu: cpus()[0]?.model,
        source: 'galaxy.fits/F555W',
        region,
        measurements,
      },
      null,
      2,
    ),
  )
} else {
  const original = readFileSync('docs-astro/public/fixtures/astronomy/galaxy.fits')
  assert.equal(hash(original), '4231fcbd83b9f0b1c5d3aeac21e778f87fabb943ffdd650fe6254e5de1c767e1')
  const image = await (await openFits(original)).openImage(0)
  const plane = await read(image, 1)
  const reference = await read(image, 1, region)
  const view = new DataView(plane.buffer)
  const values = Uint16Array.from({ length: plane.length / 2 }, (_, i) => view.getUint16(i * 2))
  const dimensions = [image.sizeX, image.sizeY]
  const timings = []
  for (let i = 0; i < 4; i++) {
    const start = performance.now()
    const encoded =
      selected === 'IMAGE'
        ? await encodeFits({ dimensions, values })
        : await encodeFitsCompressed({
            dimensions,
            values,
            compression: selected,
            tile: [128, 128],
          })
    const saved = performance.now()
    let reads = 0
    const doc = await openFits(
      {
        size: encoded.length,
        async read(offset, length) {
          reads++
          return encoded.subarray(offset, offset + length)
        },
      },
      { tileDecoders },
    )
    const raster = await doc.openImage(selected === 'IMAGE' ? 0 : 1)
    const cutout = await read(raster, 0, region)
    const first = performance.now()
    const requests = reads
    const sourceBytes = doc.sourceBytesRead
    const decoded = await read(raster, 0)
    const end = performance.now()
    assert.equal(hash(cutout), hash(reference))
    assert.equal(hash(decoded), hash(plane))
    timings.push({
      cold: i === 0,
      encodeMs: saved - start,
      regionMs: first - saved,
      decodeMs: end - first,
      encodeMPs: values.length / (saved - start) / 1000,
      decodeMPs: values.length / (end - first) / 1000,
      requests,
      sourceBytes,
      outputBytes: encoded.length,
      peakRssKiB: process.resourceUsage().maxRSS,
    })
  }
  console.log(JSON.stringify({ mode: selected, dimensions, sha256: hash(plane), timings }))
}
