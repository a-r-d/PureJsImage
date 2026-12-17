import { grib2Reader } from '../../../src/scientific/readers/grib2.ts'
import { nexradLevel2Reader } from '../../../src/scientific/readers/nexrad-level2.ts'
import type { Reference } from './reference.ts'

const cfgrib =
  'https://raw.githubusercontent.com/ecmwf/cfgrib/86cf6c29c4239b347162c900c3141df3d7557902/tests/sample-data/'

export const weather: readonly Reference[] = [
  {
    folder: 'grib2',
    files: [
      {
        name: 'alternate-scanning.grib',
        url: `${cfgrib}alternate-scanning.grib`,
        sha256: '448c77b8fd070fa508337a28b5e5cb0878343fe2422de9c0cb4e409aa556e3a4',
      },
    ],
    reader: grib2Reader,
    dataset: 'field/0',
    oracle:
      'Use ecCodes 2.41 grib_set -s swapScanningAlternativeRows=1 to put the 2 m temperature field in regular row order. With grib_get_data -F %.17g select the first four longitudes in each of the first three rows.',
    selection: {
      displayAxes: ['longitude', 'latitude'],
      fixedIndices: [],
      x: 0,
      y: 0,
      width: 4,
      height: 3,
    },
    sampleType: 'float64',
    expected: [
      289.282958984375, 289.282958984375, 289.532958984375, 289.282958984375, 289.282958984375,
      289.282958984375, 289.282958984375, 289.282958984375, 289.032958984375, 289.032958984375,
      289.032958984375, 289.032958984375,
    ],
  },
  {
    folder: 'grib2',
    files: [
      {
        name: 'hpa_and_pa.grib',
        url: `${cfgrib}hpa_and_pa.grib`,
        sha256: '3aa09d4b1c87a7c40b00d06c13e26b65b4ffabfd942a15a6ff187183187c635b',
      },
    ],
    reader: grib2Reader,
    dataset: 'field/1',
    oracle:
      'Read the second ECMWF pressure-level forecast (10 Pa, 12-hour lead) with ecCodes 2.41 grib_get_data -F %.17g. Select rows [22:25] and columns [21:25] from the 72 × 37 temperature grid.',
    selection: {
      displayAxes: ['longitude', 'latitude'],
      fixedIndices: [],
      x: 21,
      y: 22,
      width: 4,
      height: 3,
    },
    sampleType: 'float64',
    expected: [
      231.14874458312988, 231.59984397888184, 231.66229820251465, 231.21349716186523,
      232.06491470336914, 230.86252403259277, 231.68037605285645, 232.1618194580078,
      233.83286094665527, 233.16475868225098, 234.13953018188477, 233.52429389953613,
    ],
  },
  {
    folder: 'grib2',
    files: [
      {
        name: 'scanning_mode_with_bitmap.grib2',
        url: 'https://raw.githubusercontent.com/jswhit/pygrib/e097167c8ee8ed98c84efa55352e29015f849cf8/sampledata/scanning_mode_with_bitmap.grib2',
        sha256: 'dd0aeba3ae963120fbe09ef989f76db3c3a52dacb7e7e09169349ec28fd0745c',
      },
    ],
    reader: grib2Reader,
    dataset: 'field/0',
    oracle:
      'Run ecCodes 2.41 grib_get_data -m NaN on the pygrib column-major bitmap fixture. Arrange the six samples by ascending latitude then longitude.',
    selection: {
      displayAxes: ['longitude', 'latitude'],
      fixedIndices: [],
      x: 0,
      y: 0,
      width: 2,
      height: 3,
    },
    sampleType: 'float64',
    expected: [NaN, 3, 1, 4, 2, 5],
  },
  {
    folder: 'nexrad',
    files: [
      {
        name: 'KLBB20160601_150025_V06',
        url: 'https://raw.githubusercontent.com/openradar/open-radar-data/012b4d52fa65ef778980cfe8ebfdb77b3ab87803/data/KLBB20160601_150025_V06',
        sha256: 'b5b8639605a0c88be1ed1f1941333304e559fcf31f8ca3c98aac1520c9896914',
      },
    ],
    reader: nexradLevel2Reader,
    dataset: 'sweep/1/REF',
    oracle:
      'Decompress the first seven signed-length archive records with Python bz2. In the first elevation, find DREF in each message 31 radial and skip the 28-byte moment header. Select raw gate codes [358:361, 302:310] across two bzip2 records.',
    selection: {
      displayAxes: ['range', 'azimuth'],
      fixedIndices: [],
      x: 302,
      y: 358,
      width: 8,
      height: 3,
    },
    sampleType: 'uint8',
    expected: [
      77, 77, 77, 79, 86, 93, 93, 91, 82, 91, 85, 83, 93, 83, 82, 86, 68, 94, 84, 83, 82, 78, 75,
      92,
    ],
  },
]
