import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ScientificReaderRegistry } from '../../src/scientific/index.ts'
import { fitsReader } from '../../src/scientific/readers/fits.ts'
import { MemorySource } from '../../src/source.ts'

// Offsets and sample widths come from the pinned files, independent of our parser.
const samples = [
  {
    name: 'WFPC2u5780205r_c0fx.fits',
    sha256: 'da7c0f1b6643850856cba100e9b3e8db76b80e91583eb088635c416a2b4161b3',
    width: 200,
    height: 200,
    planes: 4,
    images: [[23040, 4]],
  },
  {
    name: 'WFPC2ASSNu5780205bx.fits',
    sha256: '9851bc2bf9a42008ea606ec532d04900b60865daaff2f233e5c8565dac56ad5f',
    width: 100,
    height: 100,
    planes: 1,
    images: [[23040, 4]],
  },
  {
    name: 'NICMOSn4hk12010_mos.fits',
    sha256: 'c1c1652945cc2bff4a912d7393e15d9afc0cd3ff1de097591405ad7c9e7895d2',
    width: 270,
    height: 263,
    planes: 1,
    images: [
      [31680, 4],
      [322560, 4],
      [613440, 2],
      [763200, 2],
      [912960, 4],
    ],
  },
] as const

const registry = new ScientificReaderRegistry([fitsReader])
const directory = process.argv[2]
for (const { name, sha256, width, height, planes, images } of samples) {
  const input = directory ? await readFile(join(directory, name)) : await download(name)
  assert.equal(createHash('sha256').update(input).digest('hex'), sha256, name)
  const document = await registry.open({ primary: { id: name, source: new MemorySource(input) } })
  try {
    assert.equal(document.datasets.length, images.length)
    for (const [index, [offset, bytes]] of images.entries()) {
      const item = document.datasets[index]
      assert(item)
      const dataset = await document.openDataset(item.id)
      assert.deepEqual(
        dataset.descriptor.axes.map((axis) => axis.length),
        planes === 1 ? [width, height] : [width, height, planes],
      )
      const stride = width * bytes
      for (let z = 0; z < planes; z++) {
        let rows = 0
        for await (const block of dataset.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: planes === 1 ? [] : [{ axisId: 'axis-3', index: z }],
        })) {
          assert.equal(block.width, width)
          assert.equal(block.format.sampleType, bytes === 4 ? 'float32' : 'int16')
          for (let y = 0; y < block.height; y++) {
            const start = offset + (z * height + rows) * stride
            const row = block.data.subarray(y * block.stride, y * block.stride + stride)
            assert(
              input.subarray(start, start + stride).equals(row),
              `${name} image ${index}, plane ${z}, row ${rows}`,
            )
            rows++
          }
        }
        assert.equal(rows, height)
      }
    }
    console.log(name, width * height * planes * images.length, 'stored samples matched')
  } finally {
    await document.close?.()
  }
}

async function download(name: string) {
  const response = await fetch(`https://fits.gsfc.nasa.gov/samples/${name}`)
  if (!response.ok) throw new Error(`${name} returned HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}
