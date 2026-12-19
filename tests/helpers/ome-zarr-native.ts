import { createContiguousArrayDataset } from '../../src/scientific/readers/interchange-shared.ts'
import { MemorySource } from '../../src/source.ts'

// Little-endian source. Rotate the words on each plane to catch C/Z swaps
// and reversed Z. Keep NaNs as words so JS never canonicalizes a payload.
const words = {
  uint16: [0, 65535, 1, 32768, 32767, 128, 255, 256, 257, 0x1234, 0xabcd, 0x8001],
  float32: [
    0, 0x80000000, 1, 0x80000001, 0x7fc00042, 0x7fa00037, 0x7f800000, 0xff800000, 0x3f800000,
    0xbf000000, 0x7f7fffff, 0xffc01234,
  ],
}

export function nativeStack(type: keyof typeof words) {
  const input = words[type]
  const bytes = new Uint8Array(6 * input.length * (type === 'float32' ? 4 : 2))
  const view = new DataView(bytes.buffer)
  const planes: number[][] = []
  for (let p = 0; p < 6; p++) {
    const plane = input.slice(p).concat(input.slice(0, p))
    planes.push(plane)
    for (const [i, value] of plane.entries()) {
      const position = p * input.length + i
      if (type === 'float32') view.setUint32(position * 4, value, true)
      else view.setUint16(position * 2, value, true)
    }
  }
  const dataset = createContiguousArrayDataset({
    source: new MemorySource(bytes),
    dataOffset: 0,
    sourceSampleType: type,
    sourceLittleEndian: true,
    noDataValue: type === 'float32' ? -0 : 65535,
    axes: [
      {
        id: 'x',
        kind: 'space',
        unit: 'nm',
        length: 4,
        coordinates: { type: 'linear', origin: 5, step: 2 },
      },
      {
        id: 'y',
        kind: 'space',
        unit: 'nm',
        length: 3,
        coordinates: { type: 'linear', origin: -7, step: 3 },
      },
      {
        id: 'z',
        kind: 'space',
        unit: 'nm',
        length: 2,
        coordinates: { type: 'linear', origin: 6, step: -4 },
      },
      {
        id: 'c',
        kind: 'channel',
        length: 3,
        coordinates: { type: 'index' },
        entries: [
          { name: 'A', color: -2147483648 },
          { name: 'B', color: 255 },
          { name: 'C', color: 0xffffffff },
        ],
      },
    ],
    components: [{ id: 'value', kind: 'scalar' }],
    limits: { maxReadOperations: 16, maxRegionBytes: 64, rowsPerBlock: 1 },
  })
  return { dataset, planes }
}
