import { createDicomSeriesReader } from '../../../src/scientific/readers/dicom.ts'
import type { Reference } from './reference.ts'

// TCIA CPTAC-SAR, DOI 10.7937/TCIA.2019.9bt23r95. The three images are
// de-identified and the archive is accompanied by CITATION.txt and LICENSE.txt.
const archive =
  'https://raw.githubusercontent.com/pyvista/vtk-data/5a3de12d34c24aa5dd5e5db1cbc2defebc0d4da3/Data/DICOM_Stack/data.zip'
const mr = {
  folder: 'dicom-series',
  files: [
    {
      name: '1-2.dcm',
      url: archive,
      sha256: '5d934b1f04fa5b10fc7e987fa000e6bcc685a37d938fb0f3078c37b2246d83d3',
    },
    {
      name: '1-1.dcm',
      url: archive,
      sha256: '707ecfb6c95c1b0ee4f40680fc72f4b0fdacce7244b99635ca5caae6ceca4baa',
    },
    {
      name: '1-3.dcm',
      url: archive,
      sha256: '6a49fc0879ed17fd65bfab5bb4c9911490f2d658150f95630126f48037417d3c',
    },
  ],
  reader: createDicomSeriesReader({ fileNames: ['1-1.dcm', '1-3.dcm'] }),
  dataset: 'volume',
  sampleType: 'uint16' as const,
}
const ct =
  'https://raw.githubusercontent.com/pydicom/pydicom/7b14ec4e51e9092720bfa66f24757007d3bc20ed/src/pydicom/data/test_files/dicomdirtests/77654033/CT2/'
export const series: readonly Reference[] = [
  {
    ...mr,
    oracle:
      'Extract data/1-*.dcm directly into dicom-series/. ITK-Wasm image-io 1.6.1 GDCM gives patient Z positions 0, 12 and -12 mm in the supplied order. Read row 272 in ascending physical order across the three MR slices.',
    selection: {
      displayAxes: ['x', 'z'],
      fixedIndices: [{ axisId: 'y', index: 272 }],
      x: 260,
      y: 0,
      width: 3,
      height: 3,
    },
    expected: [286, 298, 293, 266, 263, 257, 308, 309, 275],
  },
  {
    ...mr,
    oracle:
      'Extract data/1-*.dcm directly into dicom-series/. ITK-Wasm GDCM identifies 1-1.dcm as the final slice at +12 mm. Hash its entire 512 × 512 image as big-endian uint16.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [{ axisId: 'z', index: 2 }] },
    expected: '8e88b44632422aa4c23b93984d36e567c18814727676dc2d907da6f30de91fcd',
  },
  {
    folder: 'dicom-series',
    files: [
      {
        name: '17196',
        url: `${ct}17196`,
        sha256: 'e4796e51480a8c73ed717c3300d7384ec92d63e6322edd080d33665ab37365f0',
      },
      {
        name: '17136',
        url: `${ct}17136`,
        sha256: '5b2d0734bfd387e93aea75cf5cdb73a5670cf5914937de636ff69ef5dc720573',
      },
      {
        name: '17166',
        url: `${ct}17166`,
        sha256: '049b221c9b2ee9a4bdd843dddf561dce1db9ad1924f1b83d87bc3c6e74cc9ab7',
      },
    ],
    reader: createDicomSeriesReader({ fileNames: ['17136', '17166'] }),
    dataset: 'volume',
    sampleType: 'int16',
    oracle:
      'ITK-Wasm image-io 1.6.1 GDCM decodes the de-identified pydicom CT instances as rescaled int32. Order by physical Z from 103.019997 to 105.519997 mm at 1.25 mm intervals. Add 1024 to recover stored values in column 8.',
    selection: {
      displayAxes: ['y', 'z'],
      fixedIndices: [{ axisId: 'x', index: 8 }],
      x: 7,
      y: 0,
      width: 3,
      height: 3,
    },
    expected: [1365, 1408, 1440, 2497, 2483, 2467, 1961, 1978, 1997],
  },
]
