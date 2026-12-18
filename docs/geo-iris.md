# Read IRIS radar reflectivity

## Quick Answer

Import `irisReader` from `purejsimage/geo/readers/iris`. It opens a single
constant-altitude plan position indicator (CAPPI) grid and returns float32
reflectivity in dBZ, north row first. Exclude −9999 before computing statistics.

This example reads the window around the strongest echo in the corpus file
`iristest.dat`. Pass a browser `File` or another `Blob`. The middle sample of
the second row is 54.5 dBZ at pixel (234, 86).

```ts
import { BlobSource } from 'purejsimage/geo/browser'
import { irisReader } from 'purejsimage/geo/readers/iris'

async function readEcho(file: Blob) {
  const doc = await irisReader.open({
    primary: { id: 'radar', name: 'iristest.dat', source: new BlobSource(file) },
  })
  try {
    const dataset = await doc.openDataset('grid')
    const view = dataset.createView({
      levelId: dataset.descriptor.primaryLevelId,
      spatialDimensions: ['x', 'y'],
      sourceBands: [0],
      nonSpatial: [],
    })
    for await (const tile of view.readPixelRegion({
      region: { x: 232, y: 85, width: 5, height: 3 },
    })) {
      try {
        console.log(tile.x, tile.y, tile.data)
      } finally {
        tile.release()
      }
    }
  } finally {
    await doc.close?.()
  }
}
```

## Missing and saturated values

The [IRIS Programming Guide, section 4.4.31](https://ftp.sigmet.vaisala.com/files/manuals/10.3.0/IRIS-Programming-Guide.pdf#page=82)
defines separate rules for ingest and product data. This reader uses the product rules.

| Stored byte | Returned dBZ | Meaning |
| --- | ---: | --- |
| 0 | −9999 | Missing observation |
| 1–253 | (byte − 64) / 2 | Measured reflectivity |
| 254 | 95 | At least 95 dBZ |
| 255 | −9999 | Area outside the scan |

Both absent states share the band's no-data marker. The returned samples
cannot distinguish them. The scale has already been applied.

## Coordinates and limits

The supported layout has a little-endian version 8 product header, version 6
configuration, one level, byte `DB_DBZ` input and output, and no extensions.
The [header fields](https://ftp.sigmet.vaisala.com/files/manuals/10.3.0/IRIS-Programming-Guide.pdf#page=38)
give the ground spacing in centimetres and the reference position in thousandths
of a pixel. `formatEvidence` includes both steps in metres, the center coordinates,
and the CAPPI height above the product reference. The pinned plane is at 1,000 m.

The affine follows the GDAL IRIS convention for spherical Mercator. It uses the
header center and the projected distances of one ground step east and north.
The reader accepts a northern or equatorial center, a 6,371 km sphere, zero
projection reference and standard parallels, and a reference position inside
the grid. It rejects grids that cross the antimeridian. No datum or EPSG code
is assigned. Pixel registration is `unknown`. The grid reports edge bounds,
and target-grid sampling is unavailable. Do not assume a half-pixel shift.

Opening reads the 640-byte header. Each pixel window reads only the selected
columns of each requested row, starting from the corresponding row in the
south-first file. The reader emits up to 32 rows or 4 MiB per block and limits
each decoded plane to 64 MiB. Neither dimension can exceed 1,048,576 cells.

## Reproduce the comparison

With the [corpus](https://github.com/PureJsImage/PureJsImage-corpus) case
`geo/iris/iris-iristest-dat` cached, run
`node scripts/check-iris.ts ../PureJsImage-corpus`. The [control](../tests/helpers/iris.ts)
contains every byte code. The [reference checks](../tests/helpers/iris-oracle.ts)
cover the input hashes, selected row ranges, coordinates, samples and masks.

Rasterio 1.5.2 with GDAL 3.12.2 returns −32 dBZ for code 0 and marks it valid.
The corpus replay checks that result against the stored bytes before applying
the product missing-value rule. Of 68,120 cells, 49,692 are missing and 18,428
are valid. To reproduce the reference digests, read each window in north-first
order, apply the table above, and hash the little-endian float32 samples followed
by one byte per cell, 1 for valid or 0 for missing.
