// Reproduce the public-file checks in tests/fixtures/scientific-containers/README.md.
// Supply a local directory. This script never downloads or uploads observations.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { reduceSpectralRange, reduceVirtualDetector } from '../../src/scientific/index.ts'
import { bcfReader } from '../../src/scientific/readers/bcf.ts'
import { empadReader } from '../../src/scientific/readers/empad.ts'
import { gaussianCubeReader } from '../../src/scientific/readers/gaussian-cube.ts'
import { wdfReader } from '../../src/scientific/readers/wdf.ts'
import { MemorySource } from '../../src/source.ts'

const directory = process.argv[2]
if (!directory) throw new Error('Supply the local scientific roadmap fixture directory')
const sha = () => createHash('sha256')
const resource = async (name: string, expected: string) => {
  const bytes = await readFile(join(directory, name))
  assert.equal(sha().update(bytes).digest('hex'), expected, `Input changed: ${name}`)
  return { id: name, name, source: new MemorySource(bytes) }
}

// Reference digests from Python struct, sorted by Y and X in ORGN independently
// of WMAP. Intensities are big-endian float32. Calibrated shifts are float64.
for (const [name, checksum, intensities, shifts] of [
  [
    'renishaw_test_map.wdf',
    '92f9051e9330c9bb61c5eca1b230c1d05137d8596da490b72a3684dc3665b9fe',
    '7388eac8602a9a2145d3e77367024f32c8094f587304eb4c6fa8ee540fcf65f9',
    'dbb96bc2eebacad62701e992225d66b26db888bad6f422f0cbc4c7f3e803a2eb',
  ],
  [
    'renishaw_test_map2.wdf',
    '72484b2337b9e95676d01b1a6a744a7a82db72af1c58c72ce5b55f07546e49c6',
    '2048197dba706e89fb876b991d90c998f64df189bfbc26ccaf3aeac9bbc021cc',
    '853592a4f6e72a9d774251b63ae1a9a367116257060ba10ca2a850adb69faf14',
  ],
  [
    'renishaw_test_streamline.wdf',
    '857acee66c0c4fa7b009cb68f1eb6ac2493769271de0e0ef81902e64a0890f80',
    'bbc236410fa6b6c5eb0ef3526419c8f000f5e1928668c67448db0c031e90b0ff',
    'fac0be22631c96ec39ddbfedf38fabe1785defb46da7c6391365a1f3d6ec2019',
  ],
] as const) {
  const doc = await wdfReader.open({ primary: await resource(name, checksum) })
  const image = await doc.openDataset('image')
  const [x, y, shift] = image.descriptor.axes
  assert(x && y && shift && shift.coordinates.type === 'lookup' && image.readSeries)
  assert.equal(shift.unit, 'cm⁻¹')
  const coordinates = Buffer.alloc(shift.length * 8)
  for (const [index, value] of shift.coordinates.values.entries())
    coordinates.writeDoubleBE(value, index * 8)
  assert.equal(sha().update(coordinates).digest('hex'), shifts)
  if (name === 'renishaw_test_streamline.wdf') {
    // Cross-check the plane path on the Y-fast acquisition against the same ORGN order.
    assert.deepEqual([x.length, y.length, shift.coordinates.values[197]], [45, 49, 1309.2734375])
    const corners: number[] = []
    for (const row of [0, 48])
      for (const column of [0, 44])
        for await (const block of image.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [{ axisId: 'shift', index: 197 }],
          x: column,
          y: row,
          width: 1,
          height: 1,
        })) {
          corners.push(new DataView(block.data.buffer, block.data.byteOffset).getFloat32(0))
          block.release?.()
        }
    assert.deepEqual(
      corners,
      [431.3124694824219, 484.2342529296875, 463.0655212402344, 554.3555908203125],
    )
  }
  const samples = sha()
  for (let j = 0; j < y.length; j++)
    for (let i = 0; i < x.length; i++) {
      for await (const block of image.readSeries({
        axisId: 'shift',
        fixedIndices: [
          { axisId: 'x', index: i },
          { axisId: 'y', index: j },
        ],
      })) {
        samples.update(block.data)
        block.release?.()
      }
    }
  assert.equal(samples.digest('hex'), intensities)
  await doc.close?.()
  console.log(
    'ok',
    name,
    x.length * y.length * shift.length,
    'intensities and',
    shift.length,
    'Raman shifts',
  )
}

{
  const primary = await resource(
    '30x30_instructively_packed_16bit_compressed.bcf',
    '2ed9597332ee09e760ccc192f84750c18fa6c260b72e4916ac1939691efa259e',
  )
  const doc = await bcfReader.open({ primary })
  const image = await doc.openDataset('map/0')
  assert.partialDeepStrictEqual(image.descriptor.metadata, {
    bcf: { spatialCounts: 18621362, summedCounts: 18621587 },
  })
  const map = reduceSpectralRange(image, {
    spectralAxis: 'energy',
    from: 1.747,
    to: 1.758,
    reduction: 'sum',
  })
  assert.deepEqual(map.sourceIndices, [222, 223])
  // Reference values are the two channels in RosettaSciIO's 30x30_16bit.npy.
  const counts = Buffer.alloc(30 * 30 * 4)
  let total = 0
  for await (const block of map.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let y = 0; y < block.height; y++)
      for (let x = 0; x < block.width; x++) {
        const value = view.getFloat64(y * block.stride + x * 8)
        counts.writeUInt32LE(value, ((block.y + y) * 30 + block.x + x) * 4)
        total += value
      }
    block.release?.()
  }
  assert.equal(total, 448316)
  assert.equal(
    sha().update(counts).digest('hex'),
    '6d0b2356dd957ec3fb16087d9e4c4e0ec01bb75049630e40dba47d4b6113e823',
  )
  await doc.close?.()
  console.log('ok', primary.name, total, 'counts in 900 pixels')
}

{
  // This independent RAW fixture has no original XML. Only the scan shape
  // and file name are supplied here. Do not infer instrument calibration.
  const raw = await resource(
    'empad_v1.raw',
    '1ebcd484eaa0c636a50c49dd61ceca66235e631b952545f7fad41da981bbdeff',
  )
  const header =
    '<root><type>scan</type><pix_x>2</pix_x><pix_y>2</pix_y><raw_file filename="empad_v1.raw"/></root>'
  const doc = await empadReader.open({
    primary: {
      id: 'xml',
      name: 'scan.xml',
      source: new MemorySource(new TextEncoder().encode(header)),
    },
    companions: {
      async resolve(request) {
        return request.kind === 'relative-name' && request.name === raw.name ? raw : undefined
      },
    },
  })
  const dataset = await doc.openDataset('diffraction')
  const samples = sha()
  for (let frame = 0; frame < 4; frame++) {
    for await (const block of dataset.readPlane({
      displayAxes: ['kx', 'ky'],
      fixedIndices: [
        { axisId: 'scanX', index: frame % 2 },
        { axisId: 'scanY', index: Math.floor(frame / 2) },
      ],
    })) {
      samples.update(block.data)
      block.release?.()
    }
  }
  assert.equal(
    samples.digest('hex'),
    '8c8f854954ea3167a041b1dae81d6aa0bc861190a1748e76ff0b0798c0c492e7',
  )
  // NumPy sum over [:, :, 45:48, 73:78] after dropping the two footer rows.
  const map = reduceVirtualDetector(dataset, {
    detectorAxes: ['kx', 'ky'],
    scanAxes: ['scanX', 'scanY'],
    x: 73,
    y: 45,
    width: 5,
    height: 3,
    reduction: 'sum',
  })
  let positions = 0
  for await (const block of map.readPlane({ displayAxes: ['scanX', 'scanY'], fixedIndices: [] })) {
    const values = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let y = 0; y < block.height; y++)
      for (let x = 0; x < block.width; x++) {
        assert.equal(values.getFloat64(y * block.stride + x * 8), 6.677958369255066)
        positions++
      }
    block.release?.()
  }
  assert.equal(positions, 4)
  await doc.close?.()
  console.log('ok', raw.name, 'four detector patterns and virtual detector sums with synthetic XML')
}

{
  const primary = await resource(
    'aelta.cube',
    'b2fea6a96cef900ccac9dba8151528e45f6d87f0a77e30857063fbb703f8ce0c',
  )
  const doc = await gaussianCubeReader.open({ primary })
  const field = await doc.openDataset('field')
  assert.partialDeepStrictEqual(field.descriptor.metadata, {
    gaussianCube: {
      origin: [0, 1.2, 0],
      gridVectors: [
        [1.8626, 0.1, 0],
        [0, 1.8626, 0],
        [0, 0, 1.8626],
      ],
      lengthUnit: 'bohr',
    },
  })
  const values: number[] = []
  for await (const block of field.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [{ axisId: 'z', index: 2 }],
    x: 2,
    y: 1,
    width: 1,
    height: 1,
  })) {
    values.push(new DataView(block.data.buffer, block.data.byteOffset).getFloat64(0))
    block.release?.()
  }
  assert.deepEqual(values, [0.00420631])
  await doc.close?.()
  console.log('ok', primary.name, 'skewed lattice and field value at (2, 1, 2)')
}
