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
