# Hubble FITS samples for the astronomy demo

The `/astronomy/` demo uses two small copies of Hubble
observations. Both use unsigned 16-bit samples in a primary FITS array. The originals contain
32-bit floating-point samples. Use the archive files for measurements.

| File in `docs-astro/public/fixtures/astronomy/` | Size in pixels | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| [galaxy.fits](../../../docs-astro/public/fixtures/astronomy/galaxy.fits) | 696 × 472 × 3 | 1,975,680 | `4231fcbd83b9f0b1c5d3aeac21e778f87fabb943ffdd650fe6254e5de1c767e1` |
| [nebula.fits](../../../docs-astro/public/fixtures/astronomy/nebula.fits) | 720 × 480 | 694,080 | `f90f3ce259129606c43730d081dfbf9c3e1cf122aedd124a5e912057651eb9ff` |

## Verify or rebuild the files

Run these commands from the repository root with Node.js 24. The first checks the local
files, their hashes and FITS dimensions offline. The second downloads about 86 MB and
rebuilds both files. To use local copies of the four downloads linked below, pass their
directory in place of `--check`. Leave the ZIP file compressed.

```sh
node benchmark/astronomy/samples/prepare.ts --check
node benchmark/astronomy/samples/prepare.ts
```

[prepare.ts](prepare.ts) checks each original against its SHA-256 before reading the
primary array with PureJsImage. It checks each output hash before writing that file.
The browser only needs the small files committed here.

## Whirlpool Galaxy (M51) and companion NGC 5195

[Credit](https://science.nasa.gov/image-detail/hubble_m51/) to NASA, ESA, S. Beckwith
(STScI), and the Hubble Heritage Team (STScI/AURA) via
[MAST](https://archive.stsci.edu/prepds/m51/).
[MAST data use policy for high-level science products](https://archive.stsci.edu/publishing/data-use)
and [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) apply.

The [Hubble ACS mosaics](https://archive.stsci.edu/prepds/m51/datalist.html) have
2,150 × 3,050 pixels at 0.20 arcseconds per pixel. The cube keeps the three filters
in this order. Assigning the near-infrared band to red gives a representative color view.

| Plane index | Filter | Source file |
| ---: | --- | --- |
| 0 | F814W (I) | [h_m51_i_s20_drz_sci.fits](https://archive.stsci.edu/pub/hlsp/m51/version1/h_m51_i_s20_drz_sci.fits) |
| 1 | F555W (V) | [h_m51_v_s20_drz_sci.fits](https://archive.stsci.edu/pub/hlsp/m51/version1/h_m51_v_s20_drz_sci.fits) |
| 2 | F435W (B) | [h_m51_b_s20_drz_sci.fits](https://archive.stsci.edu/pub/hlsp/m51/version1/h_m51_b_s20_drz_sci.fits) |

PureJsImage crops 1,888 × 2,784 pixels at (120, 96), averages each 4 × 4 block,
multiplies by 512 and rounds to the nearest integer. The three bands share the first
filter's approximate sky coordinates. They have slightly different original headers.
The script uses the existing mosaic grids without further alignment.

## Pillars of Creation in the Eagle Nebula (M16)

[Credit](https://esahubble.org/images/opo9544a/) to Jeff Hester and Paul Scowen
(Arizona State University), and NASA/ESA via
[ESA/Hubble](https://esahubble.org/projects/fits_liberator/eagledata/).
[ESA/Hubble image use terms](https://esahubble.org/copyright/) and
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) apply.

[656nmos.zip](https://esahubble.org/static/projects/fits_liberator/datasets/eagle/656nmos.zip)
contains the WFPC2 hydrogen-alpha mosaic at 656 nm. PureJsImage crops 480 × 720 pixels
at (80, 32) to show the top of the tallest pillar. It multiplies each sample by 16
and rounds to the nearest integer. Any color comes from the display palette.

## Orientation and precision

Both crops use zero-based coordinates in FITS storage order. The script rotates the
images 90° clockwise, updates the reference pixels and linear sky coordinate matrix,
and keeps the tangent-plane projection. It omits distortion coefficients, other header
details and extra HDUs. The sky coordinates are approximate. Display the first stored
row at the bottom. Both files use `BITPIX=16` and `BZERO=32768`. No sample was clipped
and no contrast stretch was stored.

## Homepage and README previews

The two JPEG previews use the viewer's default display settings. Load the Whirlpool Galaxy
and the Pillars of Creation separately in the [viewer](https://purejsimage.com/astronomy/).
Use **Save PNG** on each without changing the controls. The galaxy combines three bands.
The nebula uses the Inferno palette for one band. Both use the asinh display stretch.

To reproduce the JPEGs, save the downloads as `galaxy.png` and `nebula.png` in
`.tmp/astronomy/`. With Node.js 24, build the package and run this as an ES module in the
repository root.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([pngCodec, jpegCodec])
for (const name of ['galaxy', 'nebula']) {
  const png = await images.open(`.tmp/astronomy/${name}.png`)
  await png.jpeg({ quality: 92 }).toFile(`docs-astro/public/assets/readme/hubble-${name}.jpg`)
}
```

Each preview is a display rendering of the corresponding cropped observation. The source
credits and CC BY 4.0 license above apply to these JPEGs as well.

## M51 core in three original filter planes

The [Hubble color lab](../../../docs-astro/src/pages/astronomy/hubble.astro)
uses three 384 × 320 crops of the M51 drizzled ACS mosaics linked above.
Credit NASA, ESA, S. Beckwith (STScI) and the Hubble Heritage Team
(STScI/AURA) via [MAST](https://archive.stsci.edu/prepds/m51/).
The [MAST policy](https://archive.stsci.edu/publishing/data-use) and
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) apply.

| Cutout in docs-astro/public/fixtures/astronomy | MAST source | SHA-256 of cutout |
| --- | --- | --- |
| m51-f814w.fits | h_m51_i_s20_drz_sci.fits | `517e5bf2fada9436cefb65693c36ab8fa6d6fe00f55f211d00685921b60cdb0f` |
| m51-f555w.fits | h_m51_v_s20_drz_sci.fits | `82ea3c2f8d2f75f28b1a6a8f89c817ec2627be04f496f457a97c7e95c6247b40` |
| m51-f435w.fits | h_m51_b_s20_drz_sci.fits | `3b031a6d346353057d8ec9bcddadde0ce5fa5d68c9f6ec661de5ac9a2ec0490b` |

Each FITS primary image is 495,360 bytes. The original Float32 samples
start at zero-based (852, 1032) with no binning, rotation, scaling or
resampling. [The preparation script](hubble.ts) checks every row against the
archive bytes and subtracts the crop origin from each file's reference pixel.
It copies selected observation metadata and uses the declared TAN axes.
These drizzled products also have SIP coefficients without a corresponding
`-SIP` axis label. The demo omits those terms. Treat the sky coordinates
as approximate and use the archive products for precision astrometry.

Use Node 24 from the repository root to verify the local files or rebuild
them from about 79 MB of original data. To use existing originals, pass
their directory instead of `--check`.

```sh
node benchmark/astronomy/samples/hubble.ts --check
node benchmark/astronomy/samples/hubble.ts
```
