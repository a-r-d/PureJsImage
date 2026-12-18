# Reading Sentinel-2 and Landsat products

Open the metadata file in an extracted product. Its companion resolver must supply
the named band files. Each dataset represents one band on its native grid. Choose
the dataset first, then select its single component with `sourceBands: [0]`.

```ts
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { sentinel2Reader } from 'purejsimage/geo/readers/sentinel2'

const product = await sentinel2Reader.open(
  await createScientificPathContext('tests/fixtures/optical/MTD_MSIL2A.xml'),
)
try {
  const dataset = await product.openDataset('B08')
  const { bands, primaryLevelId } = dataset.descriptor
  const band = bands[0]
  if (!band || band.scale === undefined || band.offset === undefined) {
    throw Error('Missing reflectance coefficients')
  }
  const view = dataset.createView({
    levelId: primaryLevelId,
    spatialDimensions: ['x', 'y'],
    sourceBands: [0],
    nonSpatial: [],
  })
  for await (const tile of view.readPixelRegion({ region: { x: 1, y: 1, width: 1, height: 1 } })) {
    try {
      const dn = Number(tile.data[0])
      if (dn !== band.noData) console.log(dn * band.scale + band.offset)
    } finally {
      tile.release()
    }
  }
} finally {
  await product.close?.()
}
```

The example prints reflectance 0.3898 from a synthetic near-infrared value of 4898.
Exclude zero before applying coefficients. No cloud, saturation or other quality
screening runs automatically. Values can fall outside the interval from zero to one.
For a browser folder selection, use `createScientificFileContext` from
`purejsimage/scientific/browser` and supply the companion files with relative paths.

## Sentinel-2 Level-2A

Supply `MTD_MSIL2A.xml` from a single compact SAFE granule. The reader checks the
product, tile ID, WGS84 UTM zone, upper left edges, extents, native band sizes and
declared no-data code. It uses explicit BOA offsets and quantification values.
See the [Copernicus product description](https://sentiwiki.copernicus.eu/web/s2-products).

| Resolution | Native datasets when supplied |
| --- | --- |
| 10 m | B02, B03, B04, B08 |
| 20 m | B05, B06, B07, B8A, B11, B12 |
| 60 m | B01, B09 |

Opening reads companion metadata and JP2 headers. The first region read indexes
the selected band's tile parts by their declared lengths. Subsequent reads reuse
the index. Each selected tile needs one bounded packet body read and one native
reconstruction. The reader preserves unsigned 15- and 16-bit samples in uint16.
Each reversible grayscale JP2 must have a zero origin, at most 4,096 tiles and
a main header up to 64 KiB. Each tile can have up to 16 contiguous sized parts
and a total of 16 MiB and 4,194,304 pixels. The decoder checks each PLT packet
length against the inline packet. Interleaved tile parts, incomplete coding
passes, mosaics, Level-1C, resampled copies and display composites are outside this
profile. Tile metadata supplies the coordinates. Embedded JP2 map boxes are not
used to establish registration.

## Landsat Collection 2 Level-2

Use `landsatReader` from `purejsimage/geo/readers/landsat` with the product's
`_MTL.txt` file. The profile covers Landsat 8 and 9 L2SP or L2SR Tier 1 and 2.
Choose an available band from `SR_B1` through `SR_B7`. The reader checks 30 m UTM
GeoTIFF grid edges against all four MTL pixel centers. It exposes the native
unsigned 16-bit plane and reads each band's coefficients from the Level-2 surface
reflectance group. See the [USGS scale factor guide](https://www.usgs.gov/faqs/how-do-i-use-scale-factor-landsat-level-2-science-products).
Thermal, QA, Level-1 and polar grids are outside this profile.

## Reproduce the independent checks

The [fixtures](../tests/fixtures/optical) are synthetic subsets. Their identifiers
are test labels. No satellite acquisition or complete archive is represented.

1. Generate a uint16 array with width `1800 / resolution` and height
   `1440 / resolution`. Set the first pixel to zero. Elsewhere use
   `600 * bandNumber + 37 * x + 61 * y` with zero-based indices.
2. With Rasterio 1.5.2 and GDAL 3.12.2, write B02, B08, B09 and B11 using
   JP2OpenJPEG with reversible coding, quality 100, three resolutions and
   requested block sizes of 64 by 64. For `split.jp2`, repeat B08 with
   `NBITS=15`, `PLT=YES` and `TILEPARTS=RESOLUTIONS`. The browser test
   uses it in place of B08 and compares the same reference digest.
   Write SR_B4 and SR_B5 using tiled Deflate
   GTiff with 16 by 16 blocks, EPSG:32610, origin (500000, 4200000), pixel steps
   (30, -30) and no-data zero.
3. Open the SAFE product XML through GDAL SENTINEL2. Use bands 3 and 4 of the
   10 m subdataset, band 5 of the 20 m subdataset and band 2 of the 60 m
   subdataset. Read both Landsat files with GDAL GTiff. Compare each grid,
   hash each row-major little-endian uint16 array with SHA-256 and check the
   last pixel's reflectance against the declared coefficients.
4. Run `npx vitest run tests/geo-optical.test.ts` and
   `npm run browser:test -- browser-tests/geo-optical.pw.ts`. The shared
   [reference table](../tests/helpers/optical.ts) covers 64,800 samples.
   Boundary tests also check selective reads, cancellation, metadata conflicts
   and malformed tile indexes. These tests do not measure live network traffic.
