# Plot Pi Mensae c with NASA TESS data

Copy this directory into an empty folder. With Node.js 24, run

```sh
npm install
npm test
npm start
```

The test runs locally. The last command downloads the [compressed observation](https://purejsimage.com/fixtures/tess/pi-mensae.fits.gz)
and writes or replaces `transit.svg` in the current directory. Open it in a
browser. You should see the same dip as in the preview.

![Pi Mensae dims near the predicted center of transit](preview.svg)

Of 20,076 rows, 18,264 pass the filter and 1,748 land within six hours
of a predicted transit. Within one hour, the median change in brightness
is −306 parts per million relative to the full filtered series.

[Explore the measurements](https://purejsimage.com/astronomy/tess/) or
[follow the calculations](https://purejsimage.com/blog/tess-light-curve/).
This example uses the published orbit of Pi Mensae c from
[Huang et al., Table 1](https://pmc.ncbi.nlm.nih.gov/articles/PMC6662726/#T1).

Data from NASA TESS, processed by the Science Processing Operations Center
and retrieved from [MAST at STScI](https://mast.stsci.edu/api/v0.1/Download/file?uri=mast:TESS/product/tess2018206045859-s0001-0000000261136679-0120-s_lc.fits).
Target TIC 261136679, Sector 1. Funding for the TESS mission is provided
by the NASA Explorer Program.
