<div align="center">

<h1>
  <a href="https://purejsimage.com/">
    <picture>
      <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://purejsimage.com/assets/brand/purejsimage-accent-for-dark-1024.png">
      <source media="(prefers-reduced-motion: reduce)" srcset="https://purejsimage.com/assets/brand/purejsimage-accent-for-light-1024.png">
      <source media="(prefers-color-scheme: dark)" srcset="https://purejsimage.com/assets/readme/purejsimage-accent-for-dark-1024.gif">
      <img src="https://purejsimage.com/assets/readme/purejsimage-accent-for-light-1024.gif" width="510" alt="PureJsImage">
    </picture>
  </a>
</h1>

<p><strong>Image processing for Node.js and browsers</strong> · Written in TypeScript</p>

<!-- capabilities:readme-strip:start -->
<p>
  JPEG · PNG · WebP · AVIF · JPEG XL · GIF · BMP · TIFF · ICO · JPEG 2000 · Radiance HDR · QOI · Netpbm and PFM · TGA<br>
  <a href="#supported-formats">135 scientific readers · 36 geographic raster readers</a>
</p>
<!-- capabilities:readme-strip:end -->

<p>
  <a href="https://www.npmjs.com/package/purejsimage"><img alt="npm version" src="https://img.shields.io/npm/v/purejsimage?logo=npm&amp;logoColor=white&amp;color=d52677&amp;labelColor=262a3e"></a>
  <a href="https://github.com/PureJsImage/PureJsImage/actions/workflows/ci.yml"><img alt="CI status" src="https://img.shields.io/github/actions/workflow/status/PureJsImage/PureJsImage/ci.yml?branch=main&amp;logo=githubactions&amp;logoColor=white&amp;label=CI&amp;labelColor=262a3e"></a>
  <a href="https://github.com/PureJsImage/PureJsImage/blob/main/package.json"><img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime_dependencies-0-0866cd?labelColor=262a3e"></a>
  <a href="https://github.com/PureJsImage/PureJsImage/blob/main/LICENSE"><img alt="MIT license" src="https://img.shields.io/npm/l/purejsimage?color=6b57e8&amp;labelColor=262a3e"></a>
</p>

<p>
  <a href="https://purejsimage.com/docs/"><strong>Get started</strong></a> ·
  <a href="https://purejsimage.com/demo/"><strong>Try the demo</strong></a> ·
  <a href="https://purejsimage.com/docs/api/">API</a> ·
  <a href="https://purejsimage.com/codecs/">Formats</a> ·
  <a href="https://purejsimage.com/">Website</a> ·
  <a href="https://www.youtube.com/playlist?list=PLBcQMC3bJffc">YouTube explainers</a> ·
  <a href="#contributors">Contributors</a>
</p>

<p align="center">
  <a href="https://purejsimage.com/astronomy/#galaxy"><img width="32%" src="https://purejsimage.com/assets/readme/hubble-galaxy.jpg" alt="Open the Whirlpool Galaxy in the FITS viewer"></a>
  <a href="https://purejsimage.com/astronomy/#nebula"><img width="32%" src="https://purejsimage.com/assets/readme/hubble-nebula.jpg" alt="Open the Pillars of Creation in the FITS viewer"></a>
  <a href="https://purejsimage.com/geo/#satellite"><img width="32%" src="https://purejsimage.com/assets/readme/sentinel2-sf-bay.jpg" alt="Salt ponds at the south end of San Francisco Bay, read from a Sentinel-2 scene"></a>
</p>

<p>Open the Hubble images in the <a href="https://purejsimage.com/astronomy/">FITS viewer</a> · <a href="https://purejsimage.com/geo/#satellite">Read the Sentinel-2 scene</a> · <a href="#space-and-satellite-images">Image credits</a></p>

</div>

## Installation

```sh
npm install purejsimage
```

Use Node.js 22 or newer, or [run in the browser](https://purejsimage.com/compress-image-before-upload/).
The core package has no runtime dependencies. [Find a package for your framework or build tool](#integrations).

## Usage

Save a [sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg)
as `photo.jpg` next to `resize.mjs`, then run `node resize.mjs`. You should get a 480 × 296 pixel `thumb.jpg`.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
await photo.autoOrient()
  .resize({ width: 480, withoutEnlargement: true })
  .jpeg({ quality: 82 })
  .toFile('thumb.jpg')
```

Handling uploads? [Set byte and pixel limits](https://purejsimage.com/resize-image-nodejs/) before decoding.
In the browser, [open a File or Blob](https://purejsimage.com/compress-image-before-upload/) with `purejsimage/browser`.

## Supported formats

<!-- capabilities:readme:start -->
PureJsImage reads **14 image formats** and writes 13 of them. It also has **135 scientific readers** and **36 geographic raster readers**. All of them are TypeScript code in this repository. None needs a native binary.

| Group | Count | Formats |
| --- | ---: | --- |
| [Web images](#image-codecs) | 6 | JPEG, PNG, WebP, AVIF, JPEG XL, GIF |
| [Other image formats](#image-codecs) | 8 | BMP, TIFF, ICO, JPEG 2000 / JP2, Radiance HDR / RGBE, QOI, Netpbm and PFM, TGA / TARGA |
| [Experimental](#image-codecs) | 1 | HEIF / HEIC |
| [Common raster and whole-slide](https://purejsimage.com/scientific-formats/#common-raster-whole-slide) | 25 | PNG, JPEG, WebP, BMP, JPEG 2000 / JP2, TIFF, OME-TIFF, OME-Zarr, Aperio SVS, Imaris IMS, Leica LIF, Nikon ND2, Zeiss CZI, Hamamatsu NDPI, BigDataViewer HDF5, Zeiss LSM, Leica SCN, FLIR radiometric JPEG, ScanImage TIFF, Philips TIFF, Micro-Manager multipage TIFF, DeltaVision DV, Olympus OIR, Ventana BIF, MIRAX MRXS |
| [Electron microscopy](https://purejsimage.com/scientific-formats/#electron-microscopy) | 20 | Gatan DigitalMicrograph, FEI/Thermo TIA SER, FEI/Thermo TIA EMI, NCEM EMD 0.2, FEI/Thermo Velox EMD, Delmic Odemis HDF5, HyperSpy HSpy, HyperSpy ZSpy, Oxford H5OINA, Oxford EBSP, Cryo-EM EER, EMPAD XML + RAW, Bruker BCF, NanoMegas ASTAR blockfile, Quantum Detectors Merlin MIB, Phenom ELID EDS, SEMPER UNF, TVIPS recording, Panta Rhei PRZ, Dectris ARINA |
| [AFM, SPM, and surface metrology](https://purejsimage.com/scientific-formats/#afm-spm-surface-metrology) | 24 | Gwyddion Simple Field, Nanonis SXM, Igor Binary Wave v5, Digital Surf SUR/PRO, X3P surface exchange, Nanonis 3DS, Gwyddion GWY, Bruker NanoScope raw images, Nanosurf NID, JPK image TIFF, Zygo MetroPro DAT, Alicona AL3D, BCR float heights, FRT MicroProf, NT-MDT scanned height, Molecular Imaging MI, Wyko OPD, Sensofar PLU, Sensofar PLU-X, Keyence VK3, VK4 and VK6, ISO 25178 SDF, Zygo DATX, Olympus LEXT, Bruker OPDx |
| [Medical and volume interchange](https://purejsimage.com/scientific-formats/#medical-volume-interchange) | 17 | MRC/CCP4, NRRD, MetaImage MHD/MHA, NIfTI-1/2, DICOM Part 10 Image, FreeSurfer MGH / MGZ, AFNI HEAD + BRIK, MINC2, VASP CHGCAR, XCrySDen XSF, OpenDX, VTK XML ImageData, Philips PAR + REC, SEG-Y, DSN6 / BRIX, Gaussian Cube, MINC1 stored voxels |
| [Astronomy](https://purejsimage.com/scientific-formats/#astronomy) | 8 | FITS, ASDF, XISF, Astronomy Zarr, NASA PDS4, NASA PDS3, VICAR, USGS ISIS3 |
| [Weather, radar and satellite](https://purejsimage.com/scientific-formats/#weather-radar-satellite) | 5 | ODIM_H5 radar, GRIB2, NEXRAD Level II, Sentinel-1 SAFE, GRIB edition 1 |
| [Spectroscopy and detector interchange](https://purejsimage.com/scientific-formats/#spectroscopy-detector-interchange) | 26 | ENVI, CBF/imgCIF, Lispix RPL/RAW, EMSA/MAS spectrum, imzML + IBD, EIGER NXmx, ESRF EDF, ADSC SMV, Becker & Hickl SDT, Princeton Instruments SPE 3, PicoQuant PTU, Andor SIF, Prophesee EVT3, MAR345, Bruker SFRM, Renishaw WiRE WDF, ANG/CTF orientation map, HORIBA Jobin Yvon LabSpec XML, TriVista spectra, Bruker SPX, Hamamatsu streak camera IMG, KappaCCD KCD, GE ADEPT detector, FIT2D array, FIT2D mask, MPA coincidence map |
| [Raw numeric interchange](https://purejsimage.com/scientific-formats/#raw-numeric-interchange) | 10 | HDF5, NumPy NPZ, NetCDF-4, NeXus NXdata, MATLAB v7.3, MATLAB Level 5, N5, Neuroglancer precomputed, Zarr, NumPy NPY |
| [Geographic rasters](#geographic-rasters) | 36 | GeoTIFF, GeoZarr, Image plus world file, ENVI, Esri ASCII Grid, SRTM HGT, Classic NetCDF / CF, NetCDF-4 / CF, Golden Software Surfer, GRASS ASCII Grid, GXF, ISG geoid grid, Leveller, Terragen, Japanese DEM, NRCan BYN, NOAA GTX, NTv2, Raster Matrix Format, ERDAS IMAGINE, Bathymetric Attributed Grid, National Imagery Transmission Format, PCIDSK, BSB, EHdr, ER Mapper, ERDAS LAN, PCRaster, FARSITE LCP, Northwood GRC, Northwood GRD, Vaisala IRIS CAPPI, USGS DEM, DTED Level 0, Sentinel-2 Level-2A SAFE, Landsat Collection 2 Level-2 |

The first three rows are codecs for the [image pipeline](#ordinary-image-pipeline). The next seven are [scientific readers](#scientific-datasets) that return the original numeric samples. The last row uses the [geographic API](#geographic-rasters). A format can appear in more than one row, so the counts do not add up to a number of unique formats.

<a id="stable-ordinary-codecs"></a>
<a id="experimental-codecs"></a>

### Image codecs

| Format | Read | Write | Animation | Optional WASM |
| --- | --- | --- | --- | --- |
| [JPEG](docs/codecs/jpeg-codec-support.md) | Yes | Yes | No | [Baseline and progressive read; baseline write](https://purejsimage.com/api/#wasm-acceleration) |
| [PNG](docs/codecs/png-codec-support.md) | Yes | Yes | Yes | [8-bit read/write](https://purejsimage.com/api/#wasm-acceleration) |
| [WebP](docs/codecs/webp-codec-support.md) | Yes | Yes | Yes | [Lossy decode; lossless steps](https://purejsimage.com/api/#wasm-acceleration) |
| [AVIF](docs/codecs/avif-codec-support.md) | Yes | Yes | Yes | [Selected 8-bit and 10-bit still decode](https://purejsimage.com/api/#wasm-acceleration) |
| [JPEG XL](docs/codecs/jpegxl-codec-support.md) | Yes | Yes | Separate API | No |
| [GIF](docs/codecs/gif-codec-support.md) | Yes | Yes | Yes | No |
| [BMP](docs/codecs/bmp-codec-support.md) | Yes | Yes | No | No |
| [TIFF](docs/codecs/tiff-codec-support.md) | Yes | Yes | No | No |
| [ICO](docs/codecs/ico-codec-support.md) | Yes | Yes | No | No |
| [JPEG 2000 / JP2](docs/codecs/jpeg2000-codec-support.md) | Yes | No | No | No |
| [Radiance HDR / RGBE](docs/codecs/hdr-codec-support.md) | Yes | Yes | No | No |
| [QOI](docs/codecs/qoi-codec-support.md) | Yes | Yes | No | No |
| [Netpbm and PFM](docs/codecs/netpbm-codec-support.md) | Yes | Yes | No | No |
| [TGA / TARGA](docs/codecs/tga-codec-support.md) | Yes | Yes | No | No |
| [HEIF / HEIC (experimental)](docs/codecs/heif-codec-support.md) | Yes | No | Read only | No |

Click a format for its full support list, or see the [codec support matrix](https://purejsimage.com/codecs/). Read and write cover the cases listed there. Experimental codecs need a separate import and are excluded from `allCodecs`.

WASM is optional and covers only the work shown. Everything else runs in TypeScript. A separate accelerator runs Lanczos 3 and box downscaling for 8-bit RGB and RGBA. [Setup, supported cases and fallback behavior](https://purejsimage.com/api/#wasm-acceleration).

<details>
<summary>What each image codec covers</summary>

- **[JPEG](docs/codecs/jpeg-codec-support.md):** 8-bit baseline and progressive, grayscale, RGB and CMYK. Supports lossless turns and aligned crops on grayscale and YCbCr. Gain maps use the HDR API.
- **[PNG](docs/codecs/png-codec-support.md):** 1–16-bit PNG and APNG decode. Still and animated 8/16-bit grayscale, RGB and RGBA output. Exact still palettes and optional color reduction for 8-bit PNG and APNG.
- **[WebP](docs/codecs/webp-codec-support.md):** Static and animated lossy, lossless and near-lossless output with alpha. Optional low-memory lossy encoding.
- **[AVIF](docs/codecs/avif-codec-support.md):** Reads 8/10/12-bit stills, spatial layers and supported animations. Writes stills, grids and animations. Use purejsimage/hdr for PQ and HLG output.
- **[JPEG XL](docs/codecs/jpegxl-codec-support.md):** Lossless and lossy stills, exact JPEG recovery, native precision and HDR gain maps. Separate animation APIs with experimental lossy writing.
- **[GIF](docs/codecs/gif-codec-support.md):** Any frame or every animated frame; static and animated output with 256-color palettes.
- **[BMP](docs/codecs/bmp-codec-support.md):** Common Windows/OS2 and palette/RLE inputs; 24-bit RGB or 32-bit RGBA output.
- **[TIFF](docs/codecs/tiff-codec-support.md):** Classic TIFF/BigTIFF, strips, tiles and pages. Scientific, OME and whole-slide APIs are separate.
- **[ICO](docs/codecs/ico-codec-support.md):** One selected PNG or DIB icon on read; multi-size icon output. No CUR.
- **[JPEG 2000 / JP2](docs/codecs/jpeg2000-codec-support.md):** Static Part 1 JP2, 1–16-bit samples. No HTJ2K, JPX or encoding.
- **[Radiance HDR / RGBE](docs/codecs/hdr-codec-support.md):** RGBE decode to float32 RGB and RGBE output. No XYZE.
- **[QOI](docs/codecs/qoi-codec-support.md):** QOI v1 RGB/RGBA still images.
- **[Netpbm and PFM](docs/codecs/netpbm-codec-support.md):** PBM, PGM, PPM, PAM and float32 PFM; one image per file.
- **[TGA / TARGA](docs/codecs/tga-codec-support.md):** Palette, grayscale and RGB/RGBA inputs, including RLE; RGB/RGBA output.
- **[HEIF / HEIC (experimental)](docs/codecs/heif-codec-support.md):** Opt-in stills, thumbnails and selected HEVC sequences. Patent notice below.

</details>
<!-- capabilities:readme:end -->

### HEIF and HEIC

Experimental HEIF/HEIC is available only from `purejsimage/codecs/experimental/heic`. It remains
excluded from `allCodecs` because HEIC commonly carries HEVC/H.265 content that may be subject to
third-party patent rights. The project’s MIT license grants no third-party patent rights. Users and
distributors, including commercial products and services, must evaluate their own licensing obligations.

To add HEIC to an existing library, pass `[...allCodecs, experimentalHeicCodec]` to
`createImageLibrary`. Version 0.24.0 adds embedded previews
and timed HEIC sequences. Use [`resolutionLevel: 1`](docs/codecs/heif-codec-support.md#open-a-phone-photo-or-its-embedded-preview)
for the largest linked preview of a photo. A sequence opens on its cover photo
if present, otherwise on its first visible frame. Use
[`frame: 0` or `animated: true`](docs/codecs/heif-codec-support.md#select-a-sequence-frame-or-export-an-animation)
to select that first frame explicitly or convert the sequence to APNG, GIF or WebP.
The decoder handles intra pictures and some single-reference P pictures.

## Integrations

Each [integration](https://purejsimage.com/integrations/) installs PureJsImage automatically.

| Guide | Install |
| --- | --- |
| [Jimp · Read and write WebP](https://purejsimage.com/integrations/jimp-webp/) | `npm install jimp @purejsimage/jimp-webp` |
| [Express · Resize uploads](https://purejsimage.com/integrations/express/) | `npm install express @purejsimage/express` |
| [Uppy · Compress before upload](https://purejsimage.com/integrations/uppy/) | `npm install @uppy/core @purejsimage/uppy` |
| [Node-RED · Process images in a flow](https://purejsimage.com/integrations/node-red/) | `cd ~/.node-red && npm install @purejsimage/node-red` |
| [webpack · Limit JPEG size](https://purejsimage.com/integrations/webpack/) | `npm install -D webpack @purejsimage/webpack` |
| [Vite · Limit JPEG size](https://purejsimage.com/integrations/vite/) | `npm install -D vite @purejsimage/vite` |
| [Astro · Serve thumbnails](https://purejsimage.com/integrations/astro/) | `npm install astro @astrojs/node @purejsimage/astro` |

## Explore PureJsImage

PureJsImage resizes, crops and converts images in Node.js and browsers. Use it when
you need to shrink a photo before upload, ship a Lambda function without native
binaries, or resize a large JPEG without keeping every decoded pixel in memory.
[See how JPEG memory use depends on the file](https://purejsimage.com/#memory-model).

### Space and satellite images

Switch filters on the [Whirlpool Galaxy](https://purejsimage.com/astronomy/#galaxy)
or change the colors of the [Pillars of Creation](https://purejsimage.com/astronomy/#nebula).
You can also [align three Hubble exposures](https://purejsimage.com/astronomy/hubble/)
or [extract a spectrum from a FITS cube](docs/astronomy.md#try-a-fits-cube).

Hubble images by NASA, ESA, S. Beckwith and the Hubble Heritage Team (STScI/AURA),
and by Jeff Hester, Paul Scowen (ASU) and NASA/ESA. Cropped and color mapped.
[Sources and changes](benchmark/astronomy/samples/SOURCES.md) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

The San Francisco Bay image is a 1,440 × 960 pixel window of Sentinel-2 scene
`S2B_10SEG_20240627_0_L2A`, found with STAC and read over HTTP range requests.
See [how to read a satellite window](docs/satellite-archives.md) and the
[render script](scripts/render-sentinel2-showcase.ts). Contains modified
Copernicus Sentinel data 2024.

### When to use another library

- **Already using Sharp?** Keep it if native binaries work in your deployment and speed matters most.
  Sharp was fastest in our [12 MP JPEG test](https://purejsimage.com/blog/javascript-image-processing-benchmarks-2026/).
- **Using Jimp?** If you only need WebP, [add a format plugin](https://purejsimage.com/guides/jimp-webp/).
  If large photos exhaust memory, try [moving the resize step](https://purejsimage.com/guides/migrate-from-jimp/).
  On the baseline JPEG in that test, PureJsImage used about half the peak process memory of Jimp.

### Find a working example

[Guide for AI agents](https://purejsimage.com/llms.txt) · [0.27.0 API in JSON](https://purejsimage.com/docs/v/0.27.0/index.json) · [Thumbnail example in Markdown](https://purejsimage.com/recipes/thumbnail.md) · [Format support in JSON](https://purejsimage.com/capabilities.json)

| Your input | Working example |
| --- | --- |
| File path or Buffer | [Make a JPEG thumbnail in Node.js or AWS Lambda](https://purejsimage.com/resize-image-nodejs/) |
| Browser File or uploaded photo | [Fit a JPEG into 500 KB](https://purejsimage.com/compress-image-before-upload/) · [Starter project](https://github.com/PureJsImage/PureJsImage/tree/main/examples/jpeg-upload) |
| React or server uploads | [React upload preview](https://purejsimage.com/guides/react-image-upload/) · [Express, Next.js and Workers endpoints](https://purejsimage.com/guides/image-endpoints/) |
| Sideways or mirrored thumbnails | [Download all eight EXIF orientation test images](https://purejsimage.com/exif-orientation-test/) |
| RGBA bytes, Canvas or ImageData | [Resize pixels and save a PNG](https://purejsimage.com/raw-pixels/) |
| Existing Jimp or Sharp code | [Add WebP to Jimp](https://purejsimage.com/guides/jimp-webp/) · [Move a Jimp avatar pipeline](https://purejsimage.com/guides/migrate-from-jimp/) · [Move a Sharp thumbnail pipeline](https://purejsimage.com/guides/migrate-from-sharp/) |
| Website images | [Set a JPEG byte limit in webpack](https://purejsimage.com/guides/webpack-jpeg-budget/) · [Resize images in Nifra](https://purejsimage.com/guides/nifra/) |
| Server thumbnails | [Astro image service](https://purejsimage.com/guides/astro-image-service/) · [Deno and Supabase uploads](https://purejsimage.com/guides/deno-supabase/) |
| Automation | [Import a Node-RED flow to fit a JPEG under 100 KB](https://purejsimage.com/guides/node-red/) |
| Older PureJsImage versions | [Upgrade a Cloudflare Worker from 0.17.0 to 0.22.0](https://purejsimage.com/guides/upgrade-from-0-17/) |

For ImageScript, see the [migration guide](docs/migrate-from-imagescript.md) and [watermark example](examples/migrations/imagescript.ts).

See the [Jimp feature comparison](docs/jimp-parity.md) for version differences and missing operations.
The [troubleshooting blog](https://purejsimage.com/blog/) includes a
[Lambda ZIP example](https://purejsimage.com/blog/sharp-aws-lambda/) you can test locally.

## Choose the API for your data

PureJsImage opens, inspects, transforms and writes images in Node.js and modern browsers.
Its first-party TypeScript codecs have no runtime dependency tree, native addon or system executable.
It is useful when the same image workflow needs to run in a browser and on a server, or when
source-sized RGBA buffers make a JavaScript pipeline too expensive in AWS Lambda.

- **Lower memory use:** process rows, strips, tiles or regions when the format allows it. Some
  operations need a full image or saved coefficients; those limits are documented.
- **Clear errors:** unsupported files and options fail with an explanation. Benchmarks check
  that the output is correct before reporting speed.
- **Optional acceleration:** add JPEG, PNG, WebP or resize WASM accelerators when they help your application.
  You import and register them yourself; the default TypeScript path never loads them.

| API | Use it for | What to know |
| --- | --- | --- |
| [Image codecs and processing](#ordinary-image-pipeline) | Open, orient, crop, resize, convert and encode | Read and write support vary by codec. Ordinary images can also have high-precision samples. |
| [Scientific datasets](#scientific-datasets) | Original numeric samples, axes, channels, calibration, spectra, planes and volumes | A reader does not imply a writer or every instrument/container variant. You choose how numbers become display colors. |
| [Geographic rasters](#geographic-rasters) | Spatial reference, georeferencing, dimensions, regions, overviews and supported reprojection | Uses the supported raster readers. Check the format’s region and projection support. |

A TIFF can be an ordinary image, a scientific dataset or a geographic raster depending on its data
and the API you use. These areas overlap; their format counts are not additive. JPEG XL's
native-channel API does not register it as a scientific reader, and recognizing a container does
not imply support for every schema it can hold.

[Install](#installation) · [JPEG XL tools](#jpeg-xl) · [Format tables](#supported-formats) ·
[Package size](#package-sizes) · [Benchmarks](#current-benchmark-snapshots) ·
[Development](#development)

## Node.js and browser support

PureJsImage supports Node.js 22 and newer. We recommend **Node.js 26 LTS** for new projects
and test on Node.js 22, 24 and 26. This repository uses Node.js 26.15.0 by default.
Run `nvm use` in a checkout to select it.

In modern browsers, import the core API from `purejsimage/browser`. We test in Chromium,
Firefox and WebKit. Public APIs are pre-1.0 and may still receive breaking refinements.

## Ordinary image pipeline

To convert a transparent PNG to a JPEG, register both formats. JPEG cannot store transparency.
Set `background` to the color you want behind the image. This example uses white.

```ts
import { createImageLibrary } from "purejsimage";
import { jpegCodec } from "purejsimage/codecs/jpeg";
import { pngCodec } from "purejsimage/codecs/png";

const images = createImageLibrary({ codecs: [jpegCodec, pngCodec] });
const image = await images.open("input.png");

await image
  .autoOrient()
  .resize({ width: 1200, withoutEnlargement: true })
  .jpeg({ quality: 80, background: "#ffffff" })
  .toFile("output.jpg");
```

For smaller JPEGs at similar visual quality, use `.jpeg({ quality: 80, optimize: true })`.
Quality ranges from 1 to 100 and defaults to 80. The optimized encoder uses different quantization
steps, so the same quality number can produce a different file size and visual score. It uses 4:4:4
chroma at quality 95 and above unless you set `chromaSubsampling`. Baseline output uses up to 1 MiB
of coefficients to choose Huffman codes before it starts writing scan data. For larger images it
can keep the standard codes when the first blocks show little potential for savings. Adding
`progressive: true` uses full-image coefficient storage. Both optimized modes use TypeScript.

### Fit a file under a byte limit

Use `encodeToSize` with a still JPEG or lossy WebP output. The limit includes
file headers and any metadata you keep.

```ts
import { createImageLibrary } from "purejsimage"
import { jpegCodec } from "purejsimage/codecs/jpeg"
import { encodeToSize } from "purejsimage/encode-to-size"

const images = createImageLibrary([jpegCodec])
const photo = (await images.open("upload.jpg")).autoOrient()
const file = await encodeToSize(photo.resize({ width: 1600 }).jpeg(), {
  maxBytes: 500_000,
  minQuality: 50,
})
```

`file.data` holds the encoded bytes as a `Uint8Array`. The result also gives
`format`, `width`, `height`, `quality`, `bytes` and `attempts`. In browsers,
import `createImageLibrary` from `purejsimage/browser` and open a file or bytes.
For WebP, register `webpCodec` and use `.webp()`.

The search starts at the encoder's `quality` setting (100 if omitted). It tries
the minimum (default 1) next, then narrows the range. It returns the highest
quality it tested that fit. File sizes can rise or fall between settings, so
an untested quality might also fit. Set `maxAttempts` from 1 to 100 (default 10).
Dimensions stay fixed unless you set a smaller `fallbackWidth`. If the minimum
quality misses, the search can spend the remaining attempts at that width,
keeping the aspect ratio.

Pass a `sink` to write only the selected file and omit `data`. If no attempt
fits, `ImageError` has code `LIMIT_EXCEEDED` and the sink stays untouched.
Pass a `signal` to cancel. The search can hold two encoded files of up to
`maxBytes` each, plus codec memory. It can reuse up to 8 MiB of resized samples
when the output has fewer pixels than the source. Above `maxCacheBytes`, or
with that option set to zero, retries run the pipeline again.

### Edit pixels and make a round avatar

PureJsImage 0.22.0 adds `purejsimage/rgba`. Resize before calling `toRaw()`
so the full pixel buffer is only as large as the avatar. With a JPEG or PNG
input and the corresponding codecs registered, save the result as PNG to keep
the transparent corners.

```js
import { circle, hasAlpha } from 'purejsimage/rgba'

const photo = await images.open(input)
const avatar = await photo.autoOrient()
  .resize({ width: 128, height: 128, fit: 'cover' })
  .toRaw({ format: 'rgba8' })
circle(avatar)
console.log(hasAlpha(avatar))
const png = await images.fromRaw(avatar.data, avatar).png().toBuffer()
```

`circle()` changes alpha in place. Its one-pixel inner edge scales the
existing alpha, so transparent pixels stay transparent. To apply a separate
grayscale mask, use `mask(avatar, stencil)`.
For a straight RGBA stencil, use `mask(avatar, stencil, { channel: 'luminance' })`
to include the stencil's alpha like Jimp 2.3. The default averages RGB
and ignores stencil alpha like Jimp 1.7. Use `roundCorners(avatar, { radius: 16 })`
to soften all four corners without making transparent pixels visible.

For a JPEG, you can also mask one row at a time. This
version adds alpha after resizing. If you already have straight RGBA8 input,
skip `convertPixelFormat()` so the mask keeps transparent pixels hidden.

```js
import { circleMask } from 'purejsimage/rgba'

const avatarPng = await (await images.open('photo.jpg'))
  .autoOrient()
  .resize({ width: 128, height: 128, fit: 'cover' })
  .convertPixelFormat({ format: 'rgba8', alpha: 1 })
  .composite(circleMask())
  .png().toBuffer()
```

Use `image.composite(rawOverlay(label), { left: 8, top: 8 })` for an existing
raw label. This copies the label pixels once and skips the intermediate PNG.
See the [RGBA helpers](https://purejsimage.com/api/#rgba) for mask channels,
border trimming and visual comparisons.

### Create a canvas and add a border

Install `purejsimage@0.27.0` to run the editing examples. Save each Node example as
`example.mjs` and run `node example.mjs`. See the
[0.27.0 API reference](https://purejsimage.com/docs/v/0.27.0/api.md).

`images.create()` starts a solid or transparent
RGBA8 image. This Node example creates a blue badge with a white border and rounded
corners. In a browser, import `createImageLibrary` from `purejsimage/browser`.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { border } from 'purejsimage/geometry'
import { roundedMask } from 'purejsimage/rgba'

const images = createImageLibrary([pngCodec])
const badge = images.create({ width: 96, height: 48, background: '#2255cc' })
  .warp(border(4, '#ffffff'))
  .composite(roundedMask({ radius: 12 }))
const { data, info } = await badge.png().toBuffer({ resolveWithObject: true })
console.log(info.width, info.height, info.size === data.byteLength) // 104 56 true
```

The default canvas is transparent black. Backgrounds accept `'transparent'`,
`#RRGGBB` or `#RRGGBBAA`. The canvas stores one pixel and generates bands up to
64 KiB or one wide row. Pixel and decoded byte limits still apply to the canvas.

- `border(4, '#ffffff')` adds four white pixels on every side. The default color is black.
- Import `extend` from `purejsimage/geometry` and use
  `.warp(extend({ left: 8, bottom: 4, background: '#ff0000' }))` for individual edges.
  Omitted edges add zero pixels. `extend(8)` adds eight transparent pixels all around.
  A background extension produces RGBA8 and preserves existing alpha.
- To fill from the image itself, set `extendWith` to `'copy'` for the nearest edge,
  `'mirror'` for reflection or `'repeat'` for tiling. These keep the input format.
  Solid and copied borders stream. Large reflections and vertical repeats can use
  [temporary storage](#memory-and-optional-temporary-storage) under the same limits
  as other warps. Set `maxMemoryBytes` to limit in-memory tile storage.
- `roundedMask` multiplies alpha on the current canvas. It accepts a radius in
  pixels or an object with `topLeft`, `topRight`, `bottomLeft` and `bottomRight`.
  Omitted corners stay square. For a photo, use `.ensureAlpha()` before the mask.

### Trim a background and export a channel

These helpers work on full-range `gray8`, `rgb8` and straight
`rgba8` still images. This Node example removes a white border, keeps two pixels
of padding and exports the remaining opacity as a grayscale PNG.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { trim } from 'purejsimage/smart-crop'

const images = createImageLibrary([pngCodec])
const logo = (await images.open('logo.png')).autoOrient()
const cropped = await trim(logo, { background: '#ffffff', threshold: 8, padding: 2 })
if (!cropped.empty) {
  await cropped.image.ensureAlpha().extractChannel('alpha').png().toFile('mask.png')
}
```

`trim` measures the pipeline in its current coordinates. The default background is
the top left pixel. A pixel counts as content when alpha or any premultiplied RGB
component differs by more than `threshold` (0 to 255, default 0). This ignores hidden
RGB at zero alpha. The result includes the crop `region` and a lazy `image`. If every
pixel matches, `empty` is true and the image keeps its dimensions. Keep the input
available and unchanged for measurement and rendering. Each pass reads the pipeline
once. For alpha-only trimming on the original input, use `trimTransparent`.

| Method | Result |
| --- | --- |
| `.to8Bit()` | Convert a still to gray8, rgb8 or rgba8 for editing. Keeps existing alpha. Full-range 8-bit inputs pass through. |
| `.ensureAlpha(0.5)` | Add half coverage if alpha is missing. The default is 1. Existing alpha stays unchanged. |
| `.removeAlpha()` | Return RGB8, including hidden colors at zero alpha. |
| `.flatten({ background: '#ffffff' })` | Blend over white and return RGB8. The default is black. |
| `.extractChannel('red')` | Return one gray8 channel. Choose red, green, blue or alpha, or use a zero-based index. A missing channel raises an error. |

For mixed 8-bit and 16-bit photos, use `image.to8Bit().ensureAlpha()` before
applying a mask. This explicitly reduces precision on that branch. Keep the
original `image` for native-depth output. The conversion uses the decoder’s
display ranges when available. Otherwise it maps integer samples across their
range and floating-point samples from 0 to 1. Use `window()` for a custom
grayscale range or `convertPixelFormat()` to specify a float range.

### Get encoded output details or a data URL

`toBuffer()` still returns the bytes by default.
Pass `{ resolveWithObject: true }` to get `{ data, info }` in Node or a browser.
The library reads the encoded header in memory to report width, height, format,
MIME type, channel count and size in bytes. The input is encoded once.

For a small inline image, use the optional `purejsimage/output` helpers.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { toDataURL } from 'purejsimage/output'

const images = createImageLibrary([pngCodec])
const swatch = images.create({ width: 16, height: 16, background: '#289654' })
const url = await toDataURL(swatch.png())
console.log(url.startsWith('data:image/png;base64,')) // true
```

Use `toBase64(image)` from the same import for the text alone. Both functions
accept `{ signal }` as a second argument. They encode chunks directly into text.
The returned string holds about four characters per three bytes. Use `toSink()`
for large files when you can send binary data.

### Resize without enlarging small uploads and write a stream

This Node example writes a thumbnail to a writable stream and checks its byte count.

```ts
import { createWriteStream } from 'node:fs'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { nodeSink } from 'purejsimage/streams/node'

const images = createImageLibrary([jpegCodec])
const photo = (await images.open('photo.jpg')).autoOrient()
const thumb = photo.resize({
  width: 480, height: 320, fit: 'cover', withoutEnlargement: 'clamp',
}).jpeg({ quality: 82 })
const info = await thumb.toSink(nodeSink(createWriteStream('preview.jpg')), {
  resolveWithObject: true,
})
console.log(info.width, info.height, info.size)
```

- In a browser worker, `job.resize` accepts the same kernels, `withoutReduction`
  and `withoutEnlargement` settings as `resize()`.
- With `'clamp'`, a 96 × 64 input stays 96 × 64. For `cover` and `fill` each
  requested dimension is capped at the available size. The older boolean
  `withoutEnlargement: true` still produces the requested box for those fits.
  With `contain`, the image can keep its size inside a padded canvas.
- `withoutReduction: true` prevents downscaling. A `cover` crop can still remove
  edges. A `contain` canvas can grow to hold the original pixels.
- `toFile(path, { inferFormat: true })` selects a registered encoder from the
  extension. An explicit encoder takes precedence. By default the path has no
  effect on the format. Use a fresh destination path. For Node file inputs,
  `toFile` rejects the same file, including hard links and symbolic links.
  An interrupted write can remove a partially written destination.
- Both `toFile` and `toSink` return `undefined` by default. Pass
  `{ resolveWithObject: true }` for planned width and height, format, MIME type
  and bytes sent to the sink. A downstream sink that edits the file can change
  its length. Use `toBuffer` for channel information from the encoded header.

In Node, import `nodeSource` and `nodeSink` from `purejsimage/streams/node`.
In a browser, import `streamSource`, `responseSource` and `webSink` from
`purejsimage/streams`. Use `await images.open(await nodeSource(readable))` or
`await images.open(await streamSource(readableStream))`. For a successful fetch
response use `await responseSource(response, { maxInputBytes, signal })`.
The helper also accepts a trusted URL and disables redirects when it fetches.
Validate any user-supplied URL against your own allowlist before fetching.

Readers finish ingesting the encoded file before decoding. They retain it in
64 KiB pages for random access and reject inputs over `maxInputBytes` (32 MiB
by default). Use a file path or an HTTP range source for larger inputs. Writers
wait for each write before accepting another chunk and close or abort the
destination. Pass `{ signal }` to `toSink` to cancel a blocked `nodeSink` or
`webSink` write. For example, `await photo.png().toSink(webSink(writable), { signal })`.
Use the adapter's own `{ signal }` option when writing to it directly. A split
input stream can have another reader. Cancelling your branch leaves that reader
in control of its copy.

### Draw a badge and place several overlays

Use `purejsimage/drawing` for filled rectangles,
ellipses, polygons, lines and shadows. Coordinates start in the upper left.
This example writes a 160 × 80 PNG in Node.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { cssColor, dropShadow, ellipse, rectangle } from 'purejsimage/drawing'
import { layers } from 'purejsimage/rgba'

const images = createImageLibrary([pngCodec])
const badge = images.create({ width: 160, height: 80 })
  .composite(layers([
    { input: rectangle({ x: 8, y: 8, width: 140, height: 60 }, 'navy') },
    { input: ellipse({ x: 20, y: 18, width: 40, height: 40 }, 'gold') },
  ]))
  .composite(dropShadow({ dx: 3, dy: 4, radius: 3, color: cssColor('#0006') }))
await badge.png().toFile('badge.png')
```

- For encoded images and prepared layers, `image.composite([{ input: logoBytes,
  left: 8, top: 8 }, { input: rawOverlay(pixels) }])` applies up to 64 overlays
  in order. It uses the same stages and southeast default as individual calls.
- For one pass over the base rows, use `layers` with up to 256 raw images or
  prepared layers. Raw images default to the upper left and are copied once at
  preparation. Use `{ input: pixels, tile: true }` for a repeated watermark.
  Each tile needs one extra output-width row. Budget for the overlay pixels.
- `{ input: pixels, operation: 'dest-in' }` keeps the base through a raw mask.
  Porter-Duff operations use straight RGBA8 across the canvas, treating pixels
  outside the positioned source as transparent. Color blends use `blend` instead.
- `joinChannel(image, grayPixels)` from `purejsimage/rgba` adds or replaces alpha.
  Use `joinChannel(redImage, [green, blue, alpha])` for equally sized gray8
  planes. Omit alpha for RGB. `replaceChannel('red', plane)` is a layer.
- `cssColor` accepts named CSS colors, short or long hex, RGB and HSL.
  `boxShadow` draws a rectangular shadow. Apply `dropShadow` separately to
  the current RGBA8 silhouette. Both use a box blur, radius 0 to 128. Leave
  room for the shadow with `extend`. The silhouette blur rejects a row window
  over 16 MiB or a radius plus vertical offset over 512 pixels.

`path(d, color)` accepts SVG path commands
`M L H V C S Q T A Z` and their lowercase forms. Use a third argument for a centered
stroke with butt caps and miter joins. The same stroke width works on
`rectangle`, `ellipse` and `polygon`. Use two layers for both fill and stroke.
Paths use the nonzero winding rule and buffer one clipped color row.
A path can have up to 65,536 vertices, with a limit of 16,777,216 edge
checks across rows before the four coverage samples per row.

Use `linearGradient(from, to, stops)` or `radialGradient(center, radius, stops)`
as a shape color. The points use canvas coordinates. Give 2 to 64 stops in
ascending order, each with an `offset` from 0 to 1 and a CSS `color`.
Pass the same gradient to `.text()` with the `gradient` option. Leave out
`color` when using a text gradient. Text shadows and outlines use solid colors.

For an existing straight RGBA8 bitmap, `floodFill(pixels, x, y, color, options)`
from `purejsimage/rgba` fills connected neighbors in four directions in place.
Supply a packed `0xRRGGBBAA` color. The default `tolerance` is zero per
channel. The default `maxWorkingBytes` is 16 MiB for a visited bit per pixel
and a span stack. A scratch limit error leaves the bitmap untouched.
`colorDiff(first, second)` compares packed colors with Jimp's squared distance.
It can exceed 1 when the alpha bytes differ.

### Write JPEG credits and density

Import `jpegMetadataSink` from
`purejsimage/jpeg-metadata`. Use
`await photo.jpeg().toSink(jpegMetadataSink(sink, { dpi: 300, exif: { artist: 'A. Lee' } }))`
with an ordinary JPEG encoder. Leave out `keepExif()` when setting EXIF or DPI.
The helper writes a fresh directory with printable ASCII artist, copyright,
software and description fields and optional orientation 1 to 8. Use
`xmp` for a complete UTF-8 packet. Each must fit one APP1 segment.

For an existing single JPEG, use `await writeJpegMetadata(bytes, sink, options)`
from the same import. This copies compressed scans without decoding pixels.
Omitted segments stay intact. Set `exif` or `xmp` to `null` to remove it.
Replacing EXIF discards old tags. Include orientation if the pixels still
depend on it. When changing DPI on a tagged file, replace or remove EXIF too.
Compound files, extended XMP replacement and arbitrary EXIF merging are
unsupported. Other application markers may contain private data.

### Copy XMP between file formats

`readXmp` and `writePhotoMetadata` from
`purejsimage/photo-metadata` work on encoded single JPEG, still PNG and still
WebP files. For example, use `const xmp = await readXmp(jpegBytes)` and
`if (xmp) await writePhotoMetadata(webpBytes, sink, { xmp })`. A packet may
include location or personal data. Only copy it when appropriate for the recipient.

Pass `exif` to write a fresh directory with the same selected fields as the JPEG
helper above. Omitted tags in that directory are lost. Setting `xmp` or
`exif` to `null` removes that segment. Omitting either option keeps that segment.
The helper copies encoded pixels to the sink and closes it. Keep the encoded
input available until the write finishes.

The packet must fit a single standard JPEG APP1 segment. PNG output uses
uncompressed iTXt. Reading compressed PNG text requires `DecompressionStream`
and accepts up to 128 KiB of compressed input. The helper treats XMP as UTF-8
text and does not parse or update the XML.

When EXIF has no orientation, `metadata()` and `autoOrient()` can use
`tiff:Orientation` from one standard, uncompressed UTF-8 XMP packet up to
64 KiB in JPEG, PNG, WebP and still AVIF. Native AVIF transforms take
priority. If you copy XMP after rotating the pixels, remove or update the
old orientation first to avoid rotating the image twice.

### Find near-duplicate photos

Use `perceptualHash` to rank possible matches
before reviewing them. Hash each image once and store its 16 hex digits.

```ts
import { hammingDistance, perceptualHash } from 'purejsimage/similarity'

const first = await perceptualHash((await images.open('original.jpg')).autoOrient())
const second = await perceptualHash((await images.open('copy.jpg')).autoOrient())
console.log(hammingDistance(first, second))
```

The result counts differing bits from 0 to 64. A smaller number means the
previews have more similar patterns. Solid colors can give the same hash,
so check the images before removing files. Keep Jimp hashes in a separate
index. [Compare two photos in the browser](https://purejsimage.com/guides/find-duplicate-images/).

### Make a placeholder and keep photo credits

Make the preview from a still image or
a selected frame, before choosing an encoder or asking to keep metadata.

```ts
import { createPlaceholder } from 'purejsimage/placeholder'
import { keepPhotoCredits } from 'purejsimage/codecs/jpeg'

const photo = (await images.open('photo.jpg')).autoOrient()
const { dominantColor, blurHash } = await createPlaceholder(photo)
const thumbnail = await keepPhotoCredits(photo, ['copyright'])
  .resize({ width: 400, withoutEnlargement: true })
  .jpeg()
  .toBuffer()
```

`dominantColor` is the average color in the most common group of similar
colors in a 32 × 32 sample. Use it as a CSS background. Display the BlurHash
at the photo's aspect ratio. The defaults are four horizontal components,
three vertical components and white behind transparent pixels. Set
`componentsX` and `componentsY` from 1 to 9 and `background` to `#RRGGBB`.

For JPEG input, `keepPhotoCredits(photo)` copies printable ASCII Artist and
Copyright strings from the first EXIF directory. Pass a list to keep fewer.
The encoder gets fresh EXIF with only the selected tags. If none are present,
it gets no EXIF. Calling `keepExif()` cannot restore other tags. Check the
credit text itself before sharing it. ICC preservation is a separate choice.

`decodeBlurHash(hash, width, height, punch)`
from `purejsimage/placeholder` returns opaque RGBA8 pixels. The default
`punch` is 1. Request up to 4,096 pixels per side and 1,048,576 pixels total.

### Pick a crop or trim transparent borders

Use `resize({ width: 400, height: 400, fit: "cover", position: { x: 0.8, y: 0.2 } })`
to keep a point near the upper right in view. Coordinates run from 0 to 1
from the top left. The crop centers on the point where the edges allow it.
Call `autoOrient()` first to use display coordinates. Cover and contain also
accept `center` (default), `north`, `northeast`, `east`, `southeast`, `south`,
`southwest`, `west` and `northwest`. With contain, gravity places the image
inside the padded canvas.

```ts
import { smartCrop, trimTransparent } from "purejsimage/smart-crop";

const photo = await images.open(input);
const crop = await smartCrop(photo, { width: 400, height: 400 });
const thumbnail = await crop.image.jpeg().toBuffer();

const logo = await trimTransparent(await images.open(logoBytes), { threshold: 8 });
if (!logo.empty) await logo.image.png().toFile("trimmed.png");
```

Start with an open still image or one selected frame, before applying transforms.
Both helpers return a source-pixel `region` and an oriented `image` ready to encode.
Pass a `signal` to cancel planning. Pass it again when writing to cancel that step.

Choose `position: 'entropy'` in `smartCrop` to
favor a crop with a diverse range of brightness values. It slides a luma
histogram over the oriented preview and breaks ties toward the center.
For `trim`, specify `preserve: ['top', 'left']` to leave those edges intact.
The other two edges still use the requested padding and threshold.

Resize also accepts `kernel: 'cubic'` (Catmull-Rom, alias `'bicubic'`),
`'mitchell'` and `'lanczos2'`. The default remains `'lanczos3'`. To clip a
rotation to the original size, use `.warp(rotateFixed(30))` with
`rotateFixed` from `purejsimage/geometry`. Angles are clockwise in degrees.
The warp storage settings below apply.

By default, `smartCrop` scores contrast and color on an oriented preview up to
128 pixels per side. It can miss the subject. Pass an explicit `position` to
skip the preview. JPEG can use reduced decoding for the preview. Other codecs
may decode every row. Encoding reads the source again and requests the chosen
rectangle when the decoder supports it.

`trimTransparent` scans for pixels whose 8-bit alpha exceeds `threshold` (0 to
255, default 0). If none qualify it returns `empty: true` and the top-left
source pixel as a 1 × 1 crop. Check `empty` before writing.

### Make several sizes from one upload

Use `variants` with a still image to write JPEG, WebP or PNG files.
Version 0.24.0 also accepts `format: 'avif'` with the AVIF codec registered. Each name
takes resize settings, a format and optional encoder options. Register each
input and output codec with the library.

```ts
import { createImageLibrary } from "purejsimage"
import { jpegCodec } from "purejsimage/codecs/jpeg"
import { webpCodec } from "purejsimage/codecs/webp"
import { variants } from "purejsimage/variants"

const images = createImageLibrary([jpegCodec, webpCodec])
const photo = (await images.open("upload.jpg")).autoOrient()
const files = await variants(photo, {
  thumb: { width: 320, format: "webp" },
  large: { width: 1280, format: "webp", options: { quality: 82 } },
  fallback: { width: 1280, format: "jpeg" },
})
```

`files.thumb`, `files.large` and `files.fallback` contain encoded bytes. In a
browser, import `createImageLibrary` from `purejsimage/browser` and open a
`File` or bytes. Before calling `variants`, you can use `autoOrient()`,
`keepExif()` and `keepIcc()`. Put each resize in the request.

Give an output its own `sink` to stream the file and receive `undefined` for
that name. A slow sink pauses the pass. Pass `{ signal }` as the third argument
to cancel. On failure, open sinks are aborted. Closed files remain in place.

Matching sizes and filters share resized rows. Baseline JPEG can reconstruct
several scales in one scan. Progressive JPEG keeps the coefficients needed by
the largest scale. Import `explainVariants` from the same entry and call it
with the same arguments to see the passes, decode scales and shared resize
groups. Planning opens the decoder and can read the whole input.

Each pass runs up to eight encoders. The default grouping limit is 64 MiB or
`maxDecodedBytes`, whichever is smaller. Each output counts at least four bytes
per pixel. An output above the grouping limit runs alone. Set `maxBatchBytes`
in the third argument to adjust grouping. Decoder state, encoder scratch space,
orientation storage and returned files can use additional memory.

### Limit JPEG working memory

Set `maxWorkingBytes` to reserve space for one JPEG thumbnail or a set of
JPEG variants. The limit covers buffers managed by one call. Process RSS can
be higher. Each concurrent call has its own budget.

```ts
import { createImageLibrary } from "purejsimage"
import { jpegCodec } from "purejsimage/codecs/jpeg"
import { explainImage } from "purejsimage/evidence"
import { encodeWithBudget, explainVariants, variants } from "purejsimage/variants"

const images = createImageLibrary([jpegCodec])
const photo = await images.open("upload.jpg")
const budget = { maxWorkingBytes: 64 * 1024 * 1024 }
const thumb = photo.resize({ width: 640 }).jpeg()
const plan = await explainImage(thumb, budget)
console.log(plan.workingMemory)
const bytes = await encodeWithBudget(thumb, budget)

const sizes = {
  small: { width: 320, format: "jpeg" },
  large: { width: 1280, format: "jpeg" },
} as const
const passes = await explainVariants(photo, sizes, budget)
const files = await variants(photo, sizes, budget)
```

The plan reports `requiredBytes`, `fits` and a list of `buffers` with the
outputs that use each one. It counts decoder storage, progressive coefficients,
orientation, filters, queued rows, encoder scratch space and collected bytes.
Matching outputs share resized rows. The planner can split a batch into passes
and reserves space for earlier results and cached filter tables. Execution
checks every pass before opening the first destination.

The planner reserves a conservative upper bound for encoded chunks and the
contiguous result. It can reject a request even if the actual compressed file
would be small. To stream, plan with `destination: "sink"` in `explainImage` and
pass `sink` to `encodeWithBudget`. For variants, put the sink on its request.
Caller-owned inputs, sink storage, JavaScript objects and runtime overhead
fall outside the limit. [Local measurements](benchmark/README.md#jpeg-working-memory)
show the difference between reservations and peak RSS.

Use the single-threaded reference JPEG codec with optional `autoOrient()`,
one resize and JPEG output. Orientation storage stays in memory. The budget
does not change quality, dimensions or pixels. Accelerators, embedded ICC
profiles, metadata preservation and other operations raise
`UNSUPPORTED_OPERATION` when their storage cannot be bounded. The decoder
requires 2 MiB for header inspection. A smaller budget or a pass that cannot
fit raises `LIMIT_EXCEEDED` during execution. Planning alone does not enforce
a budget on a later ordinary `toBuffer()` call.

### Row filters and watermarks

Use `blur({ sigma: 1 })` to soften an image, `grayscale()` for Rec. 709 gray bytes, or `modulate()` to adjust brightness, saturation, hue, and lightness.

`sharpen()` applies an unsharp mask after a downscale. `composite()` draws an encoded overlay, such
as a PNG logo, at a gravity position or pixel offset. Both work on streamed rows, so they do not
hold a full copy of the image:

```ts
import { readFile } from "node:fs/promises";

const watermark = await readFile("watermark.png");

await (await images.open("input.jpg"))
  .autoOrient()
  .resize({ width: 1200, withoutEnlargement: true })
  .sharpen({ sigma: 1 })
  .composite(watermark, { gravity: "southeast", opacity: 0.8 })
  .jpeg({ quality: 80 })
  .toFile("output.jpg");
```

Import `blendMode` from `purejsimage/rgba`. To darken a photo with a watermark,
use `.composite(watermark, { blend: blendMode('multiply') })`.
For a lighter result, use `screen`. Omit `blend` for ordinary source-over. Other choices are `overlay`,
`darken`, `lighten`, `color-dodge`, `color-burn`, `hard-light`, `soft-light`, `difference`
and `exclusion`. Use `add` for a sum capped at 255 per channel. These modes work with encoded images, raw overlays and text.
They blend overlapping colors in encoded byte space. Masks change alpha only.

### Warp an image

Import transforms from `purejsimage/geometry` in Node or a browser.
This Node example moves a mask one pixel right and leaves the new left edge black.

```ts
import { createImageLibrary } from 'purejsimage'
import { affine } from 'purejsimage/geometry'

const images = createImageLibrary([])
const mask = images.fromRaw(Uint8Array.of(10, 20, 30), { width: 3, height: 1, format: 'gray8' })
const shift = affine([1, 0, 0, 1], { dx: 1, interpolation: 'nearest' })
console.log([...(await mask.warp(shift).toRaw()).data]) // [0, 10, 20]
```

Use `.warp()` on still images with full-range `gray8`, `rgb8` or straight `rgba8` pixels.
Transforms keep the input format and canvas. Set `width` or `height` to change the canvas.
Integer coordinates mark pixel centers, starting at the top left. Content outside the canvas
is clipped. Bilinear sampling weights colors by alpha. Choose `nearest` for masks and labels.
The default background is transparent black on RGBA and black on gray or RGB.
Use `background: 'extend'` to repeat edge pixels, or give a `#rrggbb` or `#rrggbbaa` color.
On gray or RGB, translucent backgrounds are composited over black.

| Transform | Coordinates and options |
| --- | --- |
| `affine([a, b, c, d], { dx, dy })` | Map a source pixel to `(a*x + b*y + dx, c*x + d*y + dy)`. Translation defaults to zero. The matrix must be invertible. |
| `skew({ x: 12, y: 0 })` | Shear about the top-left pixel by angles in degrees, strictly between -90 and 90. Use `dx` or `dy` to reposition the result. |
| `fisheye({ strength: 0.6 })` | Magnify the center or pinch it with a negative strength. Range -0.5 to 1. Set `centerX`, `centerY` and `radius` in pixels. The default circle is centered and spans the shorter canvas dimension. Pixels outside it stay in place. |
| `displace(map, { x: 10, y: 0 })` | Shift by up to `x` and `y` pixels. Red and green control the two axes. Gray controls both. A value of 128 means no shift, 0 means full negative shift and 255 means full positive shift. |

Supply a displacement map with `width`, `height`, `format` and `data` (a `Uint8Array`).
Optional `stride` counts bytes per row. The transform copies up to 8 MiB of map samples
(one byte per gray pixel or two per RGB or RGBA pixel). A smaller map works too.
Nearest-neighbor sampling stretches the map to the output canvas.

Forward transforms that need at most 256 source rows and 8 MiB of row data stream directly.
For reverse traversal and wider windows, the transform stores a copy of the source padded to
32 × 32 tiles. It writes one band of 32 rows at a time and reads through a cache of at most
256 KiB. The output block holds up to 64 KiB or one wide row. The `maxMemoryBytes` option
limits the in-memory tile store per transform, separate from scratch space, maps and output.
The default is 64 MiB. Set it to zero to require external storage for tiled transforms.
Node uses memory unless you [enable temporary files](#memory-and-optional-temporary-storage).
Browsers cap the memory store at 64 MiB and try IndexedDB above the limit. External storage
can reduce process RSS and adds I/O. If neither backing store fits, the operation fails.
Use a streaming output sink to avoid collecting the result in memory.

### Clean up a scan or mask

Use `purejsimage/filters` in Node or a browser.
Save a scan with dark text on white paper as `scan.png`. This Node example removes
isolated specks, thickens dark strokes by one pixel and writes `clean.png`.
For a 16-bit scan, `to8Bit()` converts this copy to 8-bit values before filtering.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { dilate, median, threshold } from 'purejsimage/filters'

const images = createImageLibrary([pngCodec])
const scan = await images.open('scan.png')
await scan
  .to8Bit()
  .grayscale()
  .filter(median(3))
  .filter(threshold(128))
  .filter(dilate({ foreground: 'dark' }))
  .png()
  .toFile('clean.png')
```

Filters work on still images and animation frames with full-range
`gray8`, `rgb8` or straight `rgba8` pixels. They keep the input dimensions and format.
Each filter buffers at most 31 input rows plus an output block and row scratch space.
Larger windows cost more CPU time. Repeated edge pixels fill missing neighbors.

| Filter | Behavior |
| --- | --- |
| `median(size)` | Take the middle value per color channel. Use an odd side length from 1 to 31. The default is 3. |
| `dilate(options)`, `erode(options)` | Grow or shrink light foreground in a square radius of 1 to 15 pixels. The default radius is 1. Set `foreground: 'dark'` to reverse polarity or `channel: 'alpha'` to change only RGBA coverage. |
| `convolve({ width, height, kernel, scale, offset })` | Supply odd dimensions from 1 to 31 and a flat row-major array. Weights stay in the order given. Divide the weighted sum by `scale` (default `max(1, sum of weights)`), add `offset` (default 0), then round and clamp. |
| `threshold(128)` | Map rounded Rec. 709 luma at or above the cutoff to white and lower values to black. Pass `{ grayscale: false }` as the second argument to compare channels separately. |
| `sepia()`, `recomb(matrix)` | Tint RGB or RGBA pixels or mix channels using one matrix row per output channel. A 3 × 3 matrix keeps alpha. Both 4 × 4 and 4 × 5 matrices require RGBA and can change alpha. A fifth column adds an offset per channel, with 1 equal to 255. |

Color filters operate on encoded samples, including hidden RGB at zero alpha.
To mix alpha into a color or change it with a matrix, use
[`ensureAlpha()` and a four-row matrix](docs/migrate-from-imagescript.md#check-colors-and-edges).
See [filter migration notes](docs/jimp-parity.md#filters-in-0240)
for a custom kernel and opening and closing examples.

### Measure an image and choose a threshold

`purejsimage/statistics` measures a still image after the
operations you have applied. The helpers work in Node and browsers. This Node
example turns a scan into a black and white mask.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { threshold } from 'purejsimage/filters'
import { stats } from 'purejsimage/statistics'

const images = createImageLibrary([pngCodec])
const scan = (await images.open('scan.png')).grayscale()
const report = await stats(scan)
console.log(report.luma.mean, report.luma.histogram[255], report.otsuThreshold)
await scan.filter(threshold(report.otsuThreshold)).png().toFile('mask.png')
```

Use full-range `gray8`, `rgb8` or straight `rgba8` pixels. Measure before selecting
an encoder or requesting metadata preservation. Each call accepts an optional
`signal` for cancellation.

- `stats(image, { colors: 8 })` returns the dimensions, format, pixel count, opacity
  flag, channel statistics, luma statistics, entropy in bits, sharpness, Otsu cutoff,
  palette and dominant color. Each channel includes 256 histogram counts, the minimum
  and maximum with their first coordinates, sum, sum of squares, mean and sample
  standard deviation. Sharpness uses a four-neighbor Laplacian on rounded Rec. 709 luma.
- `histogram(image)` returns the dimensions, format, channel counts in storage order
  and luma counts. These counts include hidden RGB and any alpha channel.
- `palette(image, { colors: 4 })` returns up to four `{ r, g, b, count }` entries in
  decreasing order of frequency. Request 1 to 256 entries. The default is 8.
  Colors with the same high four bits in each channel share a bucket. Each entry
  gives its rounded mean color. Fully transparent pixels are skipped. Other pixels
  count equally.
- `dominantColor(image)` returns the first palette entry or `null` if none remain.
  Pass `minAlpha` to skip pixels below a byte value from 1 to 255. Set `ignoreBlack`
  or `ignoreWhite` to skip dark or light backgrounds when other colors are present.
  The default `threshold` of 60 excludes colors with all three channels below 60
  or above 195, respectively.
- `averageColor(image)` returns `{ r, g, b }` weighted by alpha. A fully transparent
  image gives black.
- `otsuThreshold(image)` returns the lowest cutoff that maximizes separation between
  dark and light pixels. A single luma value gives a fallback of 128.
  `const mask = await otsu(image)` applies that cutoff when you render the mask.
  Values at the cutoff become white.
- `const photo = await normalize(image, { lower: 1, upper: 99 })` stretches each
  color channel between the selected percentiles. Defaults are 0 and 100.
  Flat channels and alpha stay unchanged. Set `mode: 'luma'` to scale RGB together
  using the luma range. Values outside the byte range are clipped.

Import the helpers you need from `purejsimage/statistics`. Each measurement reads
the pipeline once. `stats` uses fixed tables and three rows of luma. The palette
table takes 128 KiB for RGB or RGBA and 512 bytes for gray. `normalize` and `otsu`
read once to measure, then run the source and earlier operations again on render.
Keep the source available and unchanged for both passes. This saves a full output
bitmap at the cost of repeating that work. Decoders and earlier operations still
have their own memory requirements.

### Adjust color and opacity

Use `adjust` from `purejsimage/filters` to combine several
changes in one row pass. This Node example lightens midtones, increases contrast
and reduces each color channel to eight levels.

```ts
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { adjust } from 'purejsimage/filters'

const images = createImageLibrary([pngCodec])
const photo = await images.open('photo.png')
const effect = adjust({ gamma: 1.3, contrast: 0.1, posterize: 8 })
await photo.filter(effect).png().toFile('poster.png')
```

`adjust` builds byte lookup tables in the order below. For a different order,
chain individual filters such as `.filter(invert()).filter(gamma(2))`.

| Filter | Behavior |
| --- | --- |
| `linear(gain, offset)` | Multiply by gain, add the offset (default 0), round and clamp. Supply a number or three RGB values for each option. Three values require RGB or RGBA. |
| `gamma(value)` | Raise each normalized color sample to the power of `1 / value`. The value must be positive and defaults to 2.2. Values above 1 lighten midtones. |
| `contrast(value)` | Use a value from -1 to 1. Zero preserves the original values. Positive values increase contrast around 127. |
| `invert()` | Replace each color byte with 255 minus its value. |
| `posterize(levels)` | Round to the nearest of 2 to 256 evenly spaced levels per color channel. |
| `opacity(factor)`, `fade(amount)`, `opaque()` | Multiply alpha by a factor from 0 to 1, multiply by one minus the fade amount, or set alpha to 255. These require RGBA. Use `opacity: 'opaque'` in `adjust` for full coverage. |

Import these helpers from `purejsimage/filters` and pass each row filter to `.filter()`.

| Helper | Behavior |
| --- | --- |
| `invertLightness()`, `invertValue()` | Invert HSL lightness or HSV value and keep alpha. |
| `recolor('navy')` | Replace RGB and keep input alpha. Supply a CSS color, a packed 0xRRGGBBAA number or matching raw pixels. The filter copies a raw color image once. |
| `colorToAlpha({ color: 'white' })` | Remove a color and its contribution to partially transparent edges in RGBA8. Omit the color to use the top-left pixel. |
| `tint('navy')` | Tint RGB or RGBA in Lab using an opaque CSS color. Taper the tint near black and white. |
| `vibrance(0.4)` | Adjust muted RGB colors from -1 to 1. Keep the alpha channel. |
| `orderedDither(4)` | Apply a 4 × 4 Bayer matrix with 2 to 256 levels per color channel. |
| `grain({ seed: 7, amount: 12 })`, `noise(options)` | Add uniform noise shared across colors for grain, or per channel for noise. The unsigned 32-bit seed defaults to 1 and the amplitude defaults to 16 byte levels. The sequence restarts on each frame. |
| `boolean(pixels, 'xor')` | Combine corresponding bytes, including alpha, with `'and'`, `'or'` or `'xor'` (`'eor'`). The filter copies the matching raw operand once. |

Two helpers take an image directly. `unflatten(photo)` makes pure white
transparent and preserves other alpha values. `bandbool(photo, 'or')`
combines channels into a single gray8 channel, including alpha in the calculation.

### Add text

`letterSpacing` adjusts glyph advances in pixels.
For an outline and offset shadow, add `stroke: { width: 1, color: '#ffffff' }`
and `shadow: { dx: 2, dy: 2, color: '#00000080' }` to the text options. The
stroke and shadow extend beyond the measured text box. Stroke widths are 1 to
16 pixels. Large effects can exceed the text work limit.

For BMFont assets, import `loadBitmapFont` from `purejsimage/text`. Pass the
XML or ASCII descriptor string and an array of decoded gray8 or RGBA8 pages
in page ID order. For example, `loadBitmapFont(descriptor, [page])` uses a
single page. The loader retains up to 16 MiB of gray or alpha coverage.
Choose the ink with `color`. Set `size` to the original font size for native
spacing. Binary descriptors, packed channels and multicolor glyphs are unsupported.

Load a TrueType (.ttf) or OpenType (.otf) font once and reuse it across images. Supply your own font as a
`Uint8Array` or `ArrayBuffer`. In a browser, use `await file.arrayBuffer()` or
the bytes from a fetch response.

```ts
import { readFile } from "node:fs/promises";
import { loadFont } from "purejsimage/text";

const font = loadFont(await readFile("caption.ttf"));
await (await images.open("input.jpg"))
  .resize({ width: 1200 })
  .text("Alpine tundra", { font, size: 48, color: "#ffffff", left: 24, top: 16 })
  .jpeg({ quality: 80 })
  .toFile("captioned.jpg");
```

`size` is the em size in pixels, up to 4,096. `left` and `top` position the line box. Each overrides
that axis of `gravity`, which defaults to `southeast`. Use `maxWidth` to wrap at spaces,
`align` for left, center or right alignment, and `lineHeight` to set the distance between
baselines in pixels. Long words can break between characters. The default color is black.
Use `#RRGGBB` or `#RRGGBBAA` with an optional `opacity` from 0 to 1.

For WOFF 1, use `await loadFontAsync(bytes)` from `purejsimage/text`. It also accepts
TTF and OTF. Compressed WOFF tables require `DecompressionStream` in Node or the browser.

Import `measureText` from `purejsimage/text` and
pass the same font and wrapping options you use to draw the label.

```ts
const layout = measureText("Alpine tundra", { font, size: 48, maxWidth: 240 })
console.log(layout.width, layout.height, layout.lineCount, layout.boxWidth)
```

The width measures the longest line. The box reserves 240 pixels for
alignment. A glyph can extend outside its line box.

Text runs in pipeline order on still images with 8-bit gray, RGB or straight-alpha RGBA rows. The renderer
clips the coverage mask to visible text. It places glyphs at quarter-pixel horizontal positions.

Use `fontStack([primary, fallback])` from `purejsimage/text`
to try up to 16 loaded fonts in order for each code point. The first font sets line
heights and the baseline. Kerning applies within one font. The stack has its own glyph cache.

All sizes and positions share a cache of up to 1,024 glyph masks and 2 MiB of pixels per font.
The input file and the expanded WOFF font must each fit within 32 MiB. A clipped mask can
use up to 16 MiB. A string can contain up to 16,384 UTF-16 code units.

The renderer reads simple and composite TrueType outlines, CFF 1 Type 2 outlines
(including CID-keyed fonts), and Unicode cmap formats 4 and 12. Missing
characters use glyph zero. Kerning supports horizontal `kern` format 0 and `GPOS` pair
formats 1 and 2 that adjust the first glyph's advance in the default Latin or DFLT language system.
Type 2 charstrings allow up to 48 operands on the stack, 10 nested subroutine calls and
65,536 outline points per glyph. Accented `endchar` glyphs can use an ISOAdobe or
custom name-keyed charset.
Complex shaping, bidirectional layout, hinting, phantom-point attachments, color glyphs,
font collections, CFF2 and WOFF2 are unsupported.

### Convert raw RGBA bytes to PNG

Pass a typed array to `fromRaw()` with its dimensions and pixel format.
Use `toRaw()` on a still image or a selected frame to collect tightly packed
pixels without a file encoder.

```ts
import { createImageLibrary } from "purejsimage"
import { pngCodec } from "purejsimage/codecs/png"

const images = createImageLibrary([pngCodec])
const icon = images.fromRaw(Uint8Array.of(255, 100, 70, 255, 82, 58, 158, 255), {
  width: 2, height: 1, format: "rgba8",
})
const pixels = await icon.toRaw()
const png = await icon.png().toBuffer()
```

The default is a copy. Set `ownership: "borrow"` to read a stable input view
directly. Specify `stride` in bytes for padded rows. Raw gray, RGB and RGBA
accept 8-bit, 16-bit and float32 samples. Use `toRaw({ format: "rgba8" })`
to request display bytes from integer samples. Float input needs an explicit
range in `convertPixelFormat()`. Resize before collecting to limit output memory.

In a browser, use `images.fromCanvas(canvas)` or `images.fromImageData(data)`
with the browser entry. Draw the result with
`ctx.putImageData(await image.toImageData(), 0, 0)`.
[Try the Canvas demo and pixel recipes](https://purejsimage.com/raw-pixels/).

### Convert a static SVG icon to PNG

Use the separate helper for SVG strings. Register
the PNG codec in `images` and pass the rendered pixels to `fromRaw()`.

```ts
import { rasterizeSvg } from 'purejsimage/svg'

const icon = rasterizeSvg(
  '<svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#473fc4"/></svg>',
)
const png = await images.fromRaw(icon.data, { ...icon, ownership: 'borrow' }).png().toBuffer()
```

Set one of `width`, `height` or `scale` to render
directly at the size you need. For example, `rasterizeSvg(source, { width: 128 })`
allocates a 128-pixel-wide canvas and calculates the height from the aspect ratio.

Draw rectangles with optional rounded corners,
circles, ellipses, lines, polylines, polygons and paths. Paths accept
`M L H V C S Q T A Z` or their lowercase forms. Set `fill-rule="evenodd"`
to cut holes regardless of contour direction. Under uniform scaling, strokes
support dashes, offsets, butt, round or square caps and miter, round or bevel joins.

Use local `linearGradient` and `radialGradient` paints under positive axis-aligned
scaling. A radial focus must lie inside its circle. For horizontal text, supply
a solid fill and a `font` from [`loadFont()`](#add-text) or `fontStack()`.
Text accepts translation and uniform positive scaling.

Use inline styles or a local stylesheet, `use` with local shapes or symbols,
nested group clips, alpha or luminance masks and simple blur, offset or shadow
filters. See the [SVG example and limits](docs/migrate-from-imagescript.md#render-a-static-svg)
for supported selectors and coordinates. Scripts and external resources are
unsupported. Input is limited to 1 MiB and output to 16,777,216 pixels and
65,536 pixels per side. The helper allocates a full RGBA8 canvas. Group effects,
masks and filters can need extra full-size layers, limited to 64 MiB in total.

### In a browser

Import the core from `purejsimage/browser`. Use `File`, `Blob`, `ArrayBuffer`, `Uint8Array` or an
explicit `ImageSource` as input. A browser cannot open a local path string or call `toFile()`;
return a `Blob` or bytes instead. This example uses the prebuilt JPEG, PNG, WebP and AVIF group:

```ts
import { createImageLibrary } from "purejsimage/browser";
import { allWebCodecs } from "purejsimage/codecs/web";

const webImages = createImageLibrary(allWebCodecs);

export async function resizeUpload(file: File): Promise<Blob> {
  const image = await webImages.open(file);
  return image.autoOrient().resize({ width: 1200, withoutEnlargement: true }).png().toBlob();
}
```

Use [a dedicated Web Worker](docs/browser-support.md#run-a-thumbnail-in-a-web-worker)
for crop, resize and encode jobs. The optional `purejsimage/worker` entry
supports transferable buffers, progress and cancellation. The
[image demo](https://purejsimage.com/demo/) uses the same public pipeline.
A browser worker can also [orient a phone photo and enforce an upload
limit in the worker](docs/browser-support.md#compress-a-photo-before-upload).
Set `maxQueuedBytes` on the client to cap the combined input size of waiting
jobs before copying or transferring buffers. The active job has its own
`maxInputBytes` limit. In the worker, `serveImageWorker(library, { maxCacheBytes: 0 })`
disables the resized pixel cache during a quality search.

TIFF remains an explicit `purejsimage/codecs/tiff` import because including it would substantially
increase the web-focused bundle. Use `purejsimage/codecs/all` when you need every stable codec. See the [API reference](https://purejsimage.com/api/) for
inputs, outputs and limits, and the [native precision guide](docs/native-precision.md) for supported
high-depth transforms, color handling and explicit sample conversion.

### Parallel PNG compression

Pass `threads` to `open()` to let Node compress PNG scanlines on its shared libuv thread pool.

```ts
const image = await images.open(input, { threads: 4 });
const bytes = await image.png({ compressionLevel: 6 }).toBuffer();
```

The default is one thread. Pass a positive safe integer to request more. Node uses at most four
jobs per image, capped by the available CPUs and the configured libuv pool size. Each job can
hold 384 KiB of filtered input and a 32 KiB dictionary. Allow roughly 1.5 MiB per job for these buffers, zlib
state and temporary copies of compressed output. The encoder can reuse another 384 KiB for
filtering scanlines. The output sink uses memory separately.

Parallel compression uses more CPU at once and can change the file size. The pixels stay identical.
Images with at most 384 KiB of filtered scanlines, single-threaded runtimes and browsers with
CompressionStream use the sequential compressor and produce the default bytes. CompressionStream
does not expose a preset dictionary or a sync flush for joining chunks.
[CompressionStream interface](https://compression.spec.whatwg.org/#compressionstream).

### Recover a PNG with a missing palette entry or extra scanline data

Register `createPngCodec({ invalidPaletteIndex: 'opaque-black' })`
from `purejsimage/codecs/png` in place of `pngCodec`. PNG and APNG pixels
that reference a missing palette entry then decode as opaque black.
The default codec and `open(input, { tolerantDecoding: false })` reject
those pixels. The option does not repair a malformed palette or extra rows.

If a known producer adds bytes after the last declared row, set
`maxExtraInflatedBytes` on `createPngCodec()` separately. The default is zero.
Choose an allowance from 0 to 65,536 bytes per raster. The decoder still
checks the stream checksum and counts the extra bytes toward `maxDecodedBytes`.
Strict decoding disables both recovery options.

### Limit WebP decoder tables

In 0.22.0, `open(input, { limits: { maxWebpHuffmanBytes: 2 * 1024 * 1024 } })`
sets a 2 MiB allowance for Huffman groups and tables per frame. The default
is 8 MiB. This applies to lossless WebP and compressed alpha. Exceeding it
raises `LIMIT_EXCEEDED`. Set pixel and input limits separately. See the
[local Worker tests](examples/worker-upgrade/) for both formats.

### Choose AVIF precision and color

Register `avifCodec` from
`purejsimage/codecs/avif` and use `image.avif({ lossless: 'rgb' })` for
logos, text or graphics. It stores 4:4:4 color and keeps alpha and RGB
under transparent pixels at the chosen precision. The default is 8 bits.
Set `bitDepth: 10` or `bitDepth: 12` for higher precision. Omit `quality`,
`effort`, `alpha` and `background` in this mode.
The older `lossless: true` preserves the converted 4:2:0 planes, so RGB can
change. See the [AVIF limits](docs/codecs/avif-codec-support.md#encode)
and the [watermark example](examples/migrations/imagescript.ts).

For lossy stills, `image.avif({ quality: 85, chromaSubsampling: '444' })`
keeps full color resolution. Use `tileSize: 512` to write a grid. For an
[AVIF animation](https://purejsimage.com/docs/api/avif/), open a supported
sequence with `animated: true`. Frames are independent unless you set
`keyFrameInterval` above 1.

### Indexed PNG output

When 8-bit RGB or RGBA output has 256 or fewer colors, `png()` also compresses an indexed version
and writes whichever file is smaller. The pixels are the same.

- On the benchmark logo crop, GIF frame, palette BMP and palette TIFF inputs, the indexed files
  were 36% to 73% smaller.
- The encoder holds compressed output in memory until the image needs a 257th color or ends.
  Photos usually pass 256 colors in the first rows.
- Grayscale and 16-bit output keep their own color types.
- Pass `palette: false` to always write grayscale, RGB or RGBA.

### Compare PNG filters or reduce colors

```ts
const lossless = await image.png({ optimize: true }).toBuffer();
const indexed = await image.png({ quantize: { colors: 128, dither: 0.5 } }).toBuffer();
```

For still PNG, `optimize: true` compares the ordinary output with unfiltered
and Paeth-filtered versions and keeps the smallest complete file. It spends
extra CPU and stages up to 16 MiB per candidate in addition to normal encoder
storage. If the ordinary file crosses that limit it streams that version.
Level 0 skips the comparison.

`quantize` opts into **lossy** indexed PNG or APNG. It accepts 8-bit grayscale,
RGB or RGBA. Choose 2 to 256 colors (default 256) and a Floyd-Steinberg
`dither` strength from 0 to 1 (default 0). Dithering can soften color bands
and increase file size. Partial alpha can change and fully transparent pixels
share one entry. Omit `optimize` and `palette: false`. Preserving a grayscale
ICC profile with indexed output is unsupported.

The quantizer holds all input samples to build one palette for the whole
image or animation. Set `quantize.maxWorkingBytes` to change the 64 MiB default.
It counts sample bytes, frame delays, 4 MiB for palette work, up to 32 index
rows, two optional error rows and an index canvas for animation. The sample
bytes must also fit `maxDecodedBytes`. A request over budget fails with
`LIMIT_EXCEEDED` before writing. Allow extra memory for decoding, compression,
the output, JavaScript objects and runtime overhead.

### Crop a JPEG without recompressing pixels

```ts
const cropped = await (await images.open(input))
  .autoOrient()
  .crop({ x: 16, y: 32, width: 320, height: 240 })
  .keepExif()
  .jpeg({ preserveCoefficients: true })
  .toBuffer();
```

The crop origin must fall on the JPEG block grid after any earlier turns or flips.
For 4:2:0 images, both coordinates must be multiples of 16. The right and bottom
edges can end between blocks. This path holds the source coefficients in memory.
It supports 8-bit grayscale and common YCbCr JPEGs. Omit quality and resize settings.
A partial edge block can retain data outside the visible crop. For redaction, use
a regular pixel crop and re-encode the result without preserved metadata.

### Control lossy WebP size and memory

Use `image.webp({ quality: 80, effort: 6 })` to spend more time checking
prediction modes. It also adjusts quantization and filtering. File size and
decoded colors can change. Alpha stays exact. Omit `effort` for the usual
lossy encoder. You can combine either setting with `lowMemory`.
See [file sizes at matched visual quality](benchmark/ordinary/README.md#webp-quality).

`image.webp({ quality: 80, lowMemory: true })` keeps up to 144 rows of luma and
72 rows of each chroma plane. It samples the first band to choose encoder settings,
so pixels and file size can differ from the default. Compressed output and the
alpha channel of nonopaque images can still grow with image size.

### Animated PNG, GIF and WebP

Add `limits: { maxAnimationPixels: 100_000_000 }`
beside `animated: true` to limit the total source pixels processed.
A 1000 × 1000 canvas with 100 frames fits exactly. Small updates still
count as full frames, even if you resize the output. A stored loop count adds
no frames. Keep `maxPixels`, `maxFrames` and `maxDecodedBytes` for separate
limits on frame size, count and memory.

For timed HEIC, `maxFrames` limits both the encoded
samples, including hidden references, and the playback frames. A partial final
repeat can expand playback beyond the sample count. `maxAnimationPixels` uses
the larger count before you select a range. Reconstructing references can
also hit this limit when frames appear out of decode order or you select a
single dependent HEIC frame.

```ts
const sticker = await (await images.open(input, { animated: true }))
  .resize({ width: 320 })
  .gif()
  .toBuffer();

const favicon = await (await images.open(logo)).ico({ sizes: [16, 32, 48] }).toBuffer();
```

- For APNG input, `open(input)` returns the default PNG image. It can be a separate preview.
  Use `{ frame: 0 }` for the first animation frame or `{ frame: n }` for a later one.
  Use `{ animated: true }` with `png()`, `gif()` or `webp()` to convert the whole animation.
  The decoder keeps one RGBA canvas and a buffer for the largest region it must restore.
  GIF stores delays in 10 ms steps and WebP stores milliseconds.
- Use `png()` with `animated: true` to write APNG with frame delays and play counts.
  The first frame becomes the default image. The encoder keeps one canvas and writes only
  the changed rectangle on later frames, including pixels that become transparent.
- `open(input, { animated: true })` decodes every frame of an animated GIF. Crop, resize,
  rotate, flip and flop run on each frame, and `gif()` writes the frames with their delays and
  loop count. `{ frame: n }` decodes one composited frame instead.
- Images with 256 or fewer colors keep their exact colors. Other images get a Wu palette refined
  with k-means, and Floyd-Steinberg dithering that fades out on edges and texture. Pass
  `dither: 0` to turn dithering off.
- GIF transparency is one bit: alpha below 128 becomes transparent.
- Each animated GIF frame stores only the rectangle that changed. Unchanged pixels inside it are
  written as transparent.
- Decoding keeps the compressed file and one RGBA canvas. Encoding keeps the current frame, the
  previous frame and the canvas a viewer would show.
- `openGifAnimation()` and `encodeGifAnimation()` from `purejsimage/codecs/gif` read and write
  frames directly.
- Animated WebP works the same way: `open(input, { animated: true })` decodes every frame, and
  `webp()` writes an animated WebP with lossy or lossless frames, each covering the rectangle that
  changed. WebP and APNG count the first play. GIF counts repeats after the first play.
  All three use zero for infinite playback. When a source exceeds WebP’s limit of 65,535 plays,
  set `webp({ loop })` to a supported count. `openWebpAnimation()` and
  `encodeWebpAnimation()` from `purejsimage/codecs/webp` read and write frames directly. Animated
  WebP output is held in memory until the last frame, because the file starts with its size.
- `ico()` writes one entry per size, up to 256. Sizes below 256 are 32-bit BMP entries for older
  readers, and 256 is a PNG entry.

### Edit a range of animation frames

Apply row filters, overlays and text to each
selected frame of an 8-bit APNG, GIF, animated WebP or supported HEIC sequence.
This example takes frames 2 through 5, applies a gradient bar and sets the
delay to 100 ms.

```ts
import { createImageLibrary } from 'purejsimage'
import { gifCodec } from 'purejsimage/codecs/gif'
import { webpCodec } from 'purejsimage/codecs/webp'
import { linearGradient, rectangle } from 'purejsimage/drawing'
import { vibrance } from 'purejsimage/filters'

const images = createImageLibrary([gifCodec, webpCodec])
const clip = await images.open('clip.gif', {
  animated: true, frameRange: { start: 2, count: 4 }, delayMs: 100,
})
const paint = linearGradient({ x: 0, y: 0 }, { x: 320, y: 0 }, [
  { offset: 0, color: 'navy' }, { offset: 1, color: 'cyan' },
])
await clip.resize({ width: 320, kernel: 'cubic' })
  .filter(vibrance(0.25))
  .composite(rectangle({ x: 0, y: 0, width: 320, height: 6 }, paint))
  .webp({ lossless: true }).toFile('excerpt.webp')
```

Frame numbering starts at zero. Omit `count` to continue through the final
frame. Omit `delayMs` to retain timing. Set it to one integer from 0 to 655,350
for the whole clip or an array with one such value per selected frame. GIF
rounds to 10 ms steps. An explicit range or delay treats a still PNG or HEIC
photo as one frame, subject to `maxAnimationPixels`. With only `animated: true`,
these photos keep their usual still output. Earlier frames may
need decoding to reconstruct the selected canvas. Source limits still apply
to the entire animation. Use `frame` alone for a still output.

Filters run one frame at a time. A render reuses up to 8 MiB of clipped
encoded overlays, also capped by `maxDecodedBytes`. Larger overlays are decoded
again. The decoder and encoder still need their own frame storage. Warps, LUTs,
pixel format conversions and metadata preservation require a still image.

### Assemble an APNG from pixels

The APNG encoder accepts a sync or async iterable of full RGBA8 frames.
For example, use two same-size Canvas `ImageData` snapshots.

```ts
import { encodePngAnimation } from 'purejsimage/apng'

const frames = [
  { data: first.data, durationMs: 250 },
  { data: second.data, durationMs: 750 },
]
const animation = encodePngAnimation(frames, {
  width: first.width, height: first.height, frameCount: frames.length, loop: 1,
})
for await (const chunk of animation) await sink.write(chunk)
await sink.close()
```

Supply tightly packed `Uint8Array` or `Uint8ClampedArray` pixels. The encoder
retains one canvas and queues compressed chunks for the current frame.
`loop: 1` plays once. Zero, the default, repeats forever. The frame count
must be exact. Discard partial output if encoding fails or you cancel it.

### Memory and optional temporary storage

Node orientation and rotation use lazy chunked memory by default. They do not open temporary files.
This default is portable and was 20–28% faster than file storage across the measured orientation
and arbitrary-rotation cases.

Applications can opt into temporary files when reducing Node process RSS matters more than runtime
or filesystem portability:

```ts
const images = createImageLibrary([jpegCodec, pngCodec], { temporaryFiles: true });
```

The opt-in path stores about one padded decoded frame under `os.tmpdir()`. In the measured
4000x3000 RGBA orientation case, file storage reduced peak process RSS from 147.69 MiB to 90.90 MiB
and increased median runtime from 654.72 ms to 820.48 ms. A `tmpfs` still consumes host memory even
though its pages are outside process RSS. PureJsImage probes file creation, writing, reading, and
truncation before consuming image rows. Failed setup or later file writes, including `ENOSPC`, move
the spool to chunked memory and preserve output. For `.warp()`, this fallback must fit
`maxMemoryBytes`. An error that prevents recovery of bytes already
written to the file is reported as a structured `ImageError`.

## Gain-map HDR images

Use the separate `purejsimage/hdr` entry for Ultra HDR and ISO 21496-1 gain-map JPEG or AVIF
workflows. Ordinary JPEG decode continues to return the SDR primary.

```ts
import { openGainMapImage } from "purejsimage/hdr";

const image = await openGainMapImage(input);
try {
  for await (const block of image.render({ displayBoost: 4 })) {
    consumeLinearHdrBlock(block);
  }

  const output = await image
    .crop({ x: 100, y: 50, width: 1200, height: 800 })
    .resize({ width: 600, height: 400, kernel: "lanczos3" })
    .jpeg({ metadataMode: "dual", baseQuality: 90, gainMapQuality: 92 });
} finally {
  image.close();
}
```

The renderer returns independently owned linear `rgbf32` or `rgbaf32` row blocks and preserves
values above SDR white. Transformed rendering keeps the decoded and transformed 8-bit component
rasters inside one shared memory limit chosen by the caller. It does not allocate a complete
adapted Float32 image. JPEG gain-map input is limited to an SDR primary. Re-encoded JPEG primaries
carry PureJsImage's deterministic sRGB ICC profile. The AVIF writer keeps one or three gain
channels and straight alpha on 8-bit SDR or HDR bases with matching sRGB or Display P3 primaries.
See the [gain-map HDR guide](docs/hdr-surgery.md) and the local
[HDR Surgery browser workbench](https://purejsimage.com/hdr-surgery/).

## JPEG XL

Try the [JPEG XL encoder and decoder hub](https://purejsimage.com/jpeg-xl/),
[converter](https://purejsimage.com/jpeg-xl/convert/) or
[exact JPEG round-trip tool](https://purejsimage.com/jpeg-xl/jpeg-recompression/).
Static lossy encoding is Stable for the documented integer subset; lossless remains the default.
At effort 7 and 9, opaque 8-bit sRGB photos use transform, quantization and loop-filter decisions
ported from libjxl, and `distance` follows libjxl's scale. Input without a color tag, such as most
JPEG photos, is encoded as sRGB. With `keepIcc()`, lossless output keeps the source ICC profile
and lossy output writes its equal JPEG XL color description.
[Lossy animation](https://purejsimage.com/jpeg-xl/animation/) remains Experimental.

For stills with an HDR gain map, `jpegxl()` keeps a compatible map through
resizes, crops, quarter turns, flips and automatic orientation. Use
`jpegxl({ gainMap: false })` to strip it. The `purejsimage/jpegxl` entry
also exports `readJpegXlGainMap()`, `embedJpegXlGainMap()` and
`renderJpegXlGainMap()`.

For large stills, `images.open(input, { threads: 3 })` can use extra workers
for decoding or effort-1 encoding. Each extra lossless encoder worker can
use 128 MiB plus its heap. Browsers need a same-origin module worker.
See the [worker limits](docs/codecs/jpegxl-codec-support.md) before raising
the default of one thread.

For a JPEG photo, pick the call by what you need. Sizes are for a 4.6 MB, 12-megapixel JPEG on
Node.js 22:

| Goal | Call | Output | Time |
| --- | --- | ---: | ---: |
| Exact copy of the JPEG that can be restored byte for byte | `transcodeJpegToJpegXl(bytes)` from `purejsimage/jpegxl` | 4.0 MB | 2 s |
| Smallest lossy file | `.jpegxl({ mode: 'lossy', effort: 7, distance: 1 })` | 2.8 MB | 25 s |
| Faster lossy file | `.jpegxl({ mode: 'lossy', distance: 1 })` (effort 3) | 3.5 MB | 6 s |
| Exact pixels, such as artwork or screenshots | `.jpegxl()` (lossless default) | 14 MB | 29 s |

Exact transcode needs, among other checks, Exif orientation 1 and either no ICC profile or the
checked sRGB profile. JPEGs that fail a check get `UNSUPPORTED_OPERATION`; encode those with
`.jpegxl()` instead.

Pixel-lossless encoding preserves supported sample values. Exact JPEG recompression preserves the
eligible original JPEG bytes, including reconstruction data. Native sample preservation is
separate from a resized or display-mapped export. Explore those differences in the
[native inspector](https://purejsimage.com/jpeg-xl/native/) and the
[progressive/region explorer](https://purejsimage.com/jpeg-xl/progressive/).

The [JavaScript comparison](https://purejsimage.com/jpeg-xl/comparison/) reports measured quality,
size, speed and API boundaries for PureJsImage, jSquash, jxl-oxide-wasm and wasm-vips. It retains
failures and incomplete comparisons, along with each library’s strengths.
The tools use the repository build, which can be ahead of npm; the comparison names its tested
revision. See the [API and precision guide](docs/jpeg-xl.md) and
[comparison methods and results](benchmark/jpegxl/comparison/REPORT.md).

## Viewing large images

The [whole-slide viewer](https://purejsimage.com/wsi/) can fetch just the tiles you zoom in on.
In this session it read 11.4 MiB from a 1.98 GiB pathology slide.

<p align="center">
  <a href="https://purejsimage.com/wsi/">
    <img src="docs-astro/public/assets/readme/whole-slide-viewer.jpg" alt="Whole-slide viewer showing a 131,472 × 51,113 pathology slide from a 1.98 GiB Aperio SVS file after fetching 11.4 MiB, 0.562% of the source, for the displayed viewport" width="100%">
  </a>
</p>

[Raster X-Ray](https://purejsimage.com/xray/) connects an output block or tile to its recorded
reads and file ranges. Use it to see which parts of a large source an operation reads.

[Whole-slide demo](https://purejsimage.com/wsi/) · [OME-Zarr demo](https://purejsimage.com/ome-zarr/) ·
[How Raster X-Ray tracks reads](docs/execution-evidence.md) · [Tile memory model](docs/contracts/tile-memory-model.md)

## Scientific datasets

**Scientific measurements (unreleased).** [Measure a Raman ratio](https://purejsimage.com/scientific/raman/),
[verify the saved result](https://purejsimage.com/scientific/reproducibility/) or
[convert a Leica LIF stack to OME-Zarr](https://purejsimage.com/scientific/ome-zarr-writing/).
The [measurement guide](https://purejsimage.com/scientific/measurements/) and
[offline examples](docs/measurement-jobs.md) use the [CLI from a local tarball](https://purejsimage.com/cli/).
These APIs are unavailable in npm 0.27.0.

**Astronomy processing.** [Stack seven TESS exposures](docs/astronomy-stack.md#stack-seven-tess-exposures),
[measure a star](docs/astronomy.md#measure-a-star) or [open your own FITS cube](https://purejsimage.com/astronomy/cube/).
Install `purejsimage` and import `purejsimage/scientific/astronomy` to
[extract a spectrum and write a FITS channel](docs/astronomy.md#use-the-astronomy-module-in-a-separate-project).
See the [validation and performance report](benchmark/astronomy/README.md).

If you measured scaled Float64 FITS images with 0.22.0, repeat the measurements
from the original files. Version 0.23.0 applies `BSCALE` and `BZERO` to those samples.

[Explore Hubble images](https://purejsimage.com/astronomy/) or
[plot a planet transit](https://purejsimage.com/astronomy/tess/) from a real TESS table.
The [astronomy guide](https://purejsimage.com/scientific/astronomy/) covers compressed FITS,
writing numeric FITS images, ASDF arrays, XISF and labeled Zarr sky cubes.
For the repository example, use Node.js 26 with a source checkout. Run `npm ci`, `npm run build`, then
`node benchmark/astronomy/example.ts` to export a [Whirlpool Galaxy cutout](benchmark/astronomy/example.ts)
as both a numeric FITS image and a color PNG.

[Scientific format table](#scientific-readers) ·
[Scientific explorer](https://purejsimage.com/scientific/) ·
[4D-STEM explorer](https://purejsimage.com/4d-stem/) ·
[PureJsImage Lab for electron microscopy](https://lab.purejsimage.com/)

Scientific readers preserve labeled axes, calibration, native sample types, and the ability to read
only the parts you need. Numeric data becomes display pixels only when an application explicitly
chooses a range, palette, slice, or projection.

```ts
import { FileSource } from "purejsimage";
import { createScientificLibrary } from "purejsimage/scientific";
import { omeTiffReader } from "purejsimage/scientific/readers/ome-tiff";

const science = createScientificLibrary({ readers: [omeTiffReader] });
const document = await science.open({
  primary: {
    id: "input",
    name: "input.ome.tif",
    source: await FileSource.open("input.ome.tif"),
  },
});
try {
  const first = document.datasets[0];
  if (!first) throw new Error("No scientific dataset found");
  const dataset = await document.openDataset(first.id);
  console.log(dataset.descriptor.axes); // Choose axes before reading a plane or region.
} finally {
  await document.close?.();
}
```

In a browser, keep the same scientific library and reader imports. Replace the Node `FileSource`
with a `BlobSource` from `purejsimage/browser`, or use the file/companion helpers in
`purejsimage/scientific/browser`. Files with sidecars need those companion resources too.
See the [browser resource guide](docs/scientific-reader-registry.md).

Direct-range readers can request only the source spans needed for metadata, a native-precision
region, a spectrum, a volume plane, or a whole-slide tile. This includes workflows across DM3 and
DM4, TIA SER and EMI, NCEM and Velox EMD, NIfTI, NRRD, MRC, OME-TIFF, Aperio SVS, AFM and surface
metrology, and 4D-STEM data.

The [4D-STEM explorer](docs/four-d-stem-explorer.md#experimental-parallax-phase-preview)
has an experimental offline phase preview for calibrated defocused scans. It uses the
shift-and-deposit and Fourier phase-flip method from Küçükoğlu et al. (2026),
[*Streaming Parallax Imaging and Direct Ptychography for Tuning Defocused, Large-Step 4D-STEM Scans*](https://arxiv.org/abs/2612.22062).

[Scientific format reference →](https://purejsimage.com/scientific-formats/) ·
[Scientific API reference →](https://purejsimage.com/api/#scientific) ·
[Scientific application guide →](docs/application-platform.md) ·
[Scientific corpus results →](docs/scientific-corpus-expansion.md) ·
[OME-Zarr reader and validation policy →](docs/scientific-ome-zarr.md) ·
[OME-Zarr compatibility results →](docs/generated/ome-zarr-compatibility.md) ·
[Reading numeric tiles →](docs/scientific-numeric-tiles.md) ·
[Bounded raster analysis →](docs/bounded-raster-analysis.md)

<!-- package-metrics:scientific-readers:start -->
<!-- Generated by scripts/render-package-metrics.ts. Do not edit this block. -->
<a id="scientific-reader-package-surface"></a>

### Scientific readers

Import the **135 scientific readers** from `purejsimage/scientific/readers/*`. The [format table](#supported-formats) lists them by field.

Find imports and supported variants in the [scientific format reference](https://purejsimage.com/scientific-formats/), the [API reference](https://purejsimage.com/api/#scientific), and the machine-readable [capability manifest](capabilities/manifest.json).

The browser explorer includes sample files for Gwyddion Simple Field (`purejsimage/scientific/readers/gsf`), ENVI (`purejsimage/scientific/readers/envi`), FITS (`purejsimage/scientific/readers/fits`), MRC/CCP4 (`purejsimage/scientific/readers/mrc`), CBF/imgCIF (`purejsimage/scientific/readers/cbf`). For other files, its generic tab uses the filename and media type to select likely readers, then checks a limited number of bytes to confirm the format. You can also select a reader yourself.
<!-- package-metrics:scientific-readers:end -->

## Geographic rasters

Use `purejsimage/geo` with explicit readers from `purejsimage/geo/readers` when coordinates and
spatial reference are part of the operation. Displaying a TIFF through the ordinary pipeline does
not by itself apply its georeferencing or reproject it.

Ordinary GeoTIFFs opened through `tiffReader` expose a typed
`dataset.descriptor.spatialReference` with CRS identity/citation, pixel-to-model affine, inverse
when invertible, model bounds, pixel interpretation, nodata, and GeoTIFF source metadata.
`readPlane()` regions remain raster pixel coordinates.

For Cloud Optimized GeoTIFF workflows, `inspectCog()` reports container, IFD/SubIFD, tile,
overview, compression, and sample layout plus likely structural issues. The checked
[COG compatibility matrix](docs/tiff-cog-compatibility.md) distinguishes display-only compression
from native scientific-raster support and includes the simulated-range viewport benchmark.

GeoTIFF and GeoZarr are also available as lazy `GeoRasterDataset` readers under
`purejsimage/geo/readers`. The GeoZarr reader supports v2 and v3 metadata, regular chunks, supported
v3 shards, multiscales, HTTP stores, local directories, and ZIP stores without adding another Zarr
decoder. Band, time, vertical, ensemble, and custom dimensions remain selectable axes.
World-file TIFF, JPEG, and PNG images, georeferenced ENVI, Esri ASCII Grid, and SRTM HGT use the same
geo API, with region-read support that depends on the format.
Classic NetCDF CDF-1, CDF-2 and CDF-5 files with regular rectilinear CF coordinates are available through
`purejsimage/geo/readers/netcdf`. Its `pixelSpace` also handles irregular coordinate vectors
and named x and y indices. Use `purejsimage/geo/readers/netcdf4` for NetCDF-4 root grids
with regular dimension scales. Both readers preserve stored values. On supported
[curvilinear grids](docs/netcdf-cf.md#curvilinear-grids), read longitude and latitude
planes alongside the data.

For satellite images, [find a scene with STAC](docs/satellite-archives.md) or
[select a cloud array](docs/geozarr-reader.md#selecting-cloud-arrays).
The [optical imagery guide](docs/geo-optical.md) shows how to calculate NDVI,
screen for clouds and read surface temperatures from selected windows.

[Geographic format table](#geographic-raster-compatibility) ·
[Geo raster architecture →](docs/geo-architecture.md) ·
[GeoZarr reader →](docs/geozarr-reader.md) ·
[Contained geo formats →](docs/geo-contained-formats.md) ·
[Terrain grids →](docs/geo-terrain-grids.md) ·
[NetCDF and CF grids →](docs/netcdf-cf.md)

<!-- geo-capabilities:readme:start -->
<!-- Generated from capabilities/geo-manifest.json. Do not edit directly. -->
### Geographic raster compatibility

| Format | Local | Remote | Region | Multiscale | Reprojection |
| --- | --- | --- | --- | --- | --- |
| GeoTIFF | Yes | Yes | Yes | Yes | Yes |
| COG behavior | Yes | Yes | Yes | Yes | Yes |
| GeoZarr | Yes | Yes | Yes | Yes | Yes |
| Image plus world file | Yes | Yes | Limited | No | Yes |
| ENVI | Yes | Limited | Yes | No | Yes |
| Esri ASCII Grid | Yes | Limited | Limited | No | Limited |
| SRTM HGT | Yes | Limited | Yes | No | Yes |
| Classic NetCDF / CF | Yes | Yes | Yes | No | Limited |
| NetCDF-4 / CF | Yes | Limited | Yes | No | No |
| Golden Software Surfer | Yes | Limited | Yes | No | No |
| GRASS ASCII Grid | Yes | Limited | Yes | No | No |
| GXF | Yes | Limited | Yes | No | No |
| ISG geoid grid | Yes | Limited | Yes | No | No |
| Leveller | Yes | Limited | Yes | No | No |
| Terragen | Yes | Limited | Yes | No | No |
| Japanese DEM | Yes | Limited | Yes | No | Limited |
| NRCan BYN | Yes | Limited | Yes | No | No |
| NOAA GTX | Yes | Limited | Yes | No | No |
| NTv2 | Yes | Limited | Yes | No | No |
| Raster Matrix Format | Yes | Limited | Yes | No | No |
| ERDAS IMAGINE | Yes | Limited | Yes | No | No |
| Bathymetric Attributed Grid | Yes | Limited | Yes | No | No |
| National Imagery Transmission Format | Yes | Limited | Yes | No | No |
| PCIDSK | Yes | Limited | Yes | No | No |
| BSB | Yes | Limited | Yes | No | No |
| EHdr | Yes | Yes | Yes | No | No |
| ER Mapper | Yes | Yes | Yes | No | No |
| ERDAS LAN | Yes | Yes | Yes | No | No |
| PCRaster | Yes | Yes | Yes | No | No |
| FARSITE LCP | Yes | Yes | Yes | No | No |
| Northwood GRC | Yes | Limited | Yes | No | No |
| Northwood GRD | Yes | Yes | Yes | No | No |
| Vaisala IRIS CAPPI | Yes | Limited | Yes | No | No |
| USGS DEM | Yes | Limited | Yes | No | No |
| DTED Level 0 | Yes | Limited | Yes | No | Limited |
| Sentinel-2 Level-2A SAFE | Limited | Limited | Limited | No | Limited |
| Landsat Collection 2 Level-2 | Limited | Limited | Limited | No | Limited |

“Limited” means the feature works and is tested on a small set of files. The geographic API reads
these formats and does not write them. See the [full geographic support table](docs/generated/geo-compatibility.md)
and the [machine-readable manifest](docs-astro/public/geo-capabilities.json).
<!-- geo-capabilities:readme:end -->

<!-- documentation:benchmarks:start -->
<!-- Generated by scripts/render-documentation.ts. Do not edit this block. -->
## Current benchmark snapshots

**Web codec benchmarks (2026-12-16):** 143 passing cases, 25 unsupported cases, and no invalid outputs or errors across JPEG, PNG, WebP, TIFF, and AVIF workflows. On the 24-megapixel photo pipeline, the TypeScript path used 67.3% less absolute peak RSS than Jimp (125.2 MiB versus 383.4 MiB).

**GIF benchmarks (2026-12-16):** 37 passing cases and 5 unsupported cases across 7 animated and still GIF workflows, compared with Sharp, ImageScript, and Jimp. [GIF charts](https://purejsimage.com/performance/#gif-benchmarks).

**Scientific readers (2026-12-16):** 48 correctness and startup checks passed across 36 readers in that snapshot. Separate tests of medium and large datasets checked 13 representative workloads; 0 had a coefficient of variation below 10%; the rest are marked noisy in the report. Results include time to first data, operation time, peak memory, requests and bytes read, extra data fetched, startup time and output checks.

> Ordinary and scientific reports use separately fingerprinted harnesses. No cross-section speed or memory ratio is claimed.

<p align="center">
  <a href="https://purejsimage.com/performance/#web-codec-benchmarks">
    <img src="docs-astro/public/assets/readme/web-codec-speed.svg" alt="Web codec benchmark speed chart. Lower wall time is better. The chart includes validated shared JPEG, PNG, WebP, TIFF, and AVIF workloads. Sharp is native libvips and is not presented as pure JavaScript." width="100%">
  </a>
</p>
<p align="center"><em>Median wall time in milliseconds; lower is better. Native Sharp/libvips results are not WASM measurements.</em></p>

<p align="center">
  <a href="https://purejsimage.com/performance/#web-codec-benchmarks">
    <img src="docs-astro/public/assets/readme/web-codec-memory.svg" alt="Web codec benchmark peak RSS chart. Lower peak RSS is better. The chart includes validated shared JPEG, PNG, WebP, TIFF, and AVIF workloads. Sharp is native libvips and is not presented as pure JavaScript." width="100%">
  </a>
</p>
<p align="center"><em>Absolute process peak RSS in MiB; lower is better. This includes runtime overhead, not just codec-managed buffers.</em></p>

[Web codec benchmarks](https://purejsimage.com/performance/#web-codec-benchmarks) · [Scientific methodology and report](https://purejsimage.com/performance/#scientific-readers) · [Benchmark harness](benchmark/README.md) · [Generated result index](benchmark/results/public/index.json)
<!-- documentation:benchmarks:end -->

Historical AWS Lambda measurements remain useful for memory-tier and CPU-allocation context, but are
kept separate from current local benchmark headlines. See the
[performance page](https://purejsimage.com/performance/#lambda) for dates, architecture, and exact
artifacts.

<!-- documentation:speed-guide:start -->
<!-- Generated by scripts/render-documentation.ts. Do not edit this block. -->
### How fast is it?

These examples time the whole decode, resize and encode operation. Median time in milliseconds; lower is faster. WASM does not improve every operation.

| Example operation | TypeScript | With optional WASM |
| --- | ---: | ---: |
| 12 MP JPEG → 1200 px wide JPEG (quality 80) | 404 ms | 163 ms |
| 12 MP RGBA PNG → 1000 px wide PNG | 248 ms | 206 ms |
| 3.2 MP WebP → 800 px wide JPEG (quality 80) | 235 ms | 93 ms |

Recorded 2026-12-16 with PureJsImage 0.24.0 (workspace), Node v26.15.0, Linux 6.18.64/x64, AMD EPYC 9V74 80-Core Processor. These are Node results; browser and device speeds differ. The WASM configuration can also use TypeScript for steps without an accelerator.

[Full report, settings and results for other libraries](benchmark/results/public/web-codecs-2026-12-16T14-28-28-436Z.json). Other formats have different costs; see the [benchmark charts](#current-benchmark-snapshots) for more operations.
<!-- documentation:speed-guide:end -->

<!-- documentation:summary:start -->
<!-- Generated by scripts/render-documentation.ts. Do not edit this block. -->
<a id="current-package-surface"></a>

## Package sizes

Generated from the repository manifests and recorded package metrics (package version 0.27.0). A repository checkout can include APIs newer than the published package.

**14 stable ordinary codecs** and **1 experimental codec** are listed in the [format tables](#supported-formats). Read/write subsets remain separate.

**135 scientific readers** are grouped in the [format table](#supported-formats). This count includes ordinary image adapters; it is not an additional count of unique file formats.

| Bundle | Minified JS | gzip | Brotli |
| --- | ---: | ---: | ---: |
| Core API | 28.2 KiB | 10.6 KiB | 9.7 KiB |
| Common web codecs | 935.9 KiB | 356.9 KiB | 294.2 KiB |
| All stable codecs | 1767.5 KiB | 635.9 KiB | 510.8 KiB |
| Scientific platform | 265.4 KiB | 87.0 KiB | 74.0 KiB |
| All scientific readers | 1864.4 KiB | 588.3 KiB | 463.6 KiB |
| Geo raster platform | 152.0 KiB | 42.9 KiB | 36.7 KiB |
| All Geo readers | 960.3 KiB | 297.2 KiB | 240.1 KiB |

The extracted npm package is 14.0 MiB with 1 production package, including PureJsImage itself. This is unpacked size, not the compressed npm tarball.
<!-- documentation:summary:end -->

<!-- package-metrics:bundle:start -->
<!-- Generated by scripts/render-package-metrics.ts. Do not edit this block. -->
### Bundle size and npm package size

Generated for purejsimage 0.27.0. Use these imports to select an entry point; the table above also includes the geographic API and readers. Per-codec, per-reader, competitor, installed-package and WASM measurements are linked below.

| Bundle | Import | Minified JS | gzip | Brotli |
| --- | --- | ---: | ---: | ---: |
| Core API initial chunk | `purejsimage` | 28.2 KiB | 10.6 KiB | 9.7 KiB |
| Core + common web codecs | `purejsimage/codecs/web` | 935.9 KiB | 356.9 KiB | 294.2 KiB |
| Core + all stable codecs | `purejsimage/codecs/all` | 1767.5 KiB | 635.9 KiB | 510.8 KiB |
| Core + scientific platform | `purejsimage/scientific` | 265.4 KiB | 87.0 KiB | 74.0 KiB |
| Scientific readers: all | `purejsimage/scientific/readers/all` | 1864.4 KiB | 588.3 KiB | 463.6 KiB |

The 12 optional AVIF, JPEG, PNG, WebP, and resize accelerator assets total 1032.5 KiB raw WASM and are loaded only through explicit accelerator imports. See the unpacked package total above; these assets are separate from the JavaScript transfer sizes.

[Complete size and footprint tables →](https://purejsimage.com/performance/#package-footprint) · [Machine-readable package metrics](benchmark/generated/package-metrics.json)
<!-- package-metrics:bundle:end -->

## Tests and benchmark methods

- [How Raster X-Ray tracks reads](docs/execution-evidence.md)
- [Benchmark methodology and current charts](https://purejsimage.com/performance/)
- [Date-stamped benchmark results and indexes](benchmark/results/)
- [Machine-readable package metrics](benchmark/generated/package-metrics.json)
- [Capability manifest](capabilities/manifest.json)
- [Pinned benchmark corpus](benchmark/corpus/manifest.json)
- [Upload, attachment, screenshot and browser comparisons](benchmark/ordinary/README.md)
- [Detailed benchmark harness guide](benchmark/README.md)

<!-- library-comparison:readme:start -->
<!-- Generated by scripts/render-library-comparison.ts. Do not edit this block. -->
### Historical TIFF conformance comparison

The checked 2026-12-18 snapshot compared documented TIFF capabilities separately from independent RGBA output. PureJsImage decoded 104/106 comparable display cases; 58 were exact and 46 had pixel differences. “Oracle unavailable” means the independent Sharp/ImageMagick path could not produce ground truth, not that an engine failed. Current performance headlines come from the newer generated benchmark index above.

[Full grouped capability matrix, methods, sources, and per-library results](https://purejsimage.com/tiff-comparison/)
<!-- library-comparison:readme:end -->

## Citation

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.22087667.svg)](https://doi.org/10.5281/zenodo.22087667)

Cite PureJsImage using [`CITATION.cff`](CITATION.cff) and the
[project DOI](https://doi.org/10.5281/zenodo.22087667). For version 0.21.0,
use its [archived release](https://doi.org/10.5281/zenodo.25130571). The earlier
[0.16.0 archive](https://doi.org/10.5281/zenodo.22071815) has a separate DOI.

Research resource identifier · [PureJsImage (RRID:SCR_028874)](https://scicrunch.org/resolver/SCR_028874)
· [bio.tools entry](https://bio.tools/purejsimage)

## Research references

### Lossless WebP encoding

Yingquan (Cody) Wu’s [*Improved LZ77 Compression with Match-Length-Dependent Sliding Windows*](https://arxiv.org/abs/2610.06530v1)
(2026, [revised preprint](https://arxiv.org/abs/2610.06530v2)) inspired the
[lossless WebP encoder changes in PR #78](https://github.com/PureJsImage/PureJsImage/pull/78).
Wu studied how far back to search for a match of a given length. PureJsImage
also estimates whether copying the extra pixels in a longer match saves enough
bits to cover the cost of a greater distance. The [WebP benchmark report](benchmark/webp/lossless.md)
explains how we chose and tested this rule.

### TIFF and scientific image decoding

Three questions guided the [decoder experiments in PR #79](https://github.com/PureJsImage/PureJsImage/pull/79).
The [benchmark report](benchmark/decompression/README.md) measures each change separately.

- **How can a copy repeat bytes it is still writing?** Yakiv Shavidze’s
  [GPU LZ77 study, §V](https://arxiv.org/abs/2608.10188) describes overlapping
  matches as repeating patterns. His [study of random access, §III.B](https://arxiv.org/abs/2609.16731)
  covers earlier CPU implementations. Our LZ4 and Zstandard decoders can double
  the number of available bytes with each copy.
- **Where does Huffman decoding spend time?** Igor Zavadskyi and Maksym Kovalchuk’s
  [*Engineering a Faster Huffman Decoder*](https://doi.org/10.1109/DCC66757.2026.00029)
  prompted us to measure table lookups and bit buffering separately. In Zstandard,
  packing the table helped only when we also changed how we refilled the bit buffer.
- **How much time goes into rearranging data?** Zhuoxun Yang and colleagues’
  [work on scientific compression with GPUs](https://doi.org/10.1145/3806645.3807811)
  prompted us to measure this step separately from decompression. Our Blosc
  decoder reverses the [Bitshuffle matrix transpose](https://github.com/kiyo-masui/bitshuffle/blob/54b949450d3c8fbac57d7968d4a4c35861cc038a/README.rst#L14-L25)
  eight bytes at a time.

### PNG and JPEG decoding

The [benchmark report](benchmark/jpeg-png-decode/README.md) shows which images
decoded faster after [PR #80](https://github.com/PureJsImage/PureJsImage/pull/80)
and which took longer. Pixel hashes and layouts matched the previous decoder
on all 138 inputs.

- **PNG palettes.** [Arm’s example](https://developer.arm.com/documentation/101964/latest/)
  shows how to turn palette indices into pixels. After our first prototype,
  [FastPair](https://arxiv.org/abs/2609.15034) by Isaacs et al. prompted us to
  measure palette lookups and pixel writes separately. Like Daniel Lemire’s
  [Base64 decoder](https://arxiv.org/abs/2610.17406), our decoder processes
  valid groups together. If a group contains a bad index, it checks one pixel
  at a time to report the first error.
- **PNG filters.** The decoder now shares a lookup table with
  [our encoder](https://github.com/PureJsImage/PureJsImage/commit/2e8befb0960fe65d1adc9fec05cfa0618495af1d)
  to compute the [Paeth predictor](https://www.w3.org/TR/png-3/#9Filters).
- **ICC color conversion.** We skip a calculation when we can prove that the
  other two color channels cannot change the output byte. We developed this
  check independently of [Certunda](https://arxiv.org/abs/2612.12468), where
  Zhang et al. use bounds to verify rounding in neural networks.
- **JPEG color conversion.** Park and Nagarakatte’s
  [RLIBM paper](https://arxiv.org/abs/2510.13426) describes how to choose
  coefficients that preserve rounded results. Our integer conversion matches
  the previous RGB output for [all 16,777,216 YCbCr combinations](tests/jpeg-ycbcr.test.ts).

## Development

[Why I started building PureJsImage](https://ard.ninja/blog/2026-08-20-why-i-started-building-purejsimage/) ·
[Watch the story on YouTube](https://www.youtube.com/watch?v=zQfWFeMSOOI) (13 min)

First pull requests are welcome. [Run your first test](CONTRIBUTING.md#your-first-change)
or [browse open issues](https://github.com/PureJsImage/PureJsImage/issues).
If PureJsImage helped you, please [star the repo](https://github.com/PureJsImage/PureJsImage)
and share what you built.

```sh
npm ci
npm run check
```

Read [CONTRIBUTING.md](CONTRIBUTING.md), the [architecture](docs/architecture/project-spec.md), and the
[roadmap](ROADMAP.md) before larger changes.

## Contributors

Thank you to everyone who has contributed to PureJsImage!

<p>
  <a href="https://github.com/a-r-d"><img src="https://avatars.githubusercontent.com/u/1312019?s=128&amp;v=4" width="64" height="64" alt="@a-r-d" title="@a-r-d"></a>
  <a href="https://github.com/zelonepair"><img src="https://avatars.githubusercontent.com/u/235005972?s=128&amp;v=4" width="64" height="64" alt="@zelonepair" title="@zelonepair"></a>
  <a href="https://github.com/rjhilgefort"><img src="https://avatars.githubusercontent.com/u/2034823?s=128&amp;v=4" width="64" height="64" alt="@rjhilgefort" title="@rjhilgefort"></a>
  <a href="https://github.com/flaviomartil"><img src="https://avatars.githubusercontent.com/u/60192455?s=128&amp;v=4" width="64" height="64" alt="@flaviomartil" title="@flaviomartil"></a>
  <a href="https://github.com/Fepo-404"><img src="https://avatars.githubusercontent.com/u/258605098?s=128&amp;v=4" width="64" height="64" alt="@Fepo-404" title="@Fepo-404"></a>
  <a href="https://github.com/amirplop"><img src="https://avatars.githubusercontent.com/u/96925769?s=128&amp;v=4" width="64" height="64" alt="@amirplop" title="@amirplop"></a>
  <a href="https://github.com/Beehtrix"><img src="https://avatars.githubusercontent.com/u/26940511?s=128&amp;v=4" width="64" height="64" alt="@Beehtrix" title="@Beehtrix"></a>
</p>

[See their contributions](https://github.com/PureJsImage/PureJsImage/graphs/contributors) ·
[Make your first contribution](CONTRIBUTING.md#your-first-change)

## License

[MIT](LICENSE). The HEIF/HEIC patent notice above is separate from the project license.

## Special thanks

Thanks to [Imazen](https://github.com/imazen) for the real-world image corpus used in compatibility
and (especially) TIFF validation.

Thanks to [PgRust](https://malisper.me/how-we-made-postgres-hundreds-of-times-faster-the-query-engine/) for inspiring me to do this work.
