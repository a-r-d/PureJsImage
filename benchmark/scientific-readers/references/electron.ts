import { createEerReader } from '../../../src/scientific/readers/eer.ts'
import type { Reference } from './reference.ts'

const falcon4 = {
  name: 'falcon4.eer',
  url: 'https://ftp.ebi.ac.uk/empiar/world_availability/10973/data/Images-Disc1/GridSquare_2811583/Data/FoilHole_2851198_Data_2816361_2816363_20210904_123726_EER.eer',
  sha256: 'fa2fef7f2747d5f0e3af8709c5d9116f7043455df9f51f6caa20cd0b0d7a4fde',
}

export const electron: readonly Reference[] = [
  {
    folder: 'eer',
    files: [falcon4],
    reader: createEerReader({ framesPerGroup: 32 }),
    dataset: 'events',
    oracle:
      'Save the EMPIAR-10973 movie as falcon4.eer. With tifffile 2025.10.16 read the first strip from each page [32:64]. Use imagecodecs 2026.11.11 eer_decode(data, (4096,4096), 7, 2, 2, out=counts) to accumulate into a zeroed uint16 image. Keep detector orientation and select [1234:1237,2678:2688].',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'group', index: 1 }],
      x: 2678,
      y: 1234,
      width: 10,
      height: 3,
    },
    sampleType: 'uint16',
    expected: [
      1, 0, 1, 2, 0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 1, 2, 0, 0, 0, 1, 0, 0, 1, 2, 1, 0,
    ],
  },
  {
    folder: 'eer',
    files: [falcon4],
    reader: createEerReader({ framesPerGroup: 2, superResolution: 4 }),
    dataset: 'events',
    oracle:
      'Use the same EMPIAR-10973 movie. Decode the first two strips from pages 0 and 1 with imagecodecs 2026.11.11 eer_decode(data, (16384,16384), 7, 2, 2, superres=2, out=counts). Hash counts[:8,:4096] as row-major big-endian uint16. The crop contains 31 events.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'group', index: 0 }],
      x: 0,
      y: 0,
      width: 4096,
      height: 8,
    },
    sampleType: 'uint16',
    expected: '6fffb0f2837a3e7c8c9b96b79ec4a8549c1f71863e2a440b4c5c33274696a792',
  },
]
