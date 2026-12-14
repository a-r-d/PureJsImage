# Write FITS observations and cutouts

## Quick answer

Use `purejsimage/scientific/writers/fits` to make a standalone cutout or put images
and tables in the same file. The table and cutout writers require a
[source build](astronomy.md#open-a-hubble-image-and-save-a-preview). Run these examples as ES modules
on Node.js 24 or in a browser project with a bundler.

## Save a remote region

```ts
import { HttpRangeSource } from 'purejsimage/sources/http-range'
import { encodeFitsCutout, verifyFitsChecksums } from 'purejsimage/scientific/writers/fits'

const source = await HttpRangeSource.open(
  'https://purejsimage.com/fixtures/astronomy/galaxy.fits',
  { allowHeadSizeFallback: true, expectedSize: 1_975_680 },
)
const cutout = await encodeFitsCutout(source, {
  x: 48, y: 57, width: 127, height: 83,
  higherAxisIndices: [1],
  checksum: true,
})
console.log(await verifyFitsChecksums(cutout))
```

The [M51 example](../benchmark/astronomy/samples/SOURCES.md) is a downsampled
uint16 copy. Use original observations for measurements. The server must support
HTTP ranges. Browsers also require an allowed origin. The sample uses a known
file size when CORS hides Content-Range. For a different observation use its
actual size or expose Content-Range. File, Blob and Uint8Array inputs work too.
The two checksum fields should both report `valid`.

All coordinates and the optional `hdu` index start at zero. Give one index for
every axis beyond Y. The output keeps those axes at length one. This preserves
cross-axis matrix terms and spectral coordinates. For each WCS including
alternates, the writer subtracts the crop origin from CRPIX, whose default is
zero. The difference between the FITS pixel coordinate and CRPIX stays the same.
See [FITS 4.0, section 8](https://fits.gsfc.nasa.gov/standard40/fits_standard40aa-le.pdf).

The cutout keeps standard image WCS cards, SIP coefficients, common observation,
unit, beam and photometric keywords, comments and history. It omits detector
sections, old statistics, IRAF detector coordinates, arbitrary custom cards and
other HDUs. It rejects external distortion tables, tabular WCS, unsupported IRAF
transforms and long string continuations. A TAN header with unmarked SIP terms
requires an explicit `unmarkedSip` policy. Use `'ignore'` for confirmed stale
coefficients on a rectified grid. Use `'apply'` to retain them and mark TAN-SIP.
The operation does not validate an instrument's original calibration.

The source reader applies BSCALE and BZERO once, including for Float64 images.
For example, a stored value of 3 with BSCALE 2 and BZERO 10 becomes 16 in the
cutout. An integer BLANK becomes NaN. When you write these physical values,
leave out the original scaling cards to avoid applying the scale twice.

For 64-bit integer images, supply `BigInt64Array` or `BigUint64Array` without
`blank` or custom scaling. The writer adds the unsigned offset automatically.
Both the plain and tiled writers reject combinations the reader cannot reopen.

`encodeFitsCutout` writes an uncompressed primary HDU. Whole-file gzip requires
a bounded full inflate.
Other inputs read headers and selected rows or tiles, subject to the reader's
plane limits and any source cache. The output must fit `maxOutputBytes` (128 MiB
by default). Pass `maxInputBytes` explicitly for larger observations.

## Combine an image with tables

```ts
import { encodeFits } from 'purejsimage/scientific/writers/fits'
import { openFits } from 'purejsimage/scientific/readers/fits'

const file = await encodeFits({
  dimensions: [2, 2], values: new Float64Array([5.1, 4.3, 6, 7]),
  header: { BUNIT: 'ADU', OBJECT: 'test' },
  checksum: true,
  extensions: [
    {
      kind: 'binary', header: { EXTNAME: 'LIGHTCURVE' },
      columns: [
        { name: 'ID', format: 'K' },
        { name: 'SAMPLES', format: '1QD', unit: 'ADU' },
      ],
      rows: [[42n, [5.1, 4.3]], [93n, [6, 7, null]]],
    },
    {
      kind: 'ascii', columns: [{ name: 'LABEL', format: 'A12' }],
      rows: [['Run 1']],
    },
  ],
})
const table = await (await openFits(file)).openTable(1)
console.log(await table.readColumn('SAMPLES', { count: 2 }))
```

Supply rows as positional arrays of **stored** values. Column `scale` and
`zero` set TSCAL and TZERO. Convert physical values back to stored units before
writing a scaled column. The reader returns physical values. Omit the primary
array when the first image or table belongs in an extension. You can also
include the result of `await createFitsCompressedExtension(...)` as an extension.

| Field | Input and limits |
| --- | --- |
| ASCII A, I, F, E, D | Printable strings, integers and finite numbers. The format specifies rounding. At most 100 decimals and 4096 bytes per numeric field. Use a string `nullValue` for numeric blanks. ASCII A nulls are excluded for reader compatibility. |
| Binary B, I, J, K | Safe integers or bigint in the column's range. Use a distinct integer `nullValue` to store null. |
| Binary L, X, A | Booleans for logical and packed bit values, strings for A. L and fixed A can store null. Trailing spaces are insignificant. |
| Binary E, D, C, M | Float32 or float64 numbers and complex `{ real, imaginary }` pairs. NaN represents null. E and C round to single precision. |
| Arrays | Give a flat array in FITS order. Fixed TDIM dimensions must match the exact repeat count. Use one P or Q descriptor for a variable column. Omitted maxima are computed. P counts and heap offsets must fit signed 32 bits. |

Tables require 1 to 999 nonempty columns. The writer validates table shapes and
materializes each table and heap before writing. Those allocations together fit
the file limit and are additional to the returned file or sink buffers.
`writeFits` streams uncompressed image strips to an ImageSink. Setting
`checksum: true` on a forward-only sink buffers one padded HDU at a time, capped
by `maxChecksumBufferBytes` (8 MiB by default). `encodeFits` patches the headers
in the output buffer directly.

## Check archive integrity

`verifyFitsChecksums(input)` scans every padded data unit and header. It returns
one record per HDU with independent `checksum` and `datasum` statuses of
`valid`, `invalid` or `missing`. A damaged header or truncated file may fail
parsing first. The [FITS checksum convention](https://fits.gsfc.nasa.gov/registry/checksum/checksum.pdf)
uses a 32-bit one's complement sum and the alphanumeric encoding in Appendix A.
It detects accidental changes and provides no authentication.

Run the independent checks from the repository root in a development environment.

```sh
python3 -m pip install astropy==8.0.3 fitsio==1.4.2
node benchmark/astronomy/writing.ts --remote
```

The [recorded run](../benchmark/astronomy/writing.json) checked five HDUs with
Astropy and CFITSIO, compared table values and checked a file written by Astropy.
The Hubble cutout matched every source value and all three sampled world
coordinates. In memory the reader requested 23,962 bytes in 84 reads. With
the default HTTP cache, four requests transferred 786,433 bytes including
the one-byte probe. Both paths produced the same 28,800-byte output.
The report separates probe time and total remote time from the in-memory
measurement. The Python checks run outside both timings. Omit `--remote` to
skip network access.
