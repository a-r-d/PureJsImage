# FITS compatibility corpus

`prepare-official-sample.ts` downloads `swp05569slg.fits` from the official NASA/GSFC FITS sample
collection, verifies SHA-256
`89d4634939080e2a10358132d211272f438014b57fa38408ba21e3045e3dcecd`, opens both image HDUs,
and checks the primary image metadata.

Source: <https://fits.gsfc.nasa.gov/nrao_data/samples/image/swp05569slg.fits>

The downloaded third-party file is written to `benchmark/corpus/fits/official/` for manual
compatibility testing. It is not committed and normal tests do not use the network.

Run from the repository root:

```sh
node benchmark/fits/prepare-official-sample.ts
```

## Hubble images

Run `node benchmark/fits/verify-hubble.ts` with Node.js 24 to download three files from
the [NASA FITS samples](https://fits.gsfc.nasa.gov/fits_samples.html) into memory.
For an offline check, pass a folder containing the original files as the first argument.
The script verifies each SHA-256 digest before opening the file.

| File | Stored samples checked |
| --- | ---: |
| [WFPC II cube](https://fits.gsfc.nasa.gov/samples/WFPC2u5780205r_c0fx.fits), all four planes | 160,000 |
| [WFPC II mosaic](https://fits.gsfc.nasa.gov/samples/WFPC2ASSNu5780205bx.fits) | 10,000 |
| [NICMOS](https://fits.gsfc.nasa.gov/samples/NICMOSn4hk12010_mos.fits), all five image extensions | 355,050 |

The cube has two different `ORIGIN` strings in its primary header. The check reads the
unmodified file and compares every image row with the bytes at known offsets. It does
not interpret the cube's accompanying ASCII table or test sky coordinates.
