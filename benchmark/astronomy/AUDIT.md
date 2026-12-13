# Astronomy baseline

Audited main at `a98a75972fbe2ade7e68b5deb9add2e9bb979c20` before changing the readers.
The [initial measurement](main.json) runs the M51 F555W extraction in
[baseline.ts](baseline.ts). All 21 runs yielded the same file hash. Each requested 346,944
source bytes in 385 logical reads. A range cache can serve multiple reads per request.

| Component | Available on that commit | Design decision |
| --- | --- | --- |
| FITS | Range-based image/slice reads, physical scaling, blank handling, tables and heaps, Rice and gzip tiles, float tile dequantization, bounded whole-file gzip, ordered block image writer | Extend the HDU planner, use the existing raster and table contracts, preserve native arrays |
| Coordinates | Separate undistorted TAN projection helper, linear labeled axes | Preserve the narrow helper. Keep celestial sky conventions separate from terrestrial CRS |
| Geo | Inverse mapping, footprints, requested tiles, invalid-data policies and numeric resampling | Share raster sources and region planning conventions. Geo coordinates alone cannot describe spherical pixel area |
| Numeric operations | ScientificDataset, normalized axis selections, NumericTile ownership, native samples, HDF5 and Zarr chunk readers, volume reductions, spectral display | Adapt one selected component on demand and release every tile. Keep display separate from measurement |
| Display | Percentiles, histogram statistics, false color, linear, log and asinh scales, browser Hubble and TESS examples | Reuse the scientific API and extend astronomy workflows |
| Compression | Runtime deflate adapters, LZ4 and Zstandard, FITS Rice decoder, byte unshuffle and HDF5 filters | Preserve bounded decode paths, isolate new codecs from ordinary image imports |
| XISF | Monolithic real images, inline and attached blocks, multiple images, compression, shuffling and checksums | Use the existing scientific reader for user files |
| ASDF | Internal dense uncompressed arrays and selected YAML | Keep array access distinct from GWCS and instrument data models |
| Astronomy Zarr | Selected sky variable in v2/v3, axes and coordinates | A labeled array alone does not establish XRADIO compatibility |
| SER | Microscopy SER | Keep planetary video separate |

The starting evidence includes the FITS, XISF, ASDF and astro-zarr unit suites, two
astronomy browser suites, Astropy compressed tile fixtures, the
[Hubble file checks](../fits/SOURCES.md), [Hubble demo inputs](samples/SOURCES.md) and
[TESS observation](TESS.md). The old galaxy sample is binned and quantized for display.
Use the original floating-point archive files to check photometry or subpixel alignment.
