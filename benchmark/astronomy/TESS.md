# Pi Mensae, TESS Sector 1

The [browser demo](https://purejsimage.com/astronomy/tess/) reads a gzip copy of a public
[NASA TESS](https://registry.opendata.aws/mast-tess/) two-minute light curve for TIC 261136679.
The measurements, headers, checksums and aperture are unchanged. The FITS file is public domain.
Credit NASA TESS, the Science Processing Operations Center and MAST at STScI.
Funding for the TESS mission is provided by the NASA Explorer Program.

To reproduce from the repository root with GNU gzip, run

```sh
file=tess2018206045859-s0001-0000000261136679-0120-s_lc.fits
curl -fL "https://mast.stsci.edu/api/v0.1/Download/file?uri=mast:TESS/product/$file" -o "/tmp/$file"
echo "1eecffff3afa7e8c4ad763b6907e62447bacf339968292d86be45acd9bf1d609  /tmp/$file" | sha256sum -c -
gzip -9nc "/tmp/$file" | cmp - docs-astro/public/fixtures/tess/pi-mensae.fits.gz
```

Astropy 8.0.3 reads 20,076 rows of 100 bytes in the LIGHTCURVE extension. There are 19,190
finite TIME and SAP_FLUX pairs. Of these, 18,264 have QUALITY equal to zero. The display uses
the reference epoch and period in [Huang et al., Table 1](https://pmc.ncbi.nlm.nih.gov/articles/PMC6662726/).
The display median and binning are visual aids. The authors fit a more detailed model.

## Seven exposures of the same field

The [stacking example](../../examples/recipes/tess-stack.ts) reads calibrated TESS
full-frame images from [MAST on AWS](https://registry.opendata.aws/mast-tess/),
accessed December 13, 2026. These are public-domain data. Credit NASA TESS, the
Science Processing Operations Center and MAST at STScI. Funding for the TESS
mission is provided by the NASA Explorer Program.

The [seven filenames and SHA-256 values](../../examples/recipes/tess-cutouts.ts)
identify the source products and the checksummed outputs in
[the site fixtures](../../docs-astro/public/fixtures/tess/). Each source is in
[sector 1, 2018 day 206, camera 1, CCD 1](https://stpubdata.s3.amazonaws.com/?list-type=2&prefix=tess/public/ffi/s0001/2018/206/1-1/).
All seven have DQUALITY zero. For zero-based frame i, take 256 × 256 pixels
from HDU 1 at x = 920 + 3i, y = 880 − 2i. The offsets are deliberate crop
choices. The samples, in electrons/s, come from seven distinct exposures.

From a built checkout with Node.js 24, run
`node examples/recipes/tess-stack.ts fresh` to recreate the crops from archive
ranges, or add `--offline` to check the committed inputs. Use a new directory
for each run. Both paths check the crop hashes. We compared the resulting
stacks byte for byte.

| Frame | Stars within 1 px / projected | WCS RMS (px) | Matches / held out without WCS | Star fit vs WCS grid RMS (px) |
| --- | ---: | ---: | ---: | ---: |
| 2 | 114 / 116 | 0.0622 | 38 / 39 | 0.0072 |
| 3 | 112 / 114 | 0.0611 | 37 / 39 | 0.0080 |
| 4 | 111 / 114 | 0.0618 | 37 / 40 | 0.0086 |
| 5 | 110 / 114 | 0.0619 | 36 / 41 | 0.0087 |
| 6 | 107 / 110 | 0.0630 | 35 / 40 | 0.0098 |
| 7 | 106 / 110 | 0.0648 | 35 / 41 | 0.0087 |

WCS RMS measures matched centroids. The last column measures a different
quantity. The [regression test](../../tests/astronomy-stack.test.ts) withholds
the headers, fits a translation, then compares that shift with the archive
TAN-SIP mapping on a 5 × 5 grid spanning the cutout. These results apply to
this field and band. See the [cross-filter comparison](README.md#how-well-does-registration-transfer-across-filters)
before trying to align different filters.

For an independent check, Astropy verified CHECKSUM and DATASUM in all four
output HDUs. The reference grid agreed at (0, 0), (255, 255), (127, 127),
(24, 116) and (220, 100). The coverage, rejection and invalid counts summed
to seven at every output pixel. The clipped mean rejected 55 samples.
