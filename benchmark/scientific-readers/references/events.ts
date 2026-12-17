import { createEvt3Reader, evt3Reader } from '../../../src/scientific/readers/evt3.ts'
import type { Reference } from './reference.ts'

const full: Reference = {
  folder: 'evt3',
  files: [
    {
      name: 'evt3.raw',
      url: 'https://raw.githubusercontent.com/neuromorphicsystems/faery/084894bf85a6390a1ca6394e34c9ba9ef6c8317d/tests/data/evt3.raw',
      sha256: '8eca19cd8f0580ae939490484a023d858192a4c102b6649d8f5e19a62cb77ad3',
    },
  ],
  reader: evt3Reader,
  dataset: 'all',
  oracle:
    'Faery 0.7.1 evt.Decoder and NumPy 2.3.5 bincount of x + 1280*y for all 1,218,618 CD events. Hash the 720 by 1280 array as big-endian uint32.',
  selection: { displayAxes: ['x', 'y'], fixedIndices: [] },
  sampleType: 'uint32',
  expected: 'f39abcb25a0e67173da4a26545e3fe62b086e397b81cff72a2f76fb70fe17754',
}

const on: Reference = {
  ...full,
  reader: createEvt3Reader({ timeWindow: { fromUs: 16_600_000, toUs: 16_800_000 } }),
  dataset: 'on-16600000-16800000',
  oracle:
    'Faery 0.7.1 evt.Decoder and NumPy 2.3.5. Count the 5,385 ON events from 16,600,000 to 16,800,000 µs inclusive across the 24-bit rollover. Crop [253:256,543:548].',
  selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 543, y: 253, width: 5, height: 3 },
  expected: [0, 1, 8, 11, 10, 4, 7, 17, 11, 6, 2, 7, 14, 16, 8],
}

export const events: readonly Reference[] = [
  full,
  on,
  {
    ...on,
    dataset: 'off-16600000-16800000',
    oracle:
      'Faery 0.7.1 evt.Decoder and NumPy 2.3.5. Count the 7,557 OFF events from 16,600,000 to 16,800,000 µs inclusive across the 24-bit rollover. Crop [253:256,543:548].',
    expected: [0, 2, 12, 14, 11, 1, 2, 16, 11, 7, 0, 4, 6, 14, 8],
  },
]
