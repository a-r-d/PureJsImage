// These guides use the development build. Keep them outside the published npm reference.
const guides = [
  {
    href: '/scientific/measurements/',
    title: 'Scientific measurements and Sentinel-2 NDVI',
    description:
      'Inspect WDF, Bruker BCF, ENVI and Sentinel-2 data. Plan a measurement, check its read budget, save the result and repeat it in another process.',
    keywords: 'openMeasurement measurement jobs SAFE masks bands red NIR acquisition source',
  },
  {
    href: '/scientific/spectral-windows/',
    title: 'Measure spectral windows in JavaScript',
    description:
      'Choose inclusive channel bounds and calculate sums, means, integrals and corrected ratios on calibrated spectra. Compare ENVI BIP, BIL and BSQ reads.',
    keywords: 'prepareSpectralWindows ENVI wavelength WDF BCF background calibration peak mask',
  },
  {
    href: '/scientific/raman/',
    title: 'Raman ratio maps from WDF files',
    description:
      'Explore a Renishaw WDF map, inspect a spectrum and move four windows to compare corrected Raman peaks. Save a measurement for independent verification.',
    keywords: 'WiRE spectroscopy background counts shifts ROI peaks spectral windows',
  },
  {
    href: '/scientific/eds/',
    title: 'EDS maps and spectra from Bruker BCF files',
    description:
      'Measure a peak ratio on a BCF map. Compare a pixel spectrum with the stored total and see when missing data prevents a spatial measurement.',
    keywords: 'EDX energy dispersive spectroscopy X-ray counts keV spectrum images alignment',
  },
  {
    href: '/scientific/hdf5/',
    title: 'HDF5 chunk cache for repeated reads',
    description:
      'Set a byte limit for decoded HDF5 chunks and see how cache size affects repeated reads. Compare decompression counts with bytes fetched.',
    keywords: 'hdf5ChunkCacheBytes HSpy EIGER Delmic LRU inflate compression reuse eviction',
  },
  {
    href: '/scientific/ome-zarr-writing/',
    title: 'OME-Zarr writer for calibrated stacks',
    description:
      'Convert a Leica LIF stack to OME-Zarr, inspect metadata changes, resume an interrupted export and compare channel samples at their physical positions.',
    keywords: 'NGFF 0.4 Zarr v2 CZYX channels microscopy conversion write export preflight',
  },
  {
    href: '/scientific/reproducibility/',
    title: 'Verify a measurement bundle',
    description:
      'Check saved files, repeat the calculation on embedded samples or compare a measurement with the original acquisition. Inspect mismatches and masks.',
    keywords: 'replay reproducibility integrity subset original provenance source NumPy Python',
  },
  {
    href: '/cli/',
    title: 'PureJsImage CLI for scientific measurements',
    description:
      'Install the command line tool from a local tarball. Inspect an input, plan a job, run it and verify the files with Node.js.',
    keywords: 'terminal shell npm pack inspect plan run verify bundle flags limits stderr JSON',
  },
  {
    href: '/scientific/benchmarks/',
    title: 'Scientific reader and measurement benchmarks',
    description:
      'Compare reader costs, WDF and BCF reductions, HDF5 chunk reuse and stack conversion. Check how time, memory, requests and bytes were measured.',
    keywords: 'performance instrument speed throughput memory RSS logical reads transfer',
  },
  {
    href: '/scientific/corpus/',
    title: 'Scientific measurement test corpus',
    description:
      'Find pinned inputs, rights, supported operations and independent checks for scientific measurements. See which cases passed and which could not run.',
    keywords: 'cases reference datasets fixtures evidence Python oracles limitations',
  },
]

export const measurementGuides = guides.map((guide) => ({
  ...guide,
  markdown: `${guide.href}index.md`,
  version: 'unreleased',
}))

const readerGuides: Readonly<Record<string, string>> = {
  'purejsimage/wdf': '/scientific/raman/',
  'purejsimage/bcf': '/scientific/eds/',
  'purejsimage/envi': '/scientific/spectral-windows/',
  'purejsimage/hdf5': '/scientific/hdf5/',
  'purejsimage/hspy': '/scientific/hdf5/',
  'purejsimage/delmic': '/scientific/hdf5/',
  'purejsimage/eiger': '/scientific/hdf5/',
  'purejsimage/lif': '/scientific/ome-zarr-writing/',
  'purejsimage/ome-zarr': '/scientific/ome-zarr-writing/',
}

export function measurementGuideForReader(id: string) {
  return measurementGuides.find((guide) => guide.href === readerGuides[id])
}
