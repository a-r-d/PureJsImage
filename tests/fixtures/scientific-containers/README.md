# Scientific reader fixtures

These small files contain synthetic data. The fast tests and the browser file picker use
them offline. The scientific reader smoke workloads use the same input bytes.

| Files | How they were made and what to check |
| --- | --- |
| `arina_master.h5`, `arina_data.h5` | h5py 3.16.0. One external link to /entry/data/data. Four triggers, one frame each. Unsigned 32-bit counts 0 through 23 in a 4 × 2 × 3 array distinguish all axes. |
| `dense.mnc` | h5py 3.16.0 with latest format bounds. Double ramp 0 through 23 with shape 2 × 3 × 4. Twelve extra integer attributes force dense storage of dimorder. |
| `surface.datx` | h5py 3.16.0. One double surface with rows [-1, 2, 4] and [8, 13, 33] under /Data/Surface. |
| `height.lext` | tifffile 2026.12.12. A zero preview and a 2 × 3 unsigned 16-bit HEIGHT page with counts 0 through 5 and step 0.5 µm. |
| `eds.elid` | Python bz2 compressed EID2 version 1. One type 2 spectrum starting at -25 eV with a 10 eV increment and counts 1, 130, 0. |
| `plane.prz`, `layer.plux` | Python zipfile stored archives. The first contains a NumPy int16 ramp and dummy metadata. The second contains a float32 ramp and index.xml. Both ramps are 2 × 3, from 0 through 5. |
| `odemis.h5` | Synthetic h5py 3.16 file. A survey precedes a gzip big-endian uint32 ramp of shape (4, 3, 1, 2, 2). Four shuffled angle images have starting values 0, 10, 20 and 30 at (1.25, 1), (0, 0), (0, 1) and (1.25, 0) in metres. A time series holds 0 through 4. |
| `packed.hspy` | h5py 3.16 generated a HyperSpy 1.2 color experiment with two rows of three uint16 RGBA pixels containing 1 through 24. Separate groups contain a complex64 matrix with rows (1+2i, 3−4i) and (5−6i, 7+8i) and a legacy NeXus array with two energy coordinates. |
| `simulation.emd` | h5py 3.16 generated an EMD 0.5 simulation realslice with two labels A and B, three positions and uint8 values 0 through 5 in row order. |
| `velox-stream.zip` | Python ZipFile compressed the synthetic `velox-stream.emd` fixture as `folder/stream.emd` using Deflate. |
| `legacy.hspy` | h5py 3.16 unversioned single-axis experiment with mapped and original parameter groups. Big-endian float64 values are 1, 4 and −5 at 12 eV with 0.125 eV spacing. |
| `scalar-axis.emd` | h5py 3.16 EMD 0.2 custom root with a scalar size of 3 and signed int64 values 2⁶⁰ + 1, −2 and 7. |
| `falcon.eer` | Three two-strip Falcon 4 frames with known native and subpixel electron positions. |
| `synthetic.SAFE/` | Two GRD annotations and measurement images. VV values run from 1 to 12 and VH from 101 to 112. |
| `mirax-example/` | The preview and same-stem directory use a position table, overlapping JPEG tiles and a transparent gap. |
| `joints.bif` | A padded DP 200 slide with a four-pixel horizontal overlap. Column 14 takes the second tile at its local column 2. |
| `slice-a.dcm`, `slice-b.dcm`, `slice-c.dcm` | Three synthetic CT slices with an oblique step, mixed implicit and explicit VR, and stored order 1, 2, 0. The last slice starts at 201. |
| `tiled-slide.dcm` | A native RGB TILED_FULL whole-slide volume with two optical paths and two focal planes. The 2×2 crop at (2, 1) on the second path and plane begins with RGB 132, 12, 21. |
| `fluo.oir` | Olympus FluoView volume with shuffled frames and fragment records. CH2 and CH3 have two times and two descending Z positions. Indices channel 1, Z 1, time 1 start at 1110. |
| `phase.dat` | A MetroPro intensity bucket and 3×2 phase grid. Code 2147483640 marks an invalid height. The adjacent signed values map to steps of 2⁻²² m. |
| `detector.mar3450` | An 8×4 MAR345 image with packed differences, a 32768 sample and HIGH table values 100000 and 999999. |
| `detector.sfrm` | A 4×2 SFRM detector image with signed underflow, baseline and chained overflow corrections. The first and last counts are -5 and 88032. |
| `surface.cub` | A 5×3×2 tiled ISIS3 image. The crop at (1, 1) crosses four tiles. Band 1 has values 111, 112, 121, 122 there. |
| `radar.ar2v`, `radar-raw.ar2v` | A four-ray NEXRAD sweep with a missing ray, nodata and range folding. Two bzip2 members encode the same gates as the raw archive. Code 60 gives -3 dBZ. |
| `sample-array.zarr/`, `sample-v2.zarr/` | Two 2×3×4 Zarr arrays. The v3 fixture has unnamed axes and a clipped chunk. The v2 attributes name the axes. Plane 1 contains 101 to 112. |
| `multiband.vic` | A 4×3×2 VICAR image with two binary header records and prefixed big-endian pixels. The second band starts at 100. |
| `density.dsn6`, `density.brix`, `density.ccp4` | Three encodings of a 10×9×9 density grid with a 0.5 Å spacing. The final voxel in the clipped corner block has value 50.5. |
| `paired.nid` | Two directions of a 3×2 Nanosurf scan. The top right peak is 30 on the forward pass and 40 on the return. |
| `height.jpk` | Signed JPK samples with a scaling chain. Raw counts -3 and 0 in the first row give 5.5 and 4 micrometres. |
| `weather.grib2` | A 5×3 regular lat/lon field. Alternating rows store five-bit samples and a bitmap. Two cells are missing. The finite temperatures range from 270.5 to 277.5 K. |
| `lunar.lbl`, `lunar.img` | PDS3 label with a one-record offset and prefixed rows. The second band crop at (1, 1) is 111, 112, 121, 122. |
| `stack.dv`, `stack-be.dv`, `stack-float.dv` | DeltaVision volumes with WZT, ZTW and ZWT section order. At channel, Z and time indices 1 the first sample is 1110, -1110 and 1110.25 respectively. |
| `events.raw` | A 32×2 Prophesee EVT3 recording with a timestamp rollover, 11 ON and 6 OFF events, including vector words. The first two pixels have 3 and 2 counts. |
| `sample.n5/` | An N5 dataset with gzip chunks and a clipped right edge. Slice 1 of its 4×3×2 uint16 array contains 101 through 112. |
| `sample.precomputed/` | A two-scale Neuroglancer precomputed store. Two raw chunks at the full resolution have a negative Y offset. Channel 1, slice 1 contains 1101 through 1112. |
| `trace.spm` | NanoScope trace and retrace counts with signed 16-bit values in 32-bit slots. The retrace starts at 1 and ends at 9. |
| `session.gwy` | Two asymmetric GWY data fields and a separate binary mask. The mask of field 2 is 0, 1, 0, 1, 1, 0. |
| `survey.sgy` | Six shuffled traces at two inlines and three crosslines, with four int16 samples each. Inline index 1 spans -121 to 123. |
| `positions.ome.tif`, `positions-be.tif` | Little-endian and big-endian Micro-Manager TIFF stacks with two positions, channels, slices and frames. At position 1, channel 1, slice 0, frame 1 the first pixel is 11010 and 208 respectively. |
| `scan.ebsp` | Four v2 pattern slots with shuffled offsets and beam coordinates. Slot 1 is missing. Slot 2 has rows 200 to 202 and 210 to 212. |
| `dynamics.PAR`, `dynamics.REC` | A V4.2 volume with two slices, echoes and dynamics. Both the text rows and binary images are shuffled. The final plane starts at 1150 before scaling. |
| `matrix.mat` | The HDF5 C library wrote arrays A and B after a 512-byte MATLAB user block. A has rows 1 through 3 and 4 through 6. B adds a second plane with 10 added to each value. A character variable tests filtering. |
| `volume.bdv.h5` | The HDF5 C library wrote two time points and one setup. The first stores 0 through 23 at level 0 and 91 through 94 at level 1. The second adds 100 to both levels. |
| `spectra.hspy`, `spectra.zspy` | The HDF5 C library and Python ZipFile wrote a 2×3×4 uint16 Scan experiment. The last spectrum contains 20 through 23 with a 0.25 eV step. The ZIP appends corrected attribute records after invalid ones. |
| `image.bcf` | Synthetic Bruker SFS 2.6 with a 3×2 microscope image containing 1 through 6. Its summed spectrum contains 10, 20, 30 and 40 counts with a 0.01 keV step from −0.5 keV. |
| `raman.wdf` | A 3×2 Raman map with Y changing fastest. The shifts are 500, 525, 575 and 610 cm⁻¹. Each intensity is `1 + x + 3*y + 10*channel` with zero-based indices. Summing 520 through 580 cm⁻¹ gives rows of 32, 34, 36 and 38, 40, 42. |
| `bcf-map.bcf` | A single-detector SFS file with an image, a summed spectrum and a 3×2×4 EDS map. The spectrum at (2, 1) is 3, 6, 60, 70000. Summing 0.375 through 0.5 keV gives 11, 22, 33, 44, 55, 66 in row order. |
| `scan.empad.xml`, `scan_x3_y2.raw` | A 3×2 scan of little-endian float32 records. The first 128 rows of each 128×130 record contain `100000*(3*scanY + scanX) + 128*ky + kx + 0.25`. The last two rows are outside the image. The 3×2 detector window at (123, 126) sums to 3,097,897.5 in the final frame. |
| `field.cube` | Two atoms and a 3×2×4 skewed grid starting at (0.5, −2, 3) Bohr. Values run from −12 to 11 with Z changing fastest. The first two samples across X at Y=Z=0 are −12 and −4. |
| `a.ome.tif`, `b.ome.tif` | Two 2×2 TIFFs with OME-XML and different root UUIDs. Each uses IFD 0. The first Z plane contains 1 through 4 and the second contains 101 through 104. Opening the first alone must fail. |
| `imagej.tif` | Twelve 2×2 pages with ImageJ metadata for two channels, three slices and two frames. The first pixel of page i is 10i + 1. |
| `image06.ozx` | A stored ZIP with an OME-Zarr 0.6 image, 0.5 micrometer pixels and one 2×2 little-endian uint16 chunk containing 1 through 4. |
| `depth.png` | A grayscale PNG written by pngjs with uint16 values 1, 4660 and 65535. |
| `numeric.npz`, `compressed.npz` | NumPy `savez` and `savez_compressed` archives of a 2×3×4 uint16 stack containing 0 through 23. The stored archive also contains a uint8 mask. |
| `signal.nxs` | The HDF5 C library wrote a 2×3×4 uint16 array in 1×3×2 Deflate chunks. The NXdata group names `counts` as its signal. Its sibling `energy` is a separate array. |
| `pyramid.ims` | The HDF5 C library wrote two Imaris resolution groups. The base stores four columns but declares three visible columns. The second level contains 91 and 92. |
| `climate.nc` | The NetCDF C library wrote a 3×4 uint16 variable named `temp` with units K and values 0 through 11. |
| `nested.nc` | netCDF4 1.7.5.1.post1 wrote root dimensions `lat` and `lon` of length four. In `/measure`, float32 latitude runs from 20 to 10 degrees north in three equal steps and longitude from 10 to 16 degrees east in steps of two. A scalar `crs` declares `latitude_longitude`. The int16 `temp(lon, lat)` stores 100 through 115 K with [2, 1] replaced by the fill value −9999. h5py 3.16.0 removed `_Netcdf4Coordinates` and `_Netcdf4Dimid` to exercise legacy HDF5 references. Both libraries read back the same values and dimensions. |
| `legacy.nc` | netCDF4 1.7.5.1.post1 created dimensions `record` (unlimited), `row` (2) and `column` (3) in that order. The int16 `counts(record,column)` contains 100, 101, −32767, −3, 0, 32767. The int8 `matrix(record,row,row)` contains 1, 2, 3, 4, −128, −127, −1, 0. Both use one chunk per record and the default fill values. h5py 3.16.0 removed root `_NCProperties` and each object's `_Netcdf4Coordinates` and `_Netcdf4Dimid` attributes. Both readers confirmed two records. netCDF4 masks −32767 and −127. |
| `coordinates.h5`, `coordinates.nc`, `coordinates.npz`, `coordinates.npy` | The HDF5 and NetCDF C libraries and NumPy wrote a three-value coordinate vector before a 3×16×24 uint16 image containing 0 through 1151. The first plane contains 0 through 383. HDF5 and NPZ also contain a 5×7 mask, in Fortran order for NPZ. The NPY file contains only the vector. |
| `stack.lif` | A synthetic v2 XML header and one 16-byte memory block. The channel stride is four bytes and the depth stride is eight. |
| `frames.nd2` | Two uncompressed 2×2 uint16 sequences, each with an eight-byte timestamp. The second starts at 101. |
| `stack.czi` | Two uncompressed gray planes. The directory lists Z=1 before Z=0. |
| `slide.ndpi` | A synthetic little-endian NDPI directory points to one 8×8 JPEG strip encoded by jpeg-js. Each RGB component is 128. |
| `scaled.bdv.h5` | HDF5 C generated Scale-Offset and Deflate chunks. The first row is 500, 502, 501, 509, 510, 0, 502, 504. Other rows test constant values, fill, full-width storage and packed 2-bit offsets. The file includes signed samples and a custom fill value of 999. |
| `labels.bdv.h5` | HDF5 C wrote a 2×2 uint64 label image. The final value is 9007199254740993, one above 2⁵³. |
| `scene06.ozx` | Two 2×2 uint16 OME-Zarr 0.6 images. The second origin is one micrometer to the right. Their values are 1 through 4 and 101 through 104. The first image has labels 0, 1, 1, 0. |
| `channels.lif` | A v2 memory block with three float32 channels at offsets 8, 0 and 12. Pixels occupy 16 bytes. Row and depth strides are 50 and 106 bytes. At Z=1, channel 2, row 1 ends in 111.25 and 112.25. |
| `lossless.nd2`, `positions.nd2` | The v3.0 file stores four zlib frames in order 3, 1, 2, 0. Frame i has six uint16 samples starting at 100i. The v2.1 XML file has two positions, two time points and two interleaved uint8 channels. Each frame starts at 20i. |
| `mosaic.czi` | A reverse-order directory describes two scenes. Overlapping raw and Zstd1 tiles form a 5×2 mosaic containing 1 through 10. A reduced Zstd0 level contains 250, 300, 350. The second scene contains 101 through 104. Node zlib encoded the Zstandard test frames. |
| `strips.ndpi`, `indexed.ndpi` | The first image has separate 8×8 and 8×4 JPEG strips of gray values 32 and 224. The second has 16×16 pixels, one restart per MCU and split offset tables. Its quadrants are 32, 96, 160 and 224. The test JPEGs were encoded by jpeg-js. |
| `rectilinear.nc` | Generated with netCDF4 1.7.5.1.post1 and netCDF C 4.10.1. The float64 time, latitude and longitude vectors are [0, 7] days since 2000-01-01, [4, 3, 2] degrees north and [10, 12, 14] degrees east. The signed int16 variable `temp` stores -9 through 8 in that order, with [1, 2, 1] replaced by -9999. The writer disabled automatic packing, used shuffled deflate chunks of 1×2×2 and set the scale to 0.25, offset to 240, fill to -9999 and unit to K. The second variable `height` stores uint8 values 1 through 6 in two rows with 1×2 chunks. Its X and Y scales start at 440750 and 3750150 and increase by 60 meters. Rasterio 1.5.2 supplied the WKT for EPSG 26711. |
| `packed.nc` | NetCDF C generated a 2×3×3 int16 variable with a 0.5 scale, 273.15 K offset, fill value −32768 and missing values −999 and −998. Coordinates include a descending irregular latitude and a packed longitude. |

## Separate checks on public files

The following files are outside the repository. To repeat these spot checks, open the first
dataset, select the last index on each non-spatial axis and request a 3×1 window at (1, 1).
Use level 0 except where indicated. The uncompressed values below also match the bytes
at the listed absolute offsets. Read 16-bit samples there in little-endian order.

| File | SHA-256 | Check |
| --- | --- | --- |
| [Leica LIF](https://downloads.openmicroscopy.org/images/Leica-LIF/michael/PR2729_frameOrderCombinedScanTypes.lif) | `17994bb1bdf93dd1a34a19ed53e5a3d7f672470a8057e2998e25d2474437a052` | At 223398, uint8 values 125, 127, 127 |
| [Nikon BF007](https://downloads.openmicroscopy.org/images/ND2/maxime/BF007.nd2) | `e3f449796ac2ce82d5734a607d8899a3ec5a9a575161a3eded2e22eedc1dce92` | At 78154, uint16 values 40953, 40276, 38269 |
| [Nikon MeOh](https://downloads.openmicroscopy.org/images/ND2/aryeh/MeOh_high_fluo_003.nd2) | `8e23bb594cd18314f9c18e70d736088ae46f8bc696ab7dc047784be416d7a706` | At 11904578, uint16 values 0, 32, 27 |
| [Zeiss IDR0011](https://downloads.openmicroscopy.org/images/Zeiss-CZI/idr0011/Plate1-Blue-A_TS-Stinger/Plate1-Blue-A-02-Scene-1-P2-E1-01.czi) | `494936fa5a8c2e53b73672980986e2c44f3779e9b709ebfd406ffda723336376` | At 25649501, uint16 values 1050, 938, 921 |
| [Hamamatsu CMU-1](https://openslide.cs.cmu.edu/download/openslide-testdata/Hamamatsu/CMU-1.ndpi) | `edf4a1ccf395c7000ae93ad3b44c07d97043810e00be0c1d167dd09bbe436e46` | Level 3 JPEG strip at 197919169, length 53800. PureJsImage returned RGB (204, 194, 181) for all three pixels. ImageMagick returned (204, 194, 182). |

For the following checks, start at the origin. Fix higher indices at zero.
Display axis 1 horizontally and axis 0 vertically for HyperSpy.

| File | SHA-256 | Check |
| --- | --- | --- |
| [matio MATLAB v7.3](https://raw.githubusercontent.com/tbeu/matio/master/share/test_file_hdf5.mat) | `a0fe75415e2d6c22f9243c788f75c08fc145911cbcf8c4b67968848a2d8c0f17` | The first row of variable d starts with 1, 6, 11 in a 5×10 matrix. |
| [RosettaSciIO HSpy](https://raw.githubusercontent.com/hyperspy/rosettasciio/main/rsciio/tests/data/hspy/example2_v3.1.hspy) | `7e598f0ba4af5c5ce40d1511c650ddcf3ff387f9d0ddd9bf2baf7c3f60597b60` | The 16×16 diffraction pattern starts with 834, 823, 834. Both axes have a step of 0.17443285882472992 in 1/nm. |
| [RosettaSciIO ZSpy](https://raw.githubusercontent.com/hyperspy/rosettasciio/main/rsciio/tests/data/zspy/signal1d_10x10-ZipStore.zspy) | `adab307009ff9e1daa7089bbb3ac42985d8a94ae6a0b219c08fdcb8dab36c179` | The first three int64 samples are 0, 1, 2. |
| [RosettaSciIO Bruker](https://raw.githubusercontent.com/hyperspy/rosettasciio/main/rsciio/tests/data/bruker/30x30_instructively_packed_16bit_compressed.bcf) | `2ed9597332ee09e760ccc192f84750c18fa6c260b72e4916ac1939691efa259e` | The AsB image starts with 23008, 18736, 25024. SpectrumData0 totals 18,621,587 counts. |

## Additional selections from public files

Use the XML next to each BigDataViewer HDF5 file. Pixel coordinates below start at zero.
For the three ND2 files, the 3×1 window starts at (1, 1) on the last frame and channel.

| File | SHA-256 of the binary file | Selection and expected values |
| --- | --- | --- |
| [pybdv example](https://raw.githubusercontent.com/constantinpape/pybdv/e81cc73cd6a949c7306c6d069308e0249449a9f7/data/example.h5) | `3e69f2c903f85eca433dc4f4d05bbd99b7e1954b2b5eeadf07be68f04d166224` | Z=0 at (64, 0) starts with 42148, 41377, 42148. HDF5 C returned the same three values for this 13-bit packed chunk. |
| [MoBIE fluorescence](https://raw.githubusercontent.com/mobie/mobie-viewer-fiji/8bf2fbaa52885a7694a4a17d415072c1869471cb/src/test/resources/collections/xyc-fluo-cells-bdv-hdf5.h5) | `1e9e0715d604eb91e14644e79fd7740fce136e9d408c91e007429ef61095b1da` | Three setups with two levels each. The first setup starts with 16, 15, 18. |
| [MoBIE labels](https://raw.githubusercontent.com/mobie/mobie-viewer-fiji/8bf2fbaa52885a7694a4a17d415072c1869471cb/src/test/resources/ulong-spimdata/bdv_mipmap-labels.h5) | `42050844485d9329f3e1fc5d69717e3677f7a7d527fdcc4c8202f8863bcb5dc2` | Four levels. The first three uint64 labels are 24938. |
| [Leica Project007](https://downloads.openmicroscopy.org/images/Leica-LIF/zenodo-6606445/Project007.lif) | `a4bc49b2fb9f1adf3a66872d01e1450db1d898fc7f4d2386aefa28836c2ec419` | MemBlock_2642, Z=3, channel 1, (256, 256) gives 85, 57, 98, 117 at byte offset 4259165. |
| [Nikon lossless](https://github.com/tlambert03/nd2/releases/download/test-data/compressed_lossless.nd2) | `a65660fd3f0cb6221734586a6af35835cd1038b450bbaddd3fc1a91acd03a3e9` | Position 1 gives 125, 113, 118. Python zlib produced the same values. |
| [Nikon nested loops](https://github.com/tlambert03/nd2/releases/download/test-data/dims_p4z5t3c2y32x32.nd2) | `8ede83cef47dc302464fcc6bc489805436b0e54a4b0acfd77d22ae02decb6f55` | T=2, position 3, Z=4, channel 1 gives 98, 95, 96. |
| [Nikon XML 2.1](https://downloads.openmicroscopy.org/images/ND2/jonas/header_test2.nd2) | `48a6302fa0667b68fea455a880d4ccc8fd589fcbdfe771114af2d0034b86ad05` | T=3, Z=4 gives 201, 202, 219. |
| [CZI mosaic](https://media.githubusercontent.com/media/bioio-devs/bioio-czi/main/bioio_czi/tests/resources/S=2_4x2_T=2=Z=3_CH=2.czi) | `b9a25666e495d73299b706f503c20e5f914bec3c62185f10c73ac716553e7a7d` | In scene-0, Z=C=T=0 at (228, 0) gives 156, 1242, 1299 across a tile edge. Level 1 starts with 425, 571, 884. |
| [CZI Zstd1](https://raw.githubusercontent.com/zeiss-microscopy/OAD/master/jupyter_notebooks/pylibCZIrw/data/CellDivision_T=16_CH=2_ZSTD.czi) | `4f5141674715e445e0fa5e139162b5fa4de2dac834fe764c8e05a25a2b0eb71d` | The frame at byte 523465, channel 0, T=4 starts with 718, 741, 560 after decoding split bytes. |

On the 6,901,027,524-byte [Hamamatsu-1 slide](https://openslide.cs.cmu.edu/download/openslide-testdata/Hamamatsu/Hamamatsu-1.ndpi),
a 3×1 base-level read at (3841, 101370) returned RGB (223, 226, 231), (226, 227, 233)
and (231, 229, 236). The 5,396-byte restart span at offset 4800822431 has SHA-256
`5eea5680bf09c724b216f0f1bd3b9eb4b1caedde3683221c31183aae37ec5ec5`.
For an independent JPEG check, use the 660-byte header at offset 2681 with SOF dimensions
3840×8. Remove the leading restart marker and replace the last marker with EOI.
ImageMagick returned (223, 226, 231), (227, 228, 233) and (231, 230, 236) at (1, 2).

The [NGFF 0.6 scene stitching example](https://ngff.openmicroscopy.org/specifications/0.6/examples/scene/scene.html#examples-scene-scene-stitching)
with synthetic tile arrays yielded four translations in declared axis order.
They were (0, 0), (0, 348), (276, 0) and (276, 348).

## Scientific roadmap checks

Save the six linked files in one local directory with their original names. From the
repository root on Node.js 24, run the following command with your directory path.
The script checks each input's SHA-256 before reading measurements. It runs offline.

```sh
node benchmark/scientific-readers/verify-roadmap.ts /path/to/files
```

| File | SHA-256 | Reference |
| --- | --- | --- |
| [renishaw_test_map.wdf](https://raw.githubusercontent.com/hyperspy/rosettasciio/ca69d3588af72aaefbac4373204925fbc4239466/rsciio/tests/data/renishaw/renishaw_test_map.wdf) | `92f9051e9330c9bb61c5eca1b230c1d05137d8596da490b72a3684dc3665b9fe` | 3×3 points, 47 shifts |
| [renishaw_test_map2.wdf](https://raw.githubusercontent.com/hyperspy/rosettasciio/ca69d3588af72aaefbac4373204925fbc4239466/rsciio/tests/data/renishaw/renishaw_test_map2.wdf) | `72484b2337b9e95676d01b1a6a744a7a82db72af1c58c72ce5b55f07546e49c6` | 20×20 points, 1,015 shifts |
| [renishaw_test_streamline.wdf](https://raw.githubusercontent.com/hyperspy/rosettasciio/ca69d3588af72aaefbac4373204925fbc4239466/rsciio/tests/data/renishaw/renishaw_test_streamline.wdf) | `857acee66c0c4fa7b009cb68f1eb6ac2493769271de0e0ef81902e64a0890f80` | 45×49 points, 394 shifts, Y changes fastest |
| [30x30_instructively_packed_16bit_compressed.bcf](https://raw.githubusercontent.com/hyperspy/rosettasciio/ca69d3588af72aaefbac4373204925fbc4239466/rsciio/tests/data/bruker/30x30_instructively_packed_16bit_compressed.bcf) | `2ed9597332ee09e760ccc192f84750c18fa6c260b72e4916ac1939691efa259e` | 448,316 counts across 900 pixels at 1.747 through 1.758 keV |
| [empad_v1.raw](https://media.githubusercontent.com/media/hexane360/phaser/bcd09e31f8d5ad2ae1cc15b3d63985ebb9862111/tests/input_files/empad_v1.raw) | `1ebcd484eaa0c636a50c49dd61ceca66235e631b952545f7fad41da981bbdeff` | 65,536 detector samples in four patterns |
| [aelta.cube](https://raw.githubusercontent.com/theochem/iodata/25926adfa44a8001b4d0ff5ffcf650a5fd5ab396/iodata/test/data/aelta.cube) | `b2fea6a96cef900ccac9dba8151528e45f6d87f0a77e30857063fbb703f8ce0c` | Grid point (2, 1, 2) is at (3.7252, 3.2626, 3.7252) Bohr and has value 0.00420631. |

For the WDF references, Python's `struct` read the DATA records and sorted them by
recorded Y and X in ORGN, independently of the WMAP scan flags. The script compares
all 1,275,193 float32 intensities and 1,456 float64 Raman shifts in big-endian order.
For wavelength axes, subtract 10⁷ divided by the wavelength in nm from the laser
wavenumber in cm⁻¹. At 1309.2734375 cm⁻¹ in the Y-fast scan, the top-left and
bottom-right intensities are 431.3124694824219 and 554.3555908203125.

For BCF, the reference sums channels 222 and 223 of RosettaSciIO's
[30x30_16bit.npy](https://raw.githubusercontent.com/hyperspy/rosettasciio/ca69d3588af72aaefbac4373204925fbc4239466/rsciio/tests/data/bruker/30x30_16bit.npy)
in row order as little-endian uint32 values. The reference array's SHA-256 is
`34339dc9af008334d7ba9b34707f4472fd818029438b6fed9932140b6eb5e91c`.
The corner sums are 475, 689, 520 and 523 in row order.
Across all channels the spatial data total 18,621,362 counts. The separately
stored XML spectrum totals 18,621,587. The reader preserves both totals.

The EMPAD RAW file has no accompanying instrument XML. The script supplies a synthetic
2×2 scan header and compares all active samples with a Python `struct` reference that
skips two footer rows per frame. This checks frame layout and sample values. It leaves
the instrument's scan geometry and calibration unverified.

### Check the same files in the explorer

Choose **All package readers** and **Dataset min/max**. For WDF, choose
**Sum channels** and keep the first two channel centers as the endpoints.
For EMPAD, save the header string in the verification script as `scan.xml`
and select it with `empad_v1.raw`. The table shows the ranges displayed
in Chromium, rounded to six significant digits.

| File | Selection | Width × height | Minimum | Maximum |
| --- | --- | --- | --- | --- |
| `renishaw_test_map.wdf` | First two channels summed | 3 × 3 | 1.04281 | 4.51788 |
| `renishaw_test_map2.wdf` | First two channels summed | 20 × 20 | 66.5901 | 96.0800 |
| `renishaw_test_streamline.wdf` | First two channels summed | 45 × 49 | 813.201 | 55813.8 |
| `30x30_instructively_packed_16bit_compressed.bcf` | EDS map 0, sum from 1.747 to 1.758 keV | 30 × 30 | 22.0000 | 1130.00 |
| `empad_v1.raw` | Scan X and Y both at index 1 | 128 × 128 | 0.00000 | 1.00000 |
| `aelta.cube` | Z index 2 | 12 × 12 | 0.0000154290 | 2.51159 |

For `empad_v1.raw`, set the detector rectangle to X 73, Y 45, width 5,
height 3. NumPy gives 6.677958369255066 for each scan position after
dropping the footer rows and summing `[:, :, 45:48, 73:78]`. The four public
patterns repeat. The synthetic `scan.empad.xml` example uses different
patterns so swapping the scan axes changes the result.

## Roadmap reader examples

The small files below are synthetic. They exercise storage order, companions,
calibration and missing data. All coordinates and indices start at zero. The
[reader benchmarks](../../../benchmark/scientific-readers/workloads.ts) use
two-pixel crops for repeatable smoke checks. These fixtures are too small
to predict performance on a full acquisition.

| Roadmap target | Files | Independent check on the fixture |
| --- | --- | --- |
| 02 | `ions.imzML`, `ions.ibd` | Sum 101.25 through 101.75 m/z. The two rows contain 11, 22, 33 and 44, 55, 66. The `ions-processed` pair varies the mass coordinates at each position. |
| 03 | `bias.3ds` | The five voltages descend from 0.5 to −0.5 V. Summing the middle three current planes returns 63, 66, 69, 72, 75, 78. |
| 05 | `velox-stream.emd` | The two sparse streams have separate detector IDs. For `generated-stream`, sum −95 through −85 eV. The frames contain 3, 0, 1, 0 and 0, 1, 0, 0. |
| 11 | `events.ptu` | The six pixels contain 6, 8, 10, 12, 14, 16 photons. The 0.5 to 2.5 ns gate retains 4, 5, 6, 7, 8, 9. |
| 12 | `decay.sdt` | The same gate on the SPC-730 histogram selects bins 1 and 2. The first pixel has 1 and 10 counts. The last has 6 and 60. |
| 14 | `regions.spe` | Two differently binned regions have eight bytes of metadata after each frame. The final plane of `roi/1` holds 21 through 26. Its centers are 501, 505 and 509 nm. |
| 15 | `sequence.sif` | Frame 2 contains eight float32 samples from 21 through 28. Sum 501 and 502 nm across the three frames to obtain 5, 13, 25, 33, 45, 53. |
| 18 | `scan.h5oina` | The stored order is 4, 1, 5, 2, 3, 0. At map position (1, 1) the first two processed samples are 40 and 41. The unprocessed values are −60 and −59. |
| 21 | `eiger_master.h5`, both `eiger_data_*.h5` files | Supply companions in reverse order. Frames 1 and 2 at (1, 1) return 111 and 211 across the segment boundary. The last detector sample is 65535. |
| 22 | `frames.edf` | The uint16 frame is 3 × 2. The following float32 frame is 2 × 3 and ranges from −5.75 to 6.25. |
| 23 | `adsc.img` | The 512-byte header specifies big-endian words. The first row contains 1, 256 and 65535. |
| 26 | `stack.lsm`, `float.lsm`, `lzw.lsm` | Skip thumbnails. For the integer stack use `1000*t + 100*z + 10*c + 4*y + x`. The last value is 1121. |
| 28 | `scanimage.tif`, `scanimage-series.tif` | Detectors 3 then 1 produce signed values. At time, slice and channel index 1, the crop at (1, 1) is −1115, −1116, −1119, −1120. |
| 31 | `areas.scn`, `channels.scn`, `tiles.scn` | Keep the 20 × 18 and 12 × 8 regions separate. The first region has a 10 × 9 overview. Check fluorescence channel and Z indices independently. |
| 32 | `philips.tiff`, `philips-jpeg.tiff` | At (15, 16), the first pixel is RGBA (25, 36, 76, 255). The next crosses into an absent tile and has zero alpha. |
| 36 | `mars.xml`, `mars.img` | Select band 1. At (1, 1) a 2 × 2 window contains 111, −32768, 121, 122. The physical values are 45.5, NaN, 50.5, 51 K. |
| 43 | `radar.pvol.h5` | The first four rays face north, east, south and west. The north ray begins at 500 m, with 250 m gates. Code 0 means undetected and 255 means missing. |
| 45 | `camera.flir.jpg`, `png.flir.jpg` | The two thermal encodings give the same raw value `17000 + 10*y + x`. The separate 8 × 6 JPEG preview has gray level 32. The optional 6 × 4 visible image has level 210. |
| 46 | `anatomy.mgh`, `anatomy.mgz` | Both files give the same signed volume. At frame 1 and voxel (1, 1, 1) the value is 911 and the RAS location is (12, 18.5, 30) mm. |
| 47 | `activation+orig.HEAD`, `activation+orig.BRIK` | In brick 1 at (1, 1, 1), raw 111 becomes 27.75 with its factor of 0.25. |
| 48 | `scales.mnc` | The stored order is time, X, Z, Y. At time 1 and Z 1 the first three raw samples 44, 54, 64 scale to 144, 218, 312. |
| 53 | `level5.mat`, `zlib5.mat` | SciPy 1.17.0 wrote both fixtures. In matrix A set dimension 3 to index 1. The 4 × 3 plane runs from 101 to 112 in row order. |
| 54 | `grid.vti`, `grid-compressed.vti`, `grid-binary.vti` | At Z 1 the intensity plane has 4 × 3 points with values 13 to 24. The cell field has 3 × 2 labels from −10 to −15. |
| 57 | `charge.chgcar` | The first plane contains −1 through 4 in X-fast order. Keep the stored values and grid vectors. |
| 58 | `fields.xsf` | The first row of `rho` is 1, 2, 1. Repeated endpoints count toward the grid extent. |
| 59 | `regular.dx` | Z varies fastest. At Z 0 the two rows contain −3, 7, 15 and 4, 9, 17. |

### Recheck public measurements

The [roadmap progress report](../../../docs/scientific-roadmap-progress.md)
links each target to its regression test and its public comparison. It
also gives browser crop coordinates and read counts on four large inputs.

The [public file records](../../../benchmark/scientific-readers/references)
give the source URLs, names, SHA-256 digests, reference tools and numerical
answers. These files stay with their original publishers. Review their terms
before downloading or sharing data. The checker uses only local copies.

```sh
node benchmark/scientific-readers/verify-references.ts --list
node benchmark/scientific-readers/verify-references.ts /path/to/corpus imzml sdt
node benchmark/scientific-readers/verify-references.ts /path/to/corpus
node benchmark/scientific-readers/verify-references.ts --browser /path/to/corpus imzml sdt
```

Save each file under its listed folder and name. Follow any decompression
instructions in the reference record before checking the hash. The verifier
checks every input digest before opening the selected file. It compares each
sample, or a SHA-256 of the row-major big-endian crop, with the independent
result. Only references that specify a tolerance allow a numerical difference.
A missing input, changed digest or wrong selection fails the run. Passing one
profile does not establish support for other acquisition modes.

Use `--browser` before the directory to repeat selections with the same readers
and comparisons in Chromium. Use the installed Playwright Chromium or set
`CHROMIUM_PATH` to a local executable. Omit the folder filters to check all
records. The script verifies each input on disk first, then passes only the
listed files to a local page. Playwright intercepts the page request and blocks
network requests.

Each passing record includes the number of bytes and completed file reads
from opening its explicit reader through the numeric selection. Companions
and repeated reads count. Hashing the inputs on disk, loading the JavaScript,
automatic discovery, range measurement for display and canvas rendering are
outside these counts. Compare them with the separate explorer measurements
in the progress report.

## Climate controls

`../cdf5-records.nc` was created with Python netCDF4 in NETCDF3_64BIT_DATA mode.
It has an unlimited time dimension with two records and a 2 by 3 grid. The unsigned
rain, code and qc variables start at 42000, 4000000000 and 180 and increment in file
order. Each uses its maximum integer as the fill code at [1, 1, 1]. The fixed grids
count up from −2⁶² and 2⁶³. These check exact 64-bit access beyond safe numbers.

`root-scales.nc` was created with h5py using make_scale and attach_scale.
Its 2 by 3 by 3 Float32 field counts from 0 to 17 with −999 at [1, 2, 1].
Time counts days from 1981-09-01. Latitude and longitude start at −89.875
and 0.125 degrees with a 0.25 degree step. Equal axis lengths force the reader
to follow the stored references. Both controls contain only synthetic data.

## GRIB2 spatial differencing

`order1.grib2` and `order2.grib2` are 5 by 3 synthetic fields encoded and
read back with the ecCodes 2.50.2 library. The input values in file order
are 22, 24, 27, 28, 23, 26, 29, 24, 25, 27, 22, 24, 23, 22, 27.
Both use the regular_ll_sfc_grib2 sample with one-degree spacing,
grid_complex_spatial_differencing packing and 8 requested bits.
The first uses a statistical minimum over forecast hours 3 to 15.
The second uses a point forecast.
