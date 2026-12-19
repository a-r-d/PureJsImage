// Recorded measurements. Use the linked evidence for scope, assertion checks and variability.
// Keep this separate from the independent reader baseline and its original schema.
interface MeasurementTable {
  readonly id: string
  readonly title: string
  readonly task: string
  readonly evidence: string
  readonly guide: string
  readonly command: string
  readonly columns: Readonly<Record<string, string>>
  readonly rows: readonly Readonly<Record<string, string | number>>[]
  readonly observation: string
}

const previous =
  'https://github.com/PureJsImage/PureJsImage/blob/7568de0516a6aea3c62fe2a7ca95f5566934bad6'
const notes = `${previous}/docs/verified-scientific-measurements.md`
const experiments = `${previous}/benchmark/optimization-log.md`
const data = 'data=../PureJsImage-corpus/.cache/materialized/scientific'
const transferColumns = {
  method: 'Method',
  reads: 'Logical reads',
  logicalBytes: 'Logical bytes',
  httpRequests: 'HTTP requests',
  payloadBytes: 'HTTP body bytes',
  ms: 'Time (ms)',
  peakRssMiB: 'Peak RSS (MiB)',
}

const tables: readonly MeasurementTable[] = [
  {
    id: 'measurement-costs',
    title: 'Four small selections on a large source',
    task: 'A generated 33,690,284-byte WDF served over loopback HTTP. Open once, read an 8 × 4 region, repeat, pan, then clear the page cache and return. Medians of five pairs of fresh clients include opening and all four selections. Both modes produced identical values and masks for all seven products.',
    evidence:
      'https://github.com/PureJsImage/PureJsImage/blob/18dbb86fd44928b4b37a6457e6555fa540ad0d3f/docs/measurement-costs.md',
    guide: '/scientific/raman/',
    command: 'node benchmark/scientific/run-measurement-costs.ts 5',
    columns: transferColumns,
    rows: [
      {
        method: 'Unverified preview',
        reads: 32,
        logicalBytes: 595148,
        httpRequests: 14,
        payloadBytes: 3407873,
        ms: 65.93,
        peakRssMiB: 119.38,
      },
      {
        method: 'Full run',
        reads: 360,
        logicalBytes: 270660956,
        httpRequests: 1053,
        payloadBytes: 274765153,
        ms: 2949.7,
        peakRssMiB: 181.39,
      },
    ],
    observation:
      'Only the full run revalidated metadata and read the entire source twice per job for identity. Preview assumes stable bytes and cannot establish source identity. Each selection used 2,036 managed kernel bytes and returned 2,016 bytes of arrays. Saving and verifying a bundle were outside the timer.',
  },
  {
    id: 'wdf',
    title: 'WDF before and after grouping spectra',
    task: 'Sum channels 100 through 163 across all 2,205 positions on the StreamLine map. Compare a plane per channel with native runs along the fast axis. Seven paired trials checked every output byte against NumPy. These are cold compute medians after opening over loopback HTTP.',
    evidence: `${notes}#instrument-maps`,
    guide: '/scientific/raman/',
    command: `${data}
file="$data/wdf/renishaw-renishaw-test-streamline-wdf/renishaw_test_streamline.wdf"
node benchmark/scientific/run-wdf-io.ts streamline "$file" 7 both`,
    columns: transferColumns,
    rows: [
      {
        method: 'Planes',
        reads: 2880,
        logicalBytes: 217877760,
        httpRequests: 895,
        payloadBytes: 234618880,
        ms: 707.25,
        peakRssMiB: 142.39,
      },
      {
        method: 'Runs',
        reads: 45,
        logicalBytes: 3415680,
        httpRequests: 13,
        payloadBytes: 3407872,
        ms: 26.37,
        peakRssMiB: 107.99,
      },
    ],
    observation:
      'Both touched 3,415,680 distinct source bytes. The plane method kept reading overlapping spans. Each cold open added four requests and 544,146 body bytes. Both WDF tests used 256 KiB pages and a 1 MiB page cache.',
  },
  {
    id: 'bcf',
    title: 'Packed Bruker EDS counts',
    task: 'Compare the first corrected ratio calculation on a compressed 30 × 30 BCF map after opening and planning. Nine paired trials per method checked all seven products and masks against RosettaSciIO and NumPy.',
    evidence: `${experiments}#packed-bruker-spectra`,
    guide: '/scientific/eds/',
    command: `${data}
file="$data/bcf/bruker-30x30-instructively-packed-16bit-compressed-bcf/30x30_instructively_packed_16bit_compressed.bcf"
for method in generic reader
do
  node --expose-gc benchmark/scientific/run-bcf-windows.ts "$file" "$method" map
done`,
    columns: {
      method: 'Method',
      ms: 'First (ms)',
      repeatMs: 'Repeat (ms)',
      pixelsPerSecond: 'First pixels/s',
      peakRssMiB: 'First peak RSS (MiB)',
      kernelBytes: 'Kernel bytes',
    },
    rows: [
      {
        method: 'Planes',
        ms: 108.1,
        repeatMs: 102.99,
        pixelsPerSecond: 8325,
        peakRssMiB: 101.6,
        kernelBytes: 60628,
      },
      {
        method: 'Packed interval',
        ms: 7.86,
        repeatMs: 4.25,
        pixelsPerSecond: 114549,
        peakRssMiB: 100.8,
        kernelBytes: 57660,
      },
    ],
    observation:
      'The reader unpacked each spectrum once for these nearby windows. Widely separated bins may still use separate planes. A small crop still needs the packed member. With revalidation and both identity checks, the full map took 69.12 ms and a six-pixel job took 61.89 ms.',
  },
  {
    id: 'hdf5',
    title: 'HDF5 decoded chunks and HTTP pages',
    task: 'Repeat the same Delmic windows on an open document. Three fresh clients per budget used 4 KiB HTTP pages and an 8 KiB encoded page cache. The rows describe only the repeat. Each result digest matched the independent reference.',
    evidence: `${experiments}#hdf5-file-replacement`,
    guide: '/scientific/hdf5/',
    command: `${data}
file="$data/delmic/delmic-test-hyperspectral-h5/test_hyperspectral.h5"
node benchmark/scientific/run-hdf5-windows.ts delmic "$file" 3`,
    columns: {
      decodedBytes: 'Decoded limit (bytes)',
      inflations: 'Inflations',
      hits: 'Chunk hits',
      logicalBytes: 'Logical bytes',
      httpRequests: 'HTTP requests',
      payloadBytes: 'HTTP body bytes',
      ms: 'Repeat (ms)',
    },
    rows: [
      {
        decodedBytes: 0,
        inflations: 22,
        hits: 0,
        logicalBytes: 90454,
        httpRequests: 3,
        payloadBytes: 12288,
        ms: 12.9,
      },
      {
        decodedBytes: 8192,
        inflations: 2,
        hits: 20,
        logicalBytes: 8214,
        httpRequests: 3,
        payloadBytes: 12288,
        ms: 7.46,
      },
      {
        decodedBytes: 16384,
        inflations: 0,
        hits: 22,
        logicalBytes: 0,
        httpRequests: 0,
        payloadBytes: 0,
        ms: 3.24,
      },
    ],
    observation:
      'The first 8 KiB of decoded storage saved 20 inflations and no HTTP requests. With room for both decoded chunks the repeat avoided all transfers. A single read may gain little from retaining chunks.',
  },
  {
    id: 'conversion',
    title: 'Leica LIF access and OME-Zarr conversion',
    task: 'Read six 32 × 32 crops per set on Project007. Compare virtual views of the source with a written stack. The persisted times include one conversion. Each row gives medians from three cold trials. Independent checks reopened the groups and compared native values and physical coordinates.',
    evidence: `${experiments}#ome-zarr-access-and-conversion`,
    guide: '/scientific/ome-zarr-writing/',
    command: `${data}
file="$data/lif/project007-lif/Project007.lif"
out=$(mktemp -d)
node benchmark/scientific/run-ome-zarr-stack.ts project "$file" "$out/default" 3 100
node benchmark/scientific/run-ome-zarr-stack.ts project-wide "$file" "$out/wide" 3 100`,
    columns: {
      edge: 'Tile edge (px)',
      session: 'Session',
      conversionMs: 'Conversion (ms)',
      virtual1Ms: 'Virtual 1 set (ms)',
      written1Ms: 'Written 1 set (ms)',
      virtual100Ms: 'Virtual 100 sets (ms)',
      written100Ms: 'Written 100 sets (ms)',
    },
    rows: [
      {
        edge: 256,
        session: 'Held',
        conversionMs: 3308.06,
        virtual1Ms: 192.21,
        written1Ms: 3325.78,
        virtual100Ms: 263.24,
        written100Ms: 3482.5,
      },
      {
        edge: 256,
        session: 'Reopen',
        conversionMs: 3308.06,
        virtual1Ms: 187.99,
        written1Ms: 3324.87,
        virtual100Ms: 14999.81,
        written100Ms: 3637.84,
      },
      {
        edge: 512,
        session: 'Held',
        conversionMs: 385.09,
        virtual1Ms: 48.9,
        written1Ms: 400.76,
        virtual100Ms: 115.34,
        written100Ms: 533.15,
      },
      {
        edge: 512,
        session: 'Reopen',
        conversionMs: 385.09,
        virtual1Ms: 48.87,
        written1Ms: 402.33,
        virtual100Ms: 2223.01,
        written100Ms: 675.14,
      },
    ],
    observation:
      'Holding the virtual groups open was fastest here. Writing paid off when reopening every set. A 512-pixel tile spanned the source width and cut conversion from 57,360 reads to 912. Both layouts allocated 7,364,608 bytes on disk. Larger tiles can increase crop reads. Keep the output directory private.',
  },
  {
    id: 'ndvi',
    title: 'Source identity on a screened NDVI window',
    task: 'Compute NDVI on 45 Sentinel-2 T10SEG pixels using a scene classification mask. Rasterio and NumPy checked all 45 values and flags. These are logical reads of the original resources.',
    evidence: `${notes}#sentinel-2-execution-and-verification`,
    guide: '/scientific/measurements/#ndvi',
    command: `file=../PureJsImage-corpus/.cache/materialized/geo/sentinel2/t10seg-20240625/MTD_MSIL2A.xml
request=examples/verified-measurements/t10seg.json
node --expose-gc benchmark/scientific/run-measurement-session.ts sentinel2 "$file" "$request" cold`,
    columns: {
      validPixels: 'Valid pixels',
      metadataBytesPerPass: 'Metadata per pass (bytes)',
      numericBytes: 'Numerical bytes',
      firstIdentityBytes: 'First identity pass (bytes)',
      lastIdentityBytes: 'Last identity pass (bytes)',
      kernelBytes: 'Kernel bytes',
      subsetBytes: 'Subset bytes',
    },
    rows: [
      {
        validPixels: 9,
        metadataBytesPerPass: 247363,
        numericBytes: 2096388,
        firstIdentityBytes: 51070214,
        lastIdentityBytes: 51070214,
        kernelBytes: 960,
        subsetBytes: 195,
      },
    ],
    observation:
      'The two identity passes together read 102,140,428 bytes. Including both metadata passes and numerical reads gives 104,731,542 logical bytes. Decoder memory, output and the saved bundle sit outside the kernel budget. HTTP transfer was unmeasured for this file job.',
  },
]

export const measurementBenchmarks = {
  schemaVersion: 1,
  date: '2026-12-19',
  build: 'unreleased',
  node: '26.15.0',
  platform: 'Linux x64',
  cpu: 'Intel Core i7-10700',
  tables,
}

export function measurementCells(table: MeasurementTable) {
  return table.rows.map((row) =>
    Object.keys(table.columns).map((key) => {
      const value = row[key]
      if (value === undefined) throw new Error(`Missing ${table.id} metric ${key}`)
      return typeof value === 'number'
        ? value.toLocaleString('en-US', { maximumFractionDigits: 2 })
        : value
    }),
  )
}
