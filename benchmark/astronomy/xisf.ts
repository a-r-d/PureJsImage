// Optional. Fetch the pinned inputs in docs/astronomy-xisf.md outside this repository.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readXisfProperty, xisfReader } from '../../src/scientific/readers/xisf.ts'
import { encodeXisf } from '../../src/scientific/writers/xisf.ts'

const directory = process.argv[2]
assert(directory, 'Provide the directory containing the four archives')
const output = '.tmp/xisf-crops'
await mkdir(output, { recursive: true })
const files = [
  ['nina.xisf', '61e986cb07f52448b9875c6d1e379073dc59fd984dd8374f0a4f56f5eff2d72c'],
  ['color_1024.xisf', '07d473443bfaf9639e1c0a4572770e98e9894a61b2d61200af721a2e4f3b63c6'],
  ['test.xisf', 'cab628589595149752149eb474791a260d94058d5f9d00a605dee2b9e3b98285'],
  [
    '200x150-u16-zstd-shuffle-process-history-display-function-icc-sha1.xisf',
    '5bdb2e4a67c89c59147f7593a6299c27408b27b68b2c5c453a9e97560c88364c',
  ],
] as const
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
const results = []
for (const [name, hash] of files) {
  const path = join(directory, name)
  const input = await readFile(path)
  assert.equal(sha256(input), hash)
  let requests = 0
  let bytesRead = 0
  const source = {
    size: input.length,
    async read(offset: number, length: number) {
      requests++
      bytesRead += length
      return input.subarray(offset, offset + length)
    },
  }
  const start = performance.now()
  const doc = await xisfReader.open({ primary: { id: name, source } })
  const dataset = await doc.openDataset('image-0')
  const channels = dataset.descriptor.components.length
  const width = 160
  const height = 96
  // Even origin preserves the Bayer phase of the RGGB recording.
  const x = 2 * Math.floor(((dataset.descriptor.axes[0]?.length ?? 0) - width) / 4)
  const y = 2 * Math.floor(((dataset.descriptor.axes[1]?.length ?? 0) - height) / 4)
  const raw = new Uint16Array(width * height * channels)
  let count = 0
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    x,
    y,
    width,
    height,
  })) {
    assert.equal(block.format.sampleType, 'uint16')
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.length)
    for (let c = 0; c < channels; c++)
      for (let row = 0; row < block.height; row++)
        for (let col = 0; col < width; col++) {
          const offset =
            row * block.stride +
            (block.format.planar
              ? col * 2 + c * (block.planeStride ?? 0)
              : (col * channels + c) * 2)
          raw[((block.y - y + row) * width + col) * channels + c] = view.getUint16(offset)
          count++
        }
  }
  assert.equal(count, raw.length)
  const readMs = performance.now() - start
  const crop = await encodeXisf({
    images: [
      {
        values: raw,
        width,
        height,
        channels,
        layout: 'interleaved',
        compression: 'zlib',
        shuffle: true,
        checksum: 'sha256',
        properties: [{ id: 'Source:SHA256', type: 'String', value: hash }],
        ...(name === 'test.xisf'
          ? { colorFilterArray: { pattern: 'RGGB', width: 2, height: 2 } }
          : {}),
      },
    ],
  })
  const encodeMs = performance.now() - start - readMs
  const out = join(output, name)
  await writeFile(out, crop)
  const history = name.startsWith('200x150')
    ? await readXisfProperty(input, { id: 'PixInsight:ProcessingHistory', image: 0 })
    : undefined
  const historyHash = typeof history?.value === 'string' ? sha256(history.value) : ''
  const oracle = execFileSync(
    'python3',
    [
      '-c',
      `
from xisf import XISF
from importlib.metadata import version
import sys, numpy as np, hashlib
p, out, checksum, hist, x, y=sys.argv[1:]
x,y=int(x),int(y)
src=XISF(p)
dst=XISF(out)
array=src.read_image(0)[y:y+96,x:x+160,:]
np.testing.assert_array_equal(array,dst.read_image(0))
assert dst.get_images_metadata()[0]['XISFProperties']['Source:SHA256']['value']==checksum
if hist:
    history=src.get_images_metadata()[0]['XISFProperties']['PixInsight:ProcessingHistory']['value']
    assert hashlib.sha256(history.encode()).hexdigest()==hist
print(version('xisf'))
`,
      path,
      out,
      hash,
      historyHash,
      String(x),
      String(y),
    ],
    { encoding: 'utf8' },
  ).trim()
  results.push({
    name,
    sha256: hash,
    sourceBytes: input.length,
    x,
    y,
    width,
    height,
    channels,
    matchedSamples: count,
    requests,
    bytesRead,
    readMs,
    encodeMs,
    encodedBytes: crop.length,
    oracle,
    ...(historyHash ? { historyHash } : {}),
  })
}
const mixed = await encodeXisf({
  images: [
    Uint8Array.of(0, 255),
    Uint16Array.of(1, 65535),
    Uint32Array.of(2, 4294967295),
    Float32Array.of(-1.5, 3.5),
    Float64Array.of(Math.PI, NaN),
  ].map((values, i) => ({
    id: `Img${i}`,
    width: 2,
    height: 1,
    values,
    checksum: 'sha256' as const,
  })),
})
const path = join(output, 'mixed.xisf')
await writeFile(path, mixed)
execFileSync('python3', [
  '-c',
  `
from xisf import XISF
import numpy as np, sys
d=XISF(sys.argv[1])
for i,(kind,pixels) in enumerate([('uint8',[0,255]),('uint16',[1,65535]),('uint32',[2,4294967295]),('float32',[-1.5,3.5]),('float64',[np.pi,np.nan])]):
    decoded=d.read_image(i)
    assert decoded.dtype == np.dtype(kind)
    np.testing.assert_array_equal(decoded.ravel(),pixels)
`,
  path,
])
console.log(JSON.stringify({ node: process.version, results, mixedImagesMatched: 5 }, null, 2))
