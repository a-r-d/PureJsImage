import { createHash } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type GeneratedScientificFixture,
  generatedScientificFixtures,
} from './generated-fixtures.ts'
import { instrumentCases } from './instrument-cases.ts'
import type { PreparedFixture, PreparedResource } from './types.ts'

const benchmarkDirectory = dirname(fileURLToPath(import.meta.url))
const repositoryDirectory = dirname(dirname(benchmarkDirectory))
const generatedDirectory = join(benchmarkDirectory, '.tmp', 'scientific-readers-fixtures')

interface ResourceDefinition {
  readonly id: string
  readonly name: string
  readonly relativePath: string
}

interface FixtureDefinition {
  readonly id: string
  readonly realResources?: readonly ResourceDefinition[]
  readonly realPayloadRanges?: PreparedFixture['payloadRanges']
  readonly realRepresentative?: boolean
  readonly generatedKey?: keyof typeof generatedScientificFixtures
  readonly generatedRepresentative?: boolean
  readonly provenance: string
  readonly supportBoundary: string
  readonly expectedOracle: string
}

const resource = (id: string, relativePath: string): ResourceDefinition => ({
  id,
  name: relativePath.split('/').at(-1) ?? relativePath,
  relativePath,
})

// Preserve object paths so that each Zarr array resolves its own metadata and chunks.
const skyChunks: string[] = []
for (let frequency = 0; frequency < 3; frequency++) {
  for (let polarization = 0; polarization < 2; polarization++) {
    for (let l = 0; l < 2; l++) skyChunks.push(`SKY/0.${frequency}.${polarization}.${l}.0`)
  }
}
const skyResources: ResourceDefinition[] = [
  '.zgroup',
  '.zattrs',
  'SKY/.zarray',
  'SKY/.zattrs',
  ...['time', 'frequency', 'polarization', 'l', 'm'].flatMap((axis) => [
    `${axis}/.zarray`,
    `${axis}/.zattrs`,
    `${axis}/0`,
  ]),
  ...skyChunks,
].map((name) => ({
  id: name === '.zgroup' ? 'primary' : name,
  name,
  relativePath: `tests/fixtures/astro-zarr/sky.zarr/${name}`,
}))

const containerFixture = (
  reader: string,
  file: string,
  supportBoundary: string,
  firstPixels: string,
  name = file,
): FixtureDefinition => ({
  id: `container-${reader}`,
  realResources: [
    { id: 'primary', name, relativePath: `tests/fixtures/scientific-containers/${file}` },
  ],
  realRepresentative: false,
  provenance: 'Synthetic file described in tests/fixtures/scientific-containers/README.md.',
  supportBoundary,
  expectedOracle: `The first two pixels of the first plane are ${firstPixels}.`,
})

const definitions: readonly FixtureDefinition[] = [
  ...instrumentCases.map(({ reader, name, generate, expectedOracle }): FixtureDefinition => {
    const id = `instrument-${reader}`
    const root = 'tests/fixtures/scientific-containers/'
    return {
      id,
      ...(generate
        ? { generatedKey: id, generatedRepresentative: false }
        : {
            realResources: [
              resource('primary', root + name),
              ...(reader === 'arina' ? [resource('data', `${root}arina_data.h5`)] : []),
            ],
            realRepresentative: false,
          }),
      provenance: generate
        ? 'Synthetic data from tests/helpers/instrument-arrays.ts.'
        : 'Synthetic data described in tests/fixtures/scientific-containers/README.md.',
      supportBoundary: `Small ${reader} numeric selection.`,
      expectedOracle,
    }
  }),
  {
    id: 'container-mirax',
    realResources: [
      {
        id: 'primary',
        name: 'scan.mrxs',
        relativePath: 'tests/fixtures/scientific-containers/mirax-example/scan.mrxs',
      },
      {
        id: 'data1',
        name: 'scan/Slidedat.ini',
        relativePath: 'tests/fixtures/scientific-containers/mirax-example/scan/Slidedat.ini',
      },
      {
        id: 'data2',
        name: 'scan/Index.dat',
        relativePath: 'tests/fixtures/scientific-containers/mirax-example/scan/Index.dat',
      },
      {
        id: 'data3',
        name: 'scan/Data0000.dat',
        relativePath: 'tests/fixtures/scientific-containers/mirax-example/scan/Data0000.dat',
      },
    ],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'MIRAX MRXS first plane.',
    expectedOracle:
      'At (13, 3), the first two pixels are [40, 40, 40, 255] and [180, 180, 180, 255].',
  },
  {
    id: 'container-ventana',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/joints.bif')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Ventana BIF first plane.',
    expectedOracle: 'At (13, 1), the first two pixels are [13, 1, 40] and [18, 1, 40].',
  },
  {
    id: 'container-sentinel1',
    realResources: [
      {
        id: 'primary',
        name: 'manifest.safe',
        relativePath: 'tests/fixtures/scientific-containers/synthetic.SAFE/manifest.safe',
      },
      {
        id: 'data1',
        name: 'annotation/s1a-iw-grd-vv.xml',
        relativePath:
          'tests/fixtures/scientific-containers/synthetic.SAFE/annotation/s1a-iw-grd-vv.xml',
      },
      {
        id: 'data2',
        name: 'annotation/s1a-iw-grd-vh.xml',
        relativePath:
          'tests/fixtures/scientific-containers/synthetic.SAFE/annotation/s1a-iw-grd-vh.xml',
      },
      {
        id: 'data3',
        name: 'measurement/s1a-iw-grd-vv.tiff',
        relativePath:
          'tests/fixtures/scientific-containers/synthetic.SAFE/measurement/s1a-iw-grd-vv.tiff',
      },
      {
        id: 'data4',
        name: 'measurement/s1a-iw-grd-vh.tiff',
        relativePath:
          'tests/fixtures/scientific-containers/synthetic.SAFE/measurement/s1a-iw-grd-vh.tiff',
      },
    ],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Sentinel-1 SAFE first plane.',
    expectedOracle: 'At (1, 1), the first two pixels are 6 and 7.',
  },
  {
    id: 'container-eer',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/falcon.eer')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Cryo-EM EER group 0.',
    expectedOracle: 'At (0, 0), the first two pixels are 1 and 1.',
  },
  {
    id: 'container-dicom-wsi',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/tiled-slide.dcm')],
    realRepresentative: false,
    provenance:
      'Synthetic native RGB DICOM volume described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'TILED_FULL, second optical path and focal plane.',
    expectedOracle: 'At (2, 1), the first two pixels are [132, 12, 21] and [133, 13, 21].',
  },
  {
    id: 'container-oir',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/fluo.oir')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Olympus OIR channel 1, z 1, time 1.',
    expectedOracle: 'At (0, 0), the first two pixels are 1110 and 1111.',
  },
  {
    id: 'container-nexrad-level2',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/radar.ar2v')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'NEXRAD Level II first plane.',
    expectedOracle: 'At (1, 0), the first two pixels are 1 and 60.',
  },
  {
    id: 'container-isis3',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/surface.cub')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'USGS ISIS3 band 1.',
    expectedOracle: 'At (1, 1), the first two pixels are 111 and 112.',
  },
  containerFixture('sfrm', 'detector.sfrm', 'Bruker SFRM first plane.', '-5 and 33'),
  {
    id: 'container-mar345',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/detector.mar3450')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'MAR345 first plane.',
    expectedOracle: 'At (1, 1), the first two pixels are 100000 and 10.',
  },
  containerFixture('metropro', 'phase.dat', 'Zygo MetroPro DAT first plane.', '100 and 101'),
  {
    id: 'container-zarr',
    realResources: [
      {
        id: 'primary',
        name: 'zarr.json',
        relativePath: 'tests/fixtures/scientific-containers/sample-array.zarr/zarr.json',
      },
      {
        id: 'data1',
        name: 'c/0/0/0',
        relativePath: 'tests/fixtures/scientific-containers/sample-array.zarr/c/0/0/0',
      },
      {
        id: 'data2',
        name: 'c/0/0/1',
        relativePath: 'tests/fixtures/scientific-containers/sample-array.zarr/c/0/0/1',
      },
      {
        id: 'data3',
        name: 'c/1/0/0',
        relativePath: 'tests/fixtures/scientific-containers/sample-array.zarr/c/1/0/0',
      },
      {
        id: 'data4',
        name: 'c/1/0/1',
        relativePath: 'tests/fixtures/scientific-containers/sample-array.zarr/c/1/0/1',
      },
    ],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Zarr dim0 1.',
    expectedOracle: 'At (2, 1), the first two pixels are 107 and 108.',
  },
  containerFixture('jpk', 'height.jpk', 'JPK image TIFF first plane.', '-3 and 0'),
  containerFixture('nid', 'paired.nid', 'Nanosurf NID first plane.', '1 and 2'),
  {
    id: 'container-dsn6',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/density.dsn6')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'DSN6 / BRIX z 0.',
    expectedOracle: 'At (0, 0), the first two pixels are -10 and -9.5.',
  },
  {
    id: 'container-vicar',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/multiband.vic')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'VICAR band 1.',
    expectedOracle: 'At (1, 1), the first two pixels are 111 and 112.',
  },
  {
    id: 'container-grib2',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/weather.grib2')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'GRIB2 first plane.',
    expectedOracle: 'At (2, 0), the first two pixels are 271.5 and 272.',
  },
  {
    id: 'container-pds3',
    realResources: [
      resource('primary', 'tests/fixtures/scientific-containers/lunar.lbl'),
      resource('data1', 'tests/fixtures/scientific-containers/lunar.img'),
    ],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'NASA PDS3 band 1.',
    expectedOracle: 'At (1, 1), the first two pixels are 111 and 112.',
  },
  containerFixture('evt3', 'events.raw', 'Prophesee EVT3 first plane.', '3 and 2'),
  {
    id: 'container-dv',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/stack.dv')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'DeltaVision DV channel 1, z 1, time 1.',
    expectedOracle: 'At (0, 0), the first two pixels are 1110 and 1111.',
  },
  {
    id: 'container-neuroglancer',
    realResources: [
      {
        id: 'primary',
        name: 'info',
        relativePath: 'tests/fixtures/scientific-containers/sample.precomputed/info',
      },
      {
        id: 'data1',
        name: 'full/2-5_-1-2_0-2',
        relativePath: 'tests/fixtures/scientific-containers/sample.precomputed/full/2-5_-1-2_0-2',
      },
      {
        id: 'data2',
        name: 'full/5-6_-1-2_0-2',
        relativePath: 'tests/fixtures/scientific-containers/sample.precomputed/full/5-6_-1-2_0-2',
      },
      {
        id: 'data3',
        name: 'half/1-3_-1-1_0-1',
        relativePath: 'tests/fixtures/scientific-containers/sample.precomputed/half/1-3_-1-1_0-1',
      },
    ],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Neuroglancer precomputed z 1, channel 1.',
    expectedOracle: 'At (2, 1), the first two pixels are 1107 and 1108.',
  },
  {
    id: 'container-n5',
    realResources: [
      {
        id: 'primary',
        name: 'attributes.json',
        relativePath: 'tests/fixtures/scientific-containers/sample.n5/attributes.json',
      },
      {
        id: 'data1',
        name: '0/0/0',
        relativePath: 'tests/fixtures/scientific-containers/sample.n5/0/0/0',
      },
      {
        id: 'data2',
        name: '1/0/0',
        relativePath: 'tests/fixtures/scientific-containers/sample.n5/1/0/0',
      },
    ],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'N5 z 1.',
    expectedOracle: 'At (2, 1), the first two pixels are 107 and 108.',
  },
  {
    id: 'container-segy',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/survey.sgy')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'SEG-Y inline 1.',
    expectedOracle: 'At (1, 1), the first two pixels are 111 and 112.',
  },
  {
    id: 'container-micro-manager',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/positions.ome.tif')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Micro-Manager multipage TIFF channel 0, z 0, time 0.',
    expectedOracle: 'At (0, 0), the first two pixels are 0 and 1.',
  },
  containerFixture(
    'nanoscope',
    'trace.spm',
    'Bruker NanoScope raw images first plane.',
    '1 and -2',
  ),
  containerFixture('gwy', 'session.gwy', 'Gwyddion GWY first plane.', '1 and -2'),
  {
    id: 'container-ebsp',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/scan.ebsp')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Oxford EBSP pattern 2.',
    expectedOracle: 'At (1, 0), the first two pixels are 201 and 202.',
  },
  {
    id: 'container-par-rec',
    realResources: [
      resource('primary', 'tests/fixtures/scientific-containers/dynamics.PAR'),
      resource('data1', 'tests/fixtures/scientific-containers/dynamics.REC'),
    ],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Philips PAR + REC z 1, echo 1, dynamic 1.',
    expectedOracle: 'At (1, 1), the first two pixels are 1161 and 1162.',
  },
  {
    id: 'container-velox-stream',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/velox-stream.emd')],
    realRepresentative: false,
    provenance:
      'Synthetic sparse detector pair described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'First detector, second frame, energy bin 3.',
    expectedOracle: 'The first row is 0, 1.',
  },
  {
    id: 'container-vti',
    realResources: [
      resource('primary', 'tests/fixtures/scientific-containers/grid-compressed.vti'),
    ],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'VTK XML ImageData z 1.',
    expectedOracle: 'At (1, 1), the first two pixels are 18 and 19.',
  },
  containerFixture('opendx', 'regular.dx', 'OpenDX first plane.', '-3 and 7'),
  containerFixture('xsf', 'fields.xsf', 'XCrySDen XSF first plane.', '1 and 2'),
  containerFixture('chgcar', 'charge.chgcar', 'VASP CHGCAR first plane.', '-1 and 0'),
  {
    id: 'container-minc2',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/scales.mnc')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'MINC2 time 1, z 1.',
    expectedOracle: 'At (0, 0), the first two pixels are 144 and 218.',
  },
  {
    id: 'container-afni',
    realResources: [
      resource('primary', 'tests/fixtures/scientific-containers/activation+orig.HEAD'),
      resource('data1', 'tests/fixtures/scientific-containers/activation+orig.BRIK'),
    ],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'AFNI HEAD + BRIK z 1.',
    expectedOracle: 'At (1, 1), the first two pixels are 111 and 112.',
  },
  {
    id: 'container-sif',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/sequence.sif')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Andor SIF frame 2.',
    expectedOracle: 'At (0, 0), the first two pixels are 21 and 22.',
  },
  {
    id: 'container-mat5',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/level5.mat')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'MATLAB Level 5 dim3 1.',
    expectedOracle: 'At (1, 1), the first two pixels are 106 and 107.',
  },
  {
    id: 'container-odim-h5',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/radar.pvol.h5')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'ODIM_H5 radar first plane.',
    expectedOracle: 'At (0, 1), the first two pixels are 10 and 12.',
  },
  containerFixture('ptu', 'events.ptu', 'PicoQuant PTU first plane.', '6 and 8'),
  {
    id: 'container-spe',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/regions.spe')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Princeton Instruments SPE 3 frame 2.',
    expectedOracle: 'At (0, 0), the first two pixels are 21 and 22.',
  },
  {
    id: 'container-mgh',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/anatomy.mgz')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'FreeSurfer MGH / MGZ z 1, frame 1.',
    expectedOracle: 'At (1, 1), the first two pixels are 911 and 912.',
  },
  {
    id: 'container-philips-tiff',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/philips.tiff')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Philips TIFF first plane.',
    expectedOracle: 'At (15, 16), the first two pixels are [25, 36, 76, 255] and [0, 0, 0, 0].',
  },
  {
    id: 'container-h5oina',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/scan.h5oina')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Oxford H5OINA x 1, y 1.',
    expectedOracle: 'At (0, 0), the first two pixels are 40 and 41.',
  },
  {
    id: 'container-scanimage',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/scanimage.tif')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'ScanImage TIFF z 1, channel 1, time 1.',
    expectedOracle: 'At (1, 1), the first two pixels are -1115 and -1116.',
  },
  {
    id: 'container-sdt',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/decay.sdt')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Becker & Hickl SDT delay 15.',
    expectedOracle: 'At (0, 0), the first two pixels are 115 and 215.',
  },
  containerFixture('smv', 'adsc.img', 'ADSC SMV first plane.', '1 and 256'),
  containerFixture('edf', 'frames.edf', 'ESRF EDF first plane.', '1 and 2'),
  {
    id: 'container-flir',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/camera.flir.jpg')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'FLIR radiometric JPEG first plane.',
    expectedOracle: 'At (1, 1), the first two pixels are 17011 and 17012.',
  },
  {
    id: 'container-eiger',
    realResources: [
      resource('primary', 'tests/fixtures/scientific-containers/eiger_master.h5'),
      resource('data1', 'tests/fixtures/scientific-containers/eiger_data_000001.h5'),
      resource('data2', 'tests/fixtures/scientific-containers/eiger_data_000002.h5'),
    ],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'EIGER NXmx frame 2.',
    expectedOracle: 'At (1, 1), the first two pixels are 211 and 212.',
  },
  {
    id: 'container-pds4',
    realResources: [
      resource('primary', 'tests/fixtures/scientific-containers/mars.xml'),
      resource('data1', 'tests/fixtures/scientific-containers/mars.img'),
    ],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'NASA PDS4 band 1.',
    expectedOracle: 'At (1, 1), the first two pixels are 111 and -32768.',
  },
  containerFixture('scn', 'areas.scn', 'Leica SCN first plane.', '[1, 2, 3] and [4, 5, 6]'),
  {
    id: 'container-lsm',
    realResources: [resource('primary', 'tests/fixtures/scientific-containers/stack.lsm')],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Zeiss LSM z 1, channel 1, time 1.',
    expectedOracle: 'At (1, 1), the first two pixels are 1115 and 1116.',
  },
  containerFixture('nanonis-3ds', 'bias.3ds', 'Nanonis 3DS first plane.', '1 and 2'),
  {
    id: 'container-imzml',
    realResources: [
      resource('primary', 'tests/fixtures/scientific-containers/ions.imzML'),
      resource('data1', 'tests/fixtures/scientific-containers/ions.ibd'),
    ],
    realRepresentative: false,
    provenance: 'Synthetic fixture described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'imzML + IBD mz 0.',
    expectedOracle: 'At (0, 0), the first two pixels are 101 and 102.',
  },
  containerFixture('wdf', 'raman.wdf', 'Complete Y-fast regular Raman map.', '1 and 2'),
  containerFixture(
    'gaussian-cube',
    'field.cube',
    'Signed scalar field on a skewed grid.',
    '-12 and -4',
  ),
  {
    id: 'container-empad',
    realResources: [
      resource('primary', 'tests/fixtures/scientific-containers/scan.empad.xml'),
      resource('data', 'tests/fixtures/scientific-containers/scan_x3_y2.raw'),
    ],
    realRepresentative: false,
    provenance: 'Synthetic scan described in tests/fixtures/scientific-containers/README.md.',
    supportBoundary: 'Rectangular EMPAD scan with two non-image rows per frame.',
    expectedOracle: 'At scan column 2 and row 1, the first two values are 500000.25 and 500001.25.',
  },
  containerFixture('bcf-map', 'bcf-map.bcf', 'Spatial EDS channel 1 in SpectrumData0.', '1 and 2'),
  containerFixture(
    'bcf',
    'image.bcf',
    'Microscope image and summed EDS spectrum in SFS 2.6.',
    '1 and 2',
  ),
  containerFixture(
    'zspy',
    'spectra.zspy',
    'Zarr v2 ZipStore with successive attribute updates.',
    '0 and 1',
  ),
  containerFixture('delmic', 'odemis.h5', 'Delmic temporal spectrum at X = Y = 0.', '0 and 12'),
  containerFixture('hspy', 'spectra.hspy', 'Calibrated HDF5 spectrum image.', '0 and 1'),
  containerFixture('mat', 'matrix.mat', 'Nonsquare MATLAB matrices in column order.', '1 and 2'),
  containerFixture(
    'bdv',
    'volume.bdv.h5',
    'Two time points with two resolution levels.',
    '0 and 1',
  ),
  containerFixture(
    'hdf5',
    'signal.nxs',
    'Chunked uint16 counts in a generic HDF5 file.',
    '0 and 1',
    'arrays.h5',
  ),
  containerFixture('npz', 'numeric.npz', 'Stored numeric NPY members.', '0 and 1'),
  containerFixture('ims', 'pyramid.ims', 'Imaris pyramid with padded rows.', '0 and 1'),
  containerFixture('lif', 'stack.lif', 'LIF v2 byte-aligned channel stack.', '1 and 2'),
  containerFixture('nd2', 'frames.nd2', 'Uncompressed ND2 v3 frames.', '1 and 2'),
  containerFixture(
    'czi',
    'stack.czi',
    'Uncompressed CZI with reversed directory order.',
    '1 and 2',
  ),
  containerFixture('netcdf4', 'climate.nc', 'Raw NetCDF-4 temperature variable.', '0 and 1'),
  containerFixture('nexus', 'signal.nxs', 'Named NXdata counts signal.', '0 and 1'),
  containerFixture('ndpi', 'slide.ndpi', 'Single-strip JPEG slide.', 'both RGB (128, 128, 128)'),
  {
    id: 'gsf-surface',
    realResources: [
      resource('primary', 'docs-astro/public/demo-data/scientific/synthetic-afm.gsf'),
    ],
    generatedKey: 'gsf-generated',
    provenance: 'Repository-generated Gwyddion Simple Field demo surface.',
    supportBoundary: 'Single-resource GSF numeric surface.',
    expectedOracle: 'Descriptor and first selected surface samples must be finite float64 values.',
  },
  {
    id: 'nanonis-afm',
    realResources: [
      resource('primary', 'tests/fixtures/scientific-surface/nanonis-afm-generic4.sxm'),
    ],
    provenance: 'Pinned FAIRmat-NFDI pynxtools-spm Generic 4 AFM fixture.',
    supportBoundary: 'Nanonis SXM maps exposed as labeled planes.',
    expectedOracle: 'First dataset exposes calibrated x/y axes and a readable bounded plane.',
  },
  {
    id: 'igor-wave',
    realResources: [resource('primary', 'tests/fixtures/scientific-surface/asylum-afm-v5.ibw')],
    provenance: 'Pinned AFMReader Asylum Research Igor binary wave fixture.',
    supportBoundary: 'Igor binary waves of supported rank and numeric sample types.',
    expectedOracle: 'First dataset exposes at least two axes and a readable plane.',
  },
  {
    id: 'digital-surf',
    realResources: [
      resource('primary', 'tests/fixtures/scientific-surface/digital-surf-compressed.sur'),
    ],
    provenance: 'Pinned RosettaSciIO compressed Digital Surf test surface.',
    supportBoundary: 'Digital Surf map object with bounded compressed decode.',
    expectedOracle: 'First surface descriptor is calibrated and a bounded plane is readable.',
  },
  {
    id: 'x3p-surface',
    realResources: [resource('primary', 'tests/fixtures/scientific-surface/iso5436-sample1.x3p')],
    provenance: 'Pinned OpenFMC ISO 5436 sample archive.',
    supportBoundary: 'X3P ZIP surface with main.xml and binary data member.',
    expectedOracle: 'First dataset exposes a 4x4 calibrated plane.',
  },
  {
    id: 'envi-hyperspectral',
    realResources: [
      resource('primary', 'docs-astro/public/demo-data/scientific/synthetic-hyperspectral.hdr'),
      resource('data', 'docs-astro/public/demo-data/scientific/synthetic-hyperspectral.bin'),
    ],
    generatedKey: 'envi-generated',
    provenance: 'Repository-generated ENVI hyperspectral demo header and binary pair.',
    supportBoundary: 'ENVI header/data companion pair with bounded band selection.',
    expectedOracle: 'Header and binary resolve as one dataset with a readable band plane.',
  },
  {
    id: 'fits-cube',
    realResources: [
      resource('primary', 'docs-astro/public/demo-data/scientific/synthetic-cube.fits'),
    ],
    provenance: 'Repository-generated FITS cube used by the scientific demo.',
    supportBoundary: 'FITS image HDU numeric cube.',
    expectedOracle: 'Primary image dataset exposes x/y axes and a readable plane.',
  },
  {
    id: 'asdf-observations',
    realRepresentative: false,
    realResources: [resource('primary', 'tests/fixtures/asdf/observations.asdf')],
    realPayloadRanges: {
      primary: [
        [930, 942],
        [996, 1092],
        [1146, 1178],
      ],
    },
    provenance: 'Three synthetic arrays written by Python asdf 6.0.0 and NumPy 2.5.5.',
    supportBoundary: 'Standalone ASDF with uncompressed internal blocks and a nested array.',
    expectedOracle: 'The selected science/cube window contains 1.25, 1.5, 2.25 and 2.5.',
  },
  {
    id: 'xisf-rgb-zlib',
    realRepresentative: false,
    realResources: [resource('primary', 'tests/fixtures/xisf/uint16-rgb-zlib.xisf')],
    realPayloadRanges: { primary: [[4096, 4401]] },
    provenance: 'Synthetic planar RGB image written and reopened by Python xisf 1.0.1.',
    supportBoundary: 'Single shuffled zlib attachment decoded before selecting the RGB region.',
    expectedOracle: 'The 5x3 planar RGB window starts at red 75 and ends at blue 2143.',
  },
  {
    id: 'astro-zarr-sky',
    realRepresentative: false,
    realResources: skyResources,
    realPayloadRanges: Object.fromEntries(skyChunks.map((name) => [name, [[0, 40]] as const])),
    provenance: 'Synthetic Zarr v2 sky group written and reopened by Zarr-Python 3.4.2.',
    supportBoundary: 'Explicit SKY variable with labeled coordinates and Blosc-compressed chunks.',
    expectedOracle:
      'The selected 1.419 GHz LL plane contains rows [8, 9.5, 11] and [8.5, 10, 11.5].',
  },
  {
    id: 'mrc-volume',
    generatedKey: 'mrc-generated',
    provenance: 'Deterministic first-party MRC benchmark fixture.',
    supportBoundary: 'MRC mode-1 little-endian 2D volume with MAP signature.',
    expectedOracle: '2x2 int16 plane values are finite and metadata includes cell dimensions.',
  },
  {
    id: 'mrc-medium',
    generatedKey: 'mrc-medium-generated',
    generatedRepresentative: true,
    provenance: 'Deterministic first-party 128 MiB MRC scaling fixture.',
    supportBoundary: 'MRC mode-1 little-endian 8192x8192 native int16 plane.',
    expectedOracle: 'The complete native plane has the expected dimensions, type, and hash.',
  },
  {
    id: 'mrc-large',
    generatedKey: 'mrc-large-generated',
    generatedRepresentative: true,
    provenance: 'Deterministic first-party 512 MiB MRC scaling fixture.',
    supportBoundary: 'MRC mode-1 little-endian 16384x16384 native int16 plane.',
    expectedOracle: 'The complete native plane has the expected dimensions, type, and hash.',
  },
  {
    id: 'cbf-frame',
    generatedKey: 'cbf-generated',
    provenance: 'Deterministic first-party CBF byte-offset benchmark fixture.',
    supportBoundary: 'CBF signed 32-bit little-endian byte-offset detector frame.',
    expectedOracle: '2x2 detector plane decodes to four finite samples.',
  },
  {
    id: 'png-image',
    realResources: [resource('primary', 'benchmark/corpus/files/pngsuite-palette-8.png')],
    provenance: 'Pinned PNG Suite palette sample in the repository corpus.',
    supportBoundary: 'Public PNG scientific-reader adapter backed by the image codec.',
    expectedOracle: 'Image codec adapter exposes a uint8 plane.',
  },
  {
    id: 'jpeg-image',
    realResources: [resource('primary', 'benchmark/corpus/files/wpt-webcodecs-mozjpeg-rgb.jpg')],
    provenance: 'Pinned Web Platform Tests MozJPEG RGB sample.',
    supportBoundary: 'Public JPEG scientific-reader adapter backed by the image codec.',
    expectedOracle: 'Image codec adapter exposes a uint8 plane.',
  },
  {
    id: 'webp-image',
    realResources: [resource('primary', 'benchmark/corpus/files/webp-lossless-tux-386x395.webp')],
    provenance: 'Pinned WebP lossless image corpus sample.',
    supportBoundary: 'Public WebP scientific-reader adapter backed by the image codec.',
    expectedOracle: 'Image codec adapter exposes a uint8 plane.',
  },
  {
    id: 'bmp-image',
    realResources: [resource('primary', 'benchmark/corpus/files/bmpsuite-rgb24.bmp')],
    provenance: 'Pinned BMP Suite RGB24 sample.',
    supportBoundary: 'Public BMP scientific-reader adapter backed by the image codec.',
    expectedOracle: 'Image codec adapter exposes a uint8 plane.',
  },
  {
    id: 'jp2-image',
    realResources: [resource('primary', 'benchmark/corpus/files/jp2/openjpeg-lossless-rgb16.jp2')],
    provenance: 'Pinned OpenJPEG lossless RGB16 JPEG 2000 sample.',
    supportBoundary: 'Public JPEG 2000 scientific-reader adapter backed by the image codec.',
    expectedOracle: 'Image codec adapter exposes a uint8 plane after canonical decode.',
  },
  {
    id: 'ordinary-tiff',
    realResources: [resource('primary', 'benchmark/corpus/files/libtiff-rgb-3c-8b.tiff')],
    provenance: 'Pinned LibTIFF RGB sample.',
    supportBoundary: 'Ordinary TIFF image directory and bounded region reads.',
    expectedOracle: 'First TIFF dataset exposes x/y axes and a readable region.',
  },
  {
    id: 'tiff-medium',
    generatedKey: 'tiff-medium-generated',
    generatedRepresentative: true,
    provenance: 'Deterministic first-party 64 MiB tiled TIFF scaling fixture.',
    supportBoundary: '8192x8192 native uint8 TIFF with 256x256 uncompressed tiles.',
    expectedOracle: 'Twenty deterministic regions preserve dimensions, native type, and hash.',
  },
  {
    id: 'tiff-small-tiles',
    generatedKey: 'tiff-small-tiles-generated',
    generatedRepresentative: true,
    provenance:
      'Deterministic first-party 2048x2048 uint8 TIFF with 64x64 tiles starting after the first 64 KiB source page.',
    supportBoundary: 'Tiled TIFF whose native tiles are smaller than the 64 KiB source page.',
    expectedOracle: 'Selected and random windows preserve dimensions and native uint8 samples.',
  },
  {
    id: 'tiff-large',
    generatedKey: 'tiff-large-generated',
    generatedRepresentative: true,
    provenance: 'Deterministic first-party 256 MiB tiled TIFF scaling fixture.',
    supportBoundary: '16384x16384 native uint8 TIFF with 256x256 uncompressed tiles.',
    expectedOracle: 'Twenty deterministic regions preserve dimensions, native type, and hash.',
  },
  {
    id: 'tiff-bigtiff',
    realResources: [resource('primary', 'benchmark/corpus/files/tiff-bigtiff-rgb16-1024x768.tiff')],
    provenance: 'Pinned first-party BigTIFF RGB16 benchmark fixture.',
    supportBoundary: 'BigTIFF image directory and bounded region reads where supported.',
    expectedOracle:
      'The first BigTIFF directory exposes native RGB16 samples and a readable window.',
  },
  {
    id: 'ome-tiff',
    generatedKey: 'ome-tiff-generated',
    provenance: 'Deterministic first-party OME-XML TIFF benchmark fixture.',
    supportBoundary: 'OME-TIFF single-plane XYZCT image with embedded XML.',
    expectedOracle: 'OME metadata selects the OME reader and exposes x/y/z/channel/time axes.',
  },
  {
    id: 'ome-zarr',
    generatedKey: 'ome-zarr-generated',
    provenance: 'Deterministic first-party OME-NGFF 0.5 / Zarr v3 benchmark fixture.',
    supportBoundary: 'Directory-like OME-Zarr 0.5 image with one uint8 level and regular chunks.',
    expectedOracle: 'The image dataset exposes calibrated x/y axes and a readable 2x2 plane.',
  },
  {
    id: 'ome-zarr-sharded',
    generatedKey: 'ome-zarr-sharded-generated',
    generatedRepresentative: true,
    provenance: 'Deterministic first-party sharded OME-NGFF 0.5 / Zarr v3 range fixture.',
    supportBoundary:
      'Directory-like OME-Zarr 0.5 uint8 image stored as one shard of 16x16 inner chunks.',
    expectedOracle:
      'A 32x32 window inside the shard reads only intersecting inner payloads and the shard index.',
  },
  {
    id: 'ome-zarr-sharded-large',
    generatedKey: 'ome-zarr-sharded-large-generated',
    generatedRepresentative: true,
    provenance: 'Deterministic first-party large sharded OME-NGFF 0.5 / Zarr v3 scaling fixture.',
    supportBoundary:
      'Directory-like OME-Zarr 0.5 uint8 4096x4096 image stored as 16 shards of 256x256 inner chunks.',
    expectedOracle:
      'Random and warm-repeated 512x512 windows read only intersecting shard indexes and inner payloads.',
  },
  {
    id: 'aperio-svs',
    realResources: [resource('primary', 'tests/fixtures/aperio-cmu-1-small-region.svs')],
    provenance: 'Pinned Aperio CMU-1 small-region whole-slide fixture.',
    supportBoundary: 'Aperio SVS tiled pyramid with direct tile/range reads.',
    expectedOracle:
      'Pyramid dataset exposes a bounded readable region without full-source materialization.',
  },
  {
    id: 'digital-micrograph-2d',
    realResources: [resource('primary', 'benchmark/corpus/files/digital-micrograph/test-10.dm4')],
    generatedKey: 'digital-micrograph-generated',
    provenance:
      'Pinned RosettaSciIO DigitalMicrograph 2D test fixture; generated fallback is deterministic.',
    supportBoundary: 'DM3/DM4 numeric 2D image datasets.',
    expectedOracle: 'First supported image dataset exposes a readable 2D plane.',
  },
  {
    id: 'digital-micrograph-4d-stem',
    generatedKey: 'digital-micrograph-4d-generated',
    provenance: 'Deterministic first-party DigitalMicrograph 4D-STEM fixture.',
    supportBoundary: 'Explicit diffraction-image/Data-Order-Swapped 4D STEM semantics.',
    expectedOracle: 'When the fixture is 4D STEM, kx/ky is readable with fixed scan axes.',
  },
  {
    id: 'digital-micrograph-4d-stem-medium',
    generatedKey: 'digital-micrograph-4d-medium-generated',
    generatedRepresentative: true,
    provenance: 'Deterministic first-party 64 MiB DigitalMicrograph 4D-STEM scaling fixture.',
    supportBoundary: '128x128 diffraction patterns over a 64x32 scan grid.',
    expectedOracle: 'Twenty warm diffraction selections preserve 4D-STEM axes and sample hash.',
  },
  {
    id: 'tia-ser-image',
    realResources: [
      resource('primary', 'benchmark/corpus/files/tia-ser/old/64x64x5_TEM_preview_1.ser'),
    ],
    generatedKey: 'tia-ser-image-generated',
    provenance: 'Pinned RosettaSciIO TIA SER image fixture; generated fallback is deterministic.',
    supportBoundary: 'TIA SER image elements exposed as calibrated planes.',
    expectedOracle: 'Image dataset exposes x/y with one fixed element index.',
  },
  {
    id: 'tia-ser-spectrum',
    realResources: [
      resource('primary', 'benchmark/corpus/files/tia-ser/old/16x16-spectrum_image-5x5x1024_1.ser'),
    ],
    generatedKey: 'tia-ser-spectrum-generated',
    provenance:
      'Pinned RosettaSciIO TIA SER spectrum-image fixture; generated fallback is deterministic.',
    supportBoundary: 'TIA SER spectrum image with energy series reads.',
    expectedOracle: 'Spectra dataset exposes x/y/energy and a bounded energy series.',
  },
  {
    id: 'tia-emi',
    realResources: [
      resource('primary', 'benchmark/corpus/files/tia-emi/old/64x64_TEM_images_acquire.emi'),
      resource('ser-1', 'benchmark/corpus/files/tia-emi/old/64x64_TEM_images_acquire_1.ser'),
    ],
    generatedKey: 'tia-emi-generated',
    provenance:
      'Pinned RosettaSciIO TIA EMI/SER companion set; generated fallback is deterministic.',
    supportBoundary: 'EMI metadata with numbered SER companion resolution.',
    expectedOracle:
      'At least one ser-* dataset opens and retains EMI metadata/calibration evidence.',
  },
  {
    id: 'ncem-emd',
    realResources: [resource('primary', 'benchmark/corpus/files/ncem-emd/example_image.emd')],
    generatedKey: 'ncem-generated',
    provenance: 'Pinned RosettaSciIO NCEM EMD image fixture; generated fallback is deterministic.',
    supportBoundary: 'NCEM EMD HDF5 image/spectrum datasets with bounded contiguous reads.',
    expectedOracle: 'First image dataset exposes a readable plane or series according to rank.',
  },
  {
    id: 'hdf5-layout',
    realResources: [resource('primary', 'benchmark/corpus/files/hdf5/h5repack_layout.h5')],
    provenance: 'Pinned HDF5 layout fixture with contiguous and chunked datasets.',
    supportBoundary: 'HDF5 hierarchy plus native int32 contiguous or chunked dataset reads.',
    expectedOracle: 'The dset_contiguous and dset_chunk datasets expose 40x20 int32 samples.',
  },
  {
    id: 'velox-emd',
    realResources: [
      resource('primary', 'benchmark/corpus/files/velox-emd/fei_example_tem_stack.emd'),
    ],
    generatedKey: 'velox-generated',
    provenance: 'Pinned RosettaSciIO Velox EMD image fixture; generated fallback is deterministic.',
    supportBoundary: 'Velox EMD image hierarchy with HDF5 metadata columns.',
    expectedOracle: 'First image dataset exposes a readable plane.',
  },
  {
    id: 'velox-emd-complex',
    realResources: [
      resource('primary', 'benchmark/corpus/files/velox-emd/fei_example_complex_fft.emd'),
    ],
    generatedKey: 'velox-complex-generated',
    provenance:
      'Pinned RosettaSciIO Velox complex FFT fixture; generated fallback is deterministic.',
    supportBoundary: 'Velox EMD complex two-component image samples.',
    expectedOracle: 'Complex dataset preserves two output components and a readable plane.',
  },
  {
    id: 'rpl-raw',
    realResources: [
      resource('primary', 'benchmark/corpus/files/scientific-interchange/sample.rpl'),
      resource('raw', 'benchmark/corpus/files/scientific-interchange/sample.raw'),
    ],
    generatedKey: 'rpl-generated',
    provenance:
      'Pinned RosettaSciIO RPL/RAW interchange pair; generated fallback is deterministic.',
    supportBoundary: 'RPL vector-record header with RAW companion and calibrated depth axis.',
    expectedOracle: 'Depth-fixed x/y plane is readable and the companion is resolved.',
  },
  {
    id: 'emsa-spectrum',
    realResources: [
      resource('primary', 'benchmark/corpus/files/scientific-interchange/compliance.msa'),
    ],
    generatedKey: 'emsa-generated',
    provenance:
      'Pinned ISO 22029 EMSA/MAS compliance spectrum; generated fallback is deterministic.',
    supportBoundary: 'EMSA Y/XY spectra exposed through bounded series reads.',
    expectedOracle: 'Spectral axis calibration is present and a bounded series is readable.',
  },
  {
    id: 'nrrd-raw',
    generatedKey: 'nrrd-raw-generated',
    provenance: 'Deterministic first-party attached NRRD benchmark fixture.',
    supportBoundary: 'NRRD raw encoding with a 2D uchar payload.',
    expectedOracle: '2x2 raw NRRD plane is readable.',
  },
  {
    id: 'nrrd-medium',
    generatedKey: 'nrrd-medium-generated',
    generatedRepresentative: true,
    provenance: 'Deterministic first-party 64 MiB raw NRRD scaling fixture.',
    supportBoundary: '8192x8192 attached raw uint8 NRRD plane.',
    expectedOracle: 'The complete native plane has the expected dimensions, type, and hash.',
  },
  {
    id: 'nrrd-large',
    generatedKey: 'nrrd-large-generated',
    generatedRepresentative: true,
    provenance: 'Deterministic first-party 256 MiB raw NRRD scaling fixture.',
    supportBoundary: '16384x16384 attached raw uint8 NRRD plane.',
    expectedOracle: 'The complete native plane has the expected dimensions, type, and hash.',
  },
  {
    id: 'nrrd-gzip',
    generatedKey: 'nrrd-gzip-generated',
    provenance: 'Deterministic first-party gzip-encoded NRRD benchmark fixture.',
    supportBoundary: 'NRRD gzip encoding with bounded decompression.',
    expectedOracle: '2x2 gzip NRRD plane is readable.',
  },
  {
    id: 'meta-image-mha',
    generatedKey: 'mha-generated',
    provenance: 'Deterministic first-party MetaImage local-payload fixture.',
    supportBoundary: 'MHA LOCAL payload with 2D uchar data.',
    expectedOracle: '2x2 local MetaImage plane is readable.',
  },
  {
    id: 'meta-image-mhd',
    generatedKey: 'mhd-generated',
    provenance: 'Deterministic first-party MetaImage detached-payload fixture.',
    supportBoundary: 'MHD header with an external RAW companion.',
    expectedOracle: 'Detached 2x1 uint16 plane resolves the RAW companion and is readable.',
  },
  {
    id: 'dicom',
    generatedKey: 'dicom-generated',
    provenance: 'Deterministic first-party DICOM Part 10 native grayscale fixture.',
    supportBoundary: 'Explicit VR Little Endian MONOCHROME2 uint8 2x2 image with Pixel Spacing.',
    expectedOracle: 'Stored samples and millimeter X/Y spacing are readable.',
  },
  {
    id: 'nifti',
    generatedKey: 'nifti-generated',
    provenance: 'Deterministic first-party NIfTI-1 benchmark fixture.',
    supportBoundary: 'NIfTI-1 little-endian scaled int16 2D image.',
    expectedOracle: 'Scaled output is readable and spatial calibration is retained.',
  },
  {
    id: 'nifti-medium',
    generatedKey: 'nifti-medium-generated',
    generatedRepresentative: true,
    provenance: 'Deterministic first-party 64 MiB NIfTI-1 scaling fixture.',
    supportBoundary: '8192x4096 uncompressed native int16 NIfTI-1 plane.',
    expectedOracle: 'The complete native plane has the expected dimensions, type, and hash.',
  },
  {
    id: 'nifti-large',
    generatedKey: 'nifti-large-generated',
    generatedRepresentative: true,
    provenance: 'Deterministic first-party 256 MiB NIfTI-1 scaling fixture.',
    supportBoundary: '16384x8192 uncompressed native int16 NIfTI-1 plane.',
    expectedOracle: 'The complete native plane has the expected dimensions, type, and hash.',
  },
  {
    id: 'nifti-gzip',
    generatedKey: 'nifti-gzip-generated',
    provenance: 'Deterministic first-party gzip-wrapped NIfTI benchmark fixture.',
    supportBoundary: 'Gzip-wrapped NIfTI-1 input.',
    expectedOracle: 'Gzip source opens and returns the same selected plane semantics.',
  },
  {
    id: 'npy-c-order',
    generatedKey: 'npy-c-generated',
    provenance: 'Deterministic first-party C-order NPY benchmark fixture.',
    supportBoundary: 'NPY v1 little-endian uint16 C-order array.',
    expectedOracle: 'C-order axes are preserved and a plane is readable.',
  },
  {
    id: 'npy-medium',
    generatedKey: 'npy-medium-generated',
    generatedRepresentative: true,
    provenance: 'Deterministic first-party 64 MiB NumPy NPY scaling fixture.',
    supportBoundary: '8192x4096 C-order little-endian uint16 array.',
    expectedOracle: 'The complete native plane has the expected dimensions, type, and hash.',
  },
  {
    id: 'npy-large',
    generatedKey: 'npy-large-generated',
    generatedRepresentative: true,
    provenance: 'Deterministic first-party 256 MiB NumPy NPY scaling fixture.',
    supportBoundary: '16384x8192 C-order little-endian uint16 array.',
    expectedOracle: 'The complete native plane has the expected dimensions, type, and hash.',
  },
  {
    id: 'npy-fortran-order',
    generatedKey: 'npy-f-generated',
    provenance: 'Deterministic first-party Fortran-order NPY benchmark fixture.',
    supportBoundary: 'NPY v1 little-endian uint16 Fortran-order array.',
    expectedOracle: 'Fortran-order axes are preserved and a plane is readable.',
  },
  {
    id: 'blockfile',
    realResources: [resource('primary', 'benchmark/corpus/files/scientific-interchange/test2.blo')],
    generatedKey: 'blockfile-generated',
    provenance:
      'Pinned RosettaSciIO Merlin blockfile fixture; generated fallback is deterministic.',
    supportBoundary: 'BLO navigation plus bounded diffraction frame reads.',
    expectedOracle: 'A fixed navigation position exposes a readable diffraction plane.',
  },
  {
    id: 'mib',
    generatedKey: 'mib-generated',
    provenance: 'Deterministic first-party Merlin MIB benchmark fixture.',
    supportBoundary: 'MIB header with a small uint8 diffraction frame.',
    expectedOracle: 'MIB frame dataset exposes a readable diffraction plane.',
  },
  {
    id: 'ebsd-ang',
    generatedKey: 'ebsd-ang-generated',
    provenance: 'Deterministic first-party EBSD ANG text benchmark fixture.',
    supportBoundary: 'EBSD ANG grid with orientation and phase columns.',
    expectedOracle: 'ANG map exposes a readable x/y plane.',
  },
  {
    id: 'ebsd-ctf',
    generatedKey: 'ebsd-ctf-generated',
    provenance: 'Deterministic first-party EBSD CTF text benchmark fixture.',
    supportBoundary: 'EBSD CTF grid with orientation and phase columns.',
    expectedOracle: 'CTF map exposes a readable x/y plane.',
  },
]

const definitionById = new Map(definitions.map((definition) => [definition.id, definition]))

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const fixtureHash = (resources: readonly PreparedResource[]): string => {
  const hash = createHash('sha256')
  for (const resource of resources) {
    hash.update(resource.id)
    hash.update(resource.name ?? '')
    hash.update(resource.sha256)
  }
  return hash.digest('hex')
}

const existingFile = async (path: string): Promise<boolean> => {
  try {
    const details = await stat(path)
    return details.isFile()
  } catch {
    return false
  }
}

const realResourcesAvailable = async (definition: FixtureDefinition): Promise<boolean> => {
  if (definition.realResources === undefined) return false
  for (const resource of definition.realResources) {
    if (!(await existingFile(join(repositoryDirectory, resource.relativePath)))) return false
  }
  return true
}

const generatedResources = async (
  definition: FixtureDefinition,
): Promise<
  Readonly<{
    resources: readonly PreparedResource[]
    payloadRanges: Readonly<Record<string, readonly (readonly [number, number])[]>>
  }>
> => {
  if (definition.generatedKey === undefined) {
    throw new Error(`Fixture ${definition.id} has no generated fallback`)
  }
  const factory = generatedScientificFixtures[definition.generatedKey]
  if (factory === undefined) throw new Error(`Missing generated fixture ${definition.generatedKey}`)
  const generated: GeneratedScientificFixture = factory()
  const directory = join(generatedDirectory, definition.id)
  await mkdir(directory, { recursive: true })
  const resources: PreparedResource[] = []
  const payloadRanges: Record<string, readonly (readonly [number, number])[]> = {}
  for (const [index, entry] of generated.resources.entries()) {
    const path = join(
      directory,
      `${String(index).padStart(2, '0')}-${entry.name.replaceAll('/', '_')}`,
    )
    await writeFile(path, entry.bytes)
    resources.push(
      Object.freeze({
        id: index === 0 ? 'primary' : `companion-${index}`,
        name: entry.name,
        path,
        sha256: sha256(entry.bytes),
        sizeBytes: entry.bytes.byteLength,
      }),
    )
    const ranges = generated.payloadRanges[entry.name]
    if (ranges !== undefined) payloadRanges[index === 0 ? 'primary' : `companion-${index}`] = ranges
  }
  return Object.freeze({
    resources: Object.freeze(resources),
    payloadRanges: Object.freeze(payloadRanges),
  })
}

const realPreparedResources = async (
  definition: FixtureDefinition,
): Promise<readonly PreparedResource[]> => {
  const entries = definition.realResources
  if (entries === undefined) throw new Error(`Fixture ${definition.id} has no real resources`)
  const resources: PreparedResource[] = []
  for (const entry of entries) {
    const path = join(repositoryDirectory, entry.relativePath)
    const bytes = await readFile(path)
    resources.push(
      Object.freeze({
        id: entry.id,
        name: entry.name,
        path,
        sha256: sha256(bytes),
        sizeBytes: bytes.byteLength,
      }),
    )
  }
  return Object.freeze(resources)
}

const generatedPayloadRanges = async (
  definition: FixtureDefinition,
  resources: readonly PreparedResource[],
): Promise<Readonly<Record<string, readonly (readonly [number, number])[]>>> => {
  if (definition.generatedKey === undefined) return Object.freeze({})
  const generated = generatedScientificFixtures[definition.generatedKey]?.()
  if (generated === undefined) return Object.freeze({})
  const ranges: Record<string, readonly (readonly [number, number])[]> = {}
  for (const resource of resources) {
    const generatedResource = generated.resources.find((entry) => entry.name === resource.name)
    const resourceRanges =
      generatedResource === undefined ? undefined : generated.payloadRanges[generatedResource.name]
    if (resourceRanges !== undefined) ranges[resource.id] = resourceRanges
  }
  return Object.freeze(ranges)
}

export const scientificFixtureDefinitions = Object.freeze(definitions)

export const prepareScientificFixture = async (fixtureId: string): Promise<PreparedFixture> => {
  const definition = definitionById.get(fixtureId)
  if (definition === undefined) throw new Error(`Unknown scientific reader fixture ${fixtureId}`)
  const useReal = await realResourcesAvailable(definition)
  const generated = useReal ? undefined : await generatedResources(definition)
  const resources = useReal ? await realPreparedResources(definition) : generated?.resources
  if (resources === undefined) throw new Error(`Fixture ${fixtureId} has no prepared resources`)
  const prepared = Object.freeze({
    id: definition.id,
    sha256: fixtureHash(resources),
    resources,
    payloadRanges:
      generated?.payloadRanges ??
      definition.realPayloadRanges ??
      (await generatedPayloadRanges(definition, resources)),
    provenance: definition.provenance,
    supportBoundary: definition.supportBoundary,
    expectedOracle: definition.expectedOracle,
    representative: useReal
      ? definition.realRepresentative !== false
      : definition.generatedRepresentative === true,
  })
  return prepared
}

export const preparedFixturePath = (fixture: PreparedFixture, resourceId = 'primary'): string => {
  const resource = fixture.resources.find((entry) => entry.id === resourceId)
  if (resource === undefined) throw new Error(`Fixture ${fixture.id} has no resource ${resourceId}`)
  return resource.path
}

export const repositoryPath = (relativePath: string): string =>
  join(repositoryDirectory, relativePath)

export const scientificReaderBenchmarkDirectory = benchmarkDirectory
