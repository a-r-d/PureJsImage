# Scientific reader fixtures

These small files contain synthetic data. The fast tests and the browser file picker use
them offline. The scientific reader smoke workloads use the same input bytes.

| Files | How they were made and what to check |
| --- | --- |
| `a.ome.tif`, `b.ome.tif` | Two 2×2 TIFFs with OME-XML and different root UUIDs. Each uses IFD 0. The first Z plane contains 1 through 4 and the second contains 101 through 104. Opening the first alone must fail. |
| `imagej.tif` | Twelve 2×2 pages with ImageJ metadata for two channels, three slices and two frames. The first pixel of page i is 10i + 1. |
| `image06.ozx` | A stored ZIP with an OME-Zarr 0.6 image, 0.5 micrometer pixels and one 2×2 little-endian uint16 chunk containing 1 through 4. |
| `depth.png` | A grayscale PNG written by pngjs with uint16 values 1, 4660 and 65535. |
| `numeric.npz`, `compressed.npz` | NumPy `savez` and `savez_compressed` archives of a 2×3×4 uint16 stack containing 0 through 23. The stored archive also contains a uint8 mask. |
| `signal.nxs` | The HDF5 C library wrote a 2×3×4 uint16 array in 1×3×2 Deflate chunks. The NXdata group names `counts` as its signal. Its sibling `energy` is a separate array. |
| `pyramid.ims` | The HDF5 C library wrote two Imaris resolution groups. The base stores four columns but declares three visible columns. The second level contains 91 and 92. |
| `climate.nc` | The NetCDF C library wrote a 3×4 uint16 variable named `temp` with units K and values 0 through 11. |
| `stack.lif` | A synthetic v2 XML header and one 16-byte memory block. The channel stride is four bytes and the depth stride is eight. |
| `frames.nd2` | Two uncompressed 2×2 uint16 sequences, each with an eight-byte timestamp. The second starts at 101. |
| `stack.czi` | Two uncompressed gray planes. The directory lists Z=1 before Z=0. |
| `slide.ndpi` | A synthetic little-endian NDPI directory points to one 8×8 JPEG strip encoded by jpeg-js. Each RGB component is 128. |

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
