import { sentinel1Reader } from '../../../src/scientific/readers/sentinel1.ts'
import type { Reference } from './reference.ts'

const source =
  'https://sentinel-s1-l1c.s3.eu-central-1.amazonaws.com/GRD/2019/1/1/EW/DH/S1A_EW_GRDM_1SDH_20190101T051326_20190101T051342_025279_02CBC3_AF90'
const files = [
  {
    name: 'grdm.SAFE/manifest.safe',
    url: `${source}/manifest.safe`,
    sha256: '3c3172870abace0b048854423432191a528708bbc0fa92df576f2bba1b110e6e',
  },
  {
    name: 'grdm.SAFE/annotation/s1a-ew-grd-hh-20190101t051326-20190101t051342-025279-02cbc3-001.xml',
    url: `${source}/annotation/ew-hh.xml`,
    sha256: '2ac117607c6dfc96fcfba9c132a6e54e947cb2d23e74b088b1bfaba06db8f283',
  },
  {
    name: 'grdm.SAFE/annotation/s1a-ew-grd-hv-20190101t051326-20190101t051342-025279-02cbc3-002.xml',
    url: `${source}/annotation/ew-hv.xml`,
    sha256: 'c786abd0268f5940c622d65def91ff3048d7590fbf30a2f0a1a675cfcc2553c3',
  },
  {
    name: 'grdm.SAFE/measurement/s1a-ew-grd-hh-20190101t051326-20190101t051342-025279-02cbc3-001.tiff',
    url: `${source}/measurement/ew-hh.tiff`,
    sha256: 'c26473089d0b119c6f3ce0ae6fac84e5762d1423740df9b32c45d6c3a56926ca',
  },
  {
    name: 'grdm.SAFE/measurement/s1a-ew-grd-hv-20190101t051326-20190101t051342-025279-02cbc3-002.tiff',
    url: `${source}/measurement/ew-hv.tiff`,
    sha256: '69bdf4975d61b6f8bd12c896f56cda7998b420da8d1851df115b317e578fd53d',
  },
]

export const satellite: readonly Reference[] = [
  {
    folder: 'sentinel1',
    files,
    reader: sentinel1Reader,
    dataset: 'HH',
    oracle:
      'Restore the short AWS filenames to the paths listed in manifest.safe. GDAL 3.10.3 SAFE band 1, raw digital numbers across four TIFF tiles.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 5119, y: 1023, width: 3, height: 2 },
    sampleType: 'uint16',
    expected: [209, 273, 371, 228, 259, 325],
  },
  {
    folder: 'sentinel1',
    files,
    reader: sentinel1Reader,
    dataset: 'HV',
    oracle:
      'Restore the short AWS filenames to the paths listed in manifest.safe. GDAL 3.10.3 SAFE band 2, raw digital numbers across four TIFF tiles.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 5119, y: 1023, width: 3, height: 2 },
    sampleType: 'uint16',
    expected: [71, 69, 62, 59, 60, 60],
  },
]
