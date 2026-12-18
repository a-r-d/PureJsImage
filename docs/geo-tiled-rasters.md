# Tiled map and elevation rasters

A registered file exposes a geo dataset named `grid`. The reader keeps its
affine and leaves the CRS unresolved. An unregistered file has an empty
`datasets` list and exposes native arrays through `pixelSpace`. Use the
first array for the palette index or red channel. No map transform is inferred.

## Raster Matrix Format

Import `rmfReader` from `purejsimage/geo/readers/rmf`. The reader handles
the primary raster in selected RSW and MTW files. The [Panorama format
description](https://gisweb.ru/bitrix/components/bitrix/forum.interface/show_file.php?action=download&fid=13021#page=5)
lists the file header fields. See also the [GDAL RMF driver](https://gdal.org/en/stable/drivers/raster/rmf.html).

- Versions 1.04 and 2.00 use a 320-byte header. The reader handles both byte orders.
- RSW can contain one-bit or four-bit indices with byte-aligned rows, 24-bit BGR
  or 32-bit BGRX. The reader returns indices without expanding the palette.
  Color maps expose red, green and blue in that order. X is padding.
- The MTW profile reads raw float64 heights. No vertical conversion is applied.
- Compressed maps can mix raw tiles with 12-bit LZW or sequential 4:2:0 YCbCr
  JPEG. The JPEG path uses the shared coefficient parser and a fixed-point
  inverse transform for stored raster colors. It crops padded columns.
- The reader skips overviews. It rejects inverted rasters, sparse tiles, other
  sample depths, RMF DEM compression and version 2.01 scaled offsets.

A region request fetches complete intersecting tiles. Both the number of tiles
and the pixels per tile are limited to 1,048,576. The directory takes up to 8 MiB.
An MTW tile takes up to 8 MiB for its input and another 8 MiB for byte conversion.
JPEG coefficient storage is capped at 8 MiB per tile. JPEG needs additional
component planes and RGB output. A partial tile also needs a crop buffer.

## Check real files

Use the [paired corpus revision](scientific-corpus-expansion.md#reproduce).
The test files stay in its checksum-verified cache. To fetch just these files
and run the checks from adjacent checkouts, use the following commands.

```sh
cd ../PureJsImage-corpus
npm run --silent corpus -- list --domain geo |
  awk '$2 == "rmf" { print $1 }' |
  while read -r id; do npm run corpus -- sync --case "$id" || exit 1; done
cd ../PureJsImage
node scripts/check-tiled-rasters.ts ../PureJsImage-corpus
PUREJSIMAGE_CORPUS=../PureJsImage-corpus npm run browser:test -- browser-tests/geo-tiled-rasters.pw.ts
```

The [reference digests](../tests/helpers/tiled-references.ts) cover 570,049 native
samples in 12 bands across six RMF files. For each band, read `read(i)` using
Rasterio 1.5.2 with GDAL 3.12.2. Serialize samples in row-major order with
big-endian byte order, then append the bytes of `read_masks(i)` and take SHA-256.
Compare every band exactly, including the JPEG tiles. Record the dimensions,
sample type, scalar no-data marker and affine separately. For the four files
without a map transform the checker requires pixel arrays.

The offline JPEG test uses a separate synthetic tile. NumPy 2.5.5 generated
`default_rng(37).integers(10, 246, size=(69, 84, 3), dtype="u1")`. Pillow 13.0.0
encoded it at quality 29 with subsampling 2. The test checks the SHA-256 of
Pillow's decoded RGB bytes. No external raster is bundled.
