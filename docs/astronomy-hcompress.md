# Lossless HCOMPRESS and PLIO in FITS

## Quick Answer

Use `HCOMPRESS_1` for a two-dimensional integer field and `PLIO_1` for a sparse
nonnegative mask. Both codecs work on individual tiles. A region read expands
only intersecting tiles. The compressed writer buffers its table and heap up to
`maxOutputBytes`. This example uses the current source branch after `npm run build`.

```ts
import { fitsTileDecoders } from 'purejsimage/scientific/astronomy'
import { encodeFitsCompressed } from 'purejsimage/scientific/writers/fits'
import { openFits } from 'purejsimage/scientific/readers/fits'

const bytes = await encodeFitsCompressed({
  dimensions: [39, 28],
  values: Int16Array.from({ length: 39 * 28 }, (_, i) => i - 500),
  compression: 'HCOMPRESS_1',
  tile: [17, 11],
})
const observation = await openFits(bytes, { tileDecoders: fitsTileDecoders })
const field = await observation.openImage(1)
for await (const block of field.readPlane({ x: 38, y: 27, width: 1, height: 1, t: 0, z: 0 })) {
  console.log(new DataView(block.data.buffer, block.data.byteOffset).getInt16(0)) // 591
}
```

## Precision and limits

Both modes take stored integer samples at FITS BITPIX 8, 16 or 32. The hard tile
limit is 16,777,216 pixels. Input, decoded byte and writer limits also apply.

* **HCOMPRESS** supports lossless, unsmoothed tiles with SCALE and SMOOTH zero.
  Each XY tile, including the last tile on either axis, must be at least 4 by 4.
  Higher tile axes must have length one. For BITPIX 16 the longest side is
  8,192 pixels to allow for CFITSIO's signed 32-bit arithmetic. For 8 and 32 it
  is 262,144. The decoder budgets 10 scratch bytes per pixel in addition to
  the compressed payload and decoded samples. The encoder also reserves space
  for literal bitplanes and signs. Noisy images may grow.
* **PLIO** stores mask values from zero through 16,777,215 within the storage
  type's range. Signed negative masks and the special unsigned 16-bit BZERO
  convention are unsupported. The decoder reads IRAF short and version -100
  line lists. The writer counts instructions before allocating the encoded
  bytes. The worst case is three 16-bit words per value plus seven header words.

The algorithms follow [FITS 4.0, sections 10.4.3 and 10.4.4](https://fits.gsfc.nasa.gov/standard40/fits_standard40aa-le.pdf)
and the stream conventions of [CFITSIO](https://heasarc.gsfc.nasa.gov/docs/software/fitsio/).
For PLIO the absolute level instruction uses opcode 1 as in IRAF and CFITSIO.
Opcode 5 writes a sparse run. FITS table 38 lists 5 for both.

[White (1992)](https://archive.org/details/nasa_techdoc_19930016742) describes
the integer H-transform. We use its multiscale 2 by 2 sums and differences and
choose between a quadtree and a direct bitmap for each magnitude plane by
counting bits. The transform normalizes each level to integer pixel units.
The diagonal difference gives the parity of both axial differences. Subtracting
the diagonal from their sum gives the low two bits of the block sum, since the
remaining term is four times the first sample. This restores the original
integer pixels exactly, including negative values. Scaled coefficients use
Float64 storage to keep integers wider than 32 bits. The bounds above keep
them within exact integer precision. There was no previous encoder or decoder
for these modes on main at `a98a7597`.

## Repeat the independent checks

Node 24 wrote six images of 39 by 28 pixels, tiled 17 by 11, with uint8,
int16 and int32 data for each codec. Astropy 8.0.3 and fitsio 1.4.2
(CFITSIO 4.060) both matched all 6,552 pixel values. PureJsImage also
matched all 6,552 samples when reading the Astropy files. The arrays include
edge tiles, signed extremes and sparse 24-bit mask values. The two Python
readers both use CFITSIO code. They are development tools only.

Run in the repository root using a Python environment with those versions
and NumPy 2.3.5. The commands write under `.tmp/astronomy-hcompress`.

```sh
node benchmark/astronomy/hcompress-oracle.ts
python - <<'PY'
from pathlib import Path
import numpy as np, fitsio
from astropy.io import fits

for raw in sorted(Path('.tmp/astronomy-hcompress').glob('*.bin')):
    compression, kind = raw.stem.split('-')
    source = np.fromfile(raw, dtype=kind[:-5].lower()).reshape(28, 39)
    path = raw.with_suffix('.fits')
    with fits.open(path) as data:
        np.testing.assert_array_equal(data[1].data, source)
    np.testing.assert_array_equal(fitsio.read(str(path), ext=1), source)
    reference = fits.CompImageHDU(source, compression_type=compression, tile_shape=(11, 17))
    reference.writeto(raw.with_name(raw.stem + '-astropy.fits'), overwrite=True)
PY
node benchmark/astronomy/hcompress-oracle.ts --verify
```

The offline tests in `tests/fits-hcompress.test.ts` and `tests/fits-plio.test.ts`
also contain short, pinned Astropy streams and malformed inputs.
