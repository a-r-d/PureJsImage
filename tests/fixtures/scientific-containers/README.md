# Scientific reader fixtures

These small files contain synthetic data. The fast tests and the browser file picker use
them offline. The scientific reader smoke workloads use the same input bytes.

| Files | How they were made and what to check |
| --- | --- |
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
