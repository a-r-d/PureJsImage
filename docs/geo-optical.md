# Reading Sentinel-2 and Landsat products

Open the metadata file in an extracted product. To calculate NDVI, NDWI,
composites, a cloud mask or surface temperature, see
[Analyze a satellite window](#analyze-a-satellite-window). For raw values,
the companion resolver must supply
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

## Analyze a satellite window

Use `analyzeSatelliteRegion` from `purejsimage/geo` in PureJsImage 0.27.0
or later. This Node example uses the small test product from the checkout.
Run it after `npm run build`.

```ts
import { analyzeSatelliteRegion, renderSatelliteLayer } from 'purejsimage/geo'
import { sentinel2Reader } from 'purejsimage/geo/readers/sentinel2'
import { createScientificPathContext } from 'purejsimage/scientific/node'

const scene = await sentinel2Reader.open(
  await createScientificPathContext('tests/fixtures/optical/MTD_MSIL2A.xml'),
)
try {
  const result = await analyzeSatelliteRegion(scene, {
    region: { x: 1, y: 1, width: 7, height: 3 },
    products: ['ndvi', 'ndwi', 'true-color', 'false-color', 'cloud-mask'],
  })
  for (const layer of result.layers) {
    const rgba = renderSatelliteLayer(layer)
    console.log(layer.product, layer.data[0], layer.unit, rgba.slice(0, 4))
  }
} finally {
  await scene.close?.()
}
```

The first NDVI is about 0.445. The first true-color pixel is
`[127, 76, 25, 255]`. To screen the numerical layers, add `maskClouds: true`
to the request. This example's first class is missing, so screening gives
`NaN` at that pixel and a transparent display pixel.

For a Sentinel-2 scene found with STAC, open its band COGs with
`openSentinel2StacScene` from `purejsimage/geo/readers/sentinel2`. See
[Calculate NDVI or a cloud mask from a STAC item](satellite-archives.md#calculate-ndvi-or-a-cloud-mask-from-a-stac-item).

To [save and verify an NDVI job](https://purejsimage.com/scientific/measurements/#ndvi),
use the unreleased [measurement CLI](measurement-jobs.md#measure-a-sentinel-2-ndvi-region)
with one local Level-2A SAFE product. It needs the metadata file and band files
in their original relative paths. STAC items are unsupported as job inputs.

Select one or more products. The function reads each required band once per
window. It checks registration and applies each band's scale and offset after
excluding fill. Index calculations use double precision. Inputs can have
negative reflectance and results can lie outside the display range.

| Product | Sentinel-2 inputs | Landsat 8/9 inputs | Output |
| --- | --- | --- | --- |
| `ndvi` | B08, B04 | SR_B5, SR_B4 | (near infrared − red) / (near infrared + red) |
| `ndwi` | B03, B08 | SR_B3, SR_B5 | (green − near infrared) / (green + near infrared) |
| `true-color` | B04, B03, B02 | SR_B4, SR_B3, SR_B2 | Interleaved red, green, blue reflectance |
| `false-color` | B08, B04, B03 | SR_B5, SR_B4, SR_B3 | Interleaved near infrared, red, green reflectance |
| `cloud-mask` | SCL_20m | QA_PIXEL | 0 unflagged, 1 cloud or shadow, 255 unavailable |
| `surface-temperature` | Unavailable | ST_B10 | Kelvin from the L2SP surface temperature product |

The [vegetation index](https://www.usgs.gov/landsat-missions/landsat-normalized-difference-vegetation-index)
and [green and near-infrared water index](https://custom-scripts.sentinel-hub.com/custom-scripts/sentinel-2/ndwi/)
return `NaN` for missing input or a zero denominator, including roundoff
within four times `Number.EPSILON`. All numerical layers use row-major
`Float32Array` storage. If a composite channel is missing, all three are
`NaN`. The mask uses a `Uint8Array`.

Cloud screening is off by default. Requesting the mask alone leaves other
layers unchanged. Screening excludes codes 1 and 255. Sentinel-2 assigns the
containing 20 m class to each 10 m pixel using the full scene's origin.
Classes 3, 8, 9 and 10 flag cloud shadow, medium or high probability cloud
and cirrus. Classes 0 and 1 mark missing or defective data. Landsat uses
QA_PIXEL bit 0 for fill and bits 1 through 4 for dilated cloud, cirrus,
cloud and shadow. Snow, water and unclassified pixels are not automatically
excluded. A zero mask does not guarantee a cloud-free observation.

Use 10 m pixels for Sentinel-2 and 30 m pixels for Landsat. The returned
`pixelToWorld` maps crop-local coordinates in the original CRS and retains
point or area registration. A request holds at most 1,048,576 pixels.
Split larger extents into windows. The function retains calibrated planes
and requested outputs for one window, plus the current reader's buffers.
Missing bands, mismatched grids and unsupported products raise an error.

`renderSatelliteLayer(layer)` returns a separate RGBA8 `Uint8ClampedArray`.
In a browser, use `new ImageData(rgba, width, height)`. By default it stretches
RGB reflectance linearly from 0 to 0.3, indices from −1 to 1 and temperature
from 270 to 330 K. Pass a second argument such as `[285, 315]` for a different
display range. Mask pixels are black or white and have no stretch. Missing
pixels are transparent. The composite is a linear display of selected bands
without atmospheric or perceptual color adjustments beyond the input product.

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

The reader also opens the following layers when the metadata names them and
the resolver supplies them. Replace `20m` with another listed resolution to
select its grid. Check the grid before combining pixels from different bands.

| Example dataset | Grids | How to interpret a sample |
| --- | --- | --- |
| `AOT_20m` | 10, 20, 60 m | Multiply by the declared scale for aerosol optical thickness. |
| `WVP_20m` | 10, 20, 60 m | Multiply by the declared scale for water vapor in cm. |
| `SCL_20m` | 20, 60 m | Look up the code in `bands[0].categories`. The product XML supplies the labels. |
| `MSK_CLDPRB_20m`, `MSK_SNWPRB_20m` | 20, 60 m | Read cloud and snow probabilities as percentages. |

The scene classes and probabilities use uint8. Zero is a valid probability.
Check the corresponding scene class for missing coverage before using the
probability. The product's zero fill code applies to the image layers.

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
`_MTL.txt` file. The profile covers Landsat 4/5 TM, 7 ETM+ and 8/9 OLI
L2SP or L2SR Tier 1 and 2. Landsat 6 has no operational imagery.

For TM and ETM+, blue, green, red and near infrared use `SR_B1` through
`SR_B4`. Shortwave infrared uses `SR_B5` and `SR_B7`. The thermal product
uses `ST_B6`. Cloud screening uses QA_PIXEL bits 1, 3 and 4. Bit 2 is
unused on these sensors. The QA_RADSAT, aerosol and cirrus helpers below
are for OLI only. Scan line gaps remain missing.

For Landsat 8 and 9, choose an available band from `SR_B1` through `SR_B7`. The reader checks all four
MTL pixel centers against the 30 m UTM GeoTIFF. For a point grid the origin
locates the first center. For an area grid the origin locates the outer corner.
The reader preserves that registration and exposes the native
unsigned 16-bit plane and reads each band's coefficients from the Level-2 surface
reflectance group. See the [USGS scale factor guide](https://www.usgs.gov/faqs/how-do-i-use-scale-factor-landsat-level-2-science-products).
When the MTL lists a companion `QA_PIXEL` file and the resolver supplies it,
open dataset `QA_PIXEL` on the same grid. Its categorical uint16 values have
no reflectance coefficients or numeric no-data marker. Import
`decodeLandsatPixelQuality` from `purejsimage/geo/readers/landsat` and pass a
single word. Check `fill` before interpreting `cloud`, `cloudShadow`, `clear`
or `water`. The four confidence fields retain the [USGS two-bit codes](https://www.usgs.gov/landsat-missions/landsat-collection-2-quality-assessment-bands).
The same module exports `decodeLandsatRadiometricSaturation` for `QA_RADSAT`
and `decodeLandsatAerosolQuality` for `SR_QA_AEROSOL`. The first identifies
saturated bands and terrain occlusion. The second reports retrieval validity,
interpolation, water, fill and the two-bit aerosol level. These optional flag
planes do not filter reflectance.

L2SP can also supply the following [thermal layers](https://www.usgs.gov/landsat-missions/landsat-collection-2-surface-temperature).
Check each band's own fill code before using `DN * scale + offset`. A pixel
can have a valid reflectance and a missing temperature. The reader uses the
temperature coefficients from the MTL and the [Collection 2 intermediate scales](https://developers.google.com/earth-engine/datasets/catalog/LANDSAT_LC09_C02_T1_L2).
The signed layers have zero offset. Level-1 products and polar grids remain
outside this profile.

| Dataset | Fill | Quantity |
| --- | --- | --- |
| `ST_B10` | 0 | Surface temperature in K, stored as uint16 |
| `ST_QA` | -9999 | Temperature uncertainty in 0.01 K steps |
| `ST_CDIST` | -9999 | Distance to cloud in 0.01 km steps |
| `ST_ATRAN`, `ST_EMIS`, `ST_EMSD` | -9999 | Transmittance, emissivity and its standard deviation in 0.0001 steps |
| `ST_TRAD`, `ST_URAD`, `ST_DRAD` | -9999 | Thermal, upwelling and downwelling radiance in 0.001 W/(m² sr µm) steps |

## Reproduce the independent checks

The [fixtures](../tests/fixtures/optical) are synthetic subsets. Their identifiers
are test labels. No satellite acquisition or complete archive is represented.

1. Generate a uint16 array with width `1800 / resolution` and height
   `1440 / resolution`. Set the first pixel to zero. Elsewhere use
   `600 * bandNumber + 37 * x + 61 * y` with zero-based indices.
2. With Rasterio 1.5.2 and GDAL 3.12.2, write B02, B03, B04, B08, B09 and B11 using
   JP2OpenJPEG with reversible coding, quality 100, three resolutions and
   requested block sizes of 64 by 64. For `split.jp2`, repeat B08 with
   `NBITS=15`, `PLT=YES` and `TILEPARTS=RESOLUTIONS`. The browser test
   uses it in place of B08 and compares the same reference digest.
   For `precinct.jp2`, use B02 with 15 bits, PLT, 96 by 80 tiles, 16 by 16
   code blocks and `PRECINCTS={64,64},{32,32},{16,16}`. The tile boundaries
   cut through precincts. The same B02 digest must still match.
   Write SR_B4 and SR_B5 using tiled Deflate
   GTiff with 16 by 16 blocks, EPSG:32610, origin (500000, 4200000), pixel steps
   (30, -30) and no-data zero.
3. Open the SAFE product XML through GDAL SENTINEL2. Use bands 1 through 4 of the
   10 m subdataset, band 5 of the 20 m subdataset and band 2 of the 60 m
   subdataset. Read both Landsat files with GDAL GTiff. Compare each grid,
   hash each row-major little-endian uint16 array with SHA-256 and check the
   last pixel's reflectance against the declared coefficients.
4. Run `npx vitest run tests/geo-optical.test.ts tests/geo-satellite.test.ts` and
   `npm run browser:test -- browser-tests/geo-optical.pw.ts`. The shared
   [reference table](../tests/helpers/optical.ts) covers 116,640 samples.
   Boundary tests also check selective reads, cancellation, metadata conflicts
   and malformed tile indexes. These tests do not measure live network traffic.

For the [point grid control](../tests/fixtures/landsat-point), repeat the
30 m GeoTIFF settings with Rasterio's `AREA_OR_POINT=Point` tag and a
nearest-neighbor overview at factor two. Write zero-based row-major indices
for SR_B4. Repeat 1, 0, 21952, 55052, 23826 and 22280 along each QA_PIXEL
row with no no-data tag. These words exercise fill, clear water, cirrus,
cloud and shadow with the same center coordinates as the area grid.

For the additional point-grid controls, omit overviews and repeat the six
values per row in [the shared test](../tests/helpers/optical.ts) with the
types and fill codes above. For the 20 m JP2 controls, take the zero-based
row-major index modulo 12 for SCL, 101 for cloud probability and 3001 for
water vapor. Use two resolutions. The tests check byte values across a tile
boundary and distinguish a probability of zero from the missing class.

For real acquisitions use the `satellite-acquisitions` collection in the
[test corpus](https://github.com/PureJsImage/PureJsImage-corpus). It checks
Sentinel-2A T10SEG and Landsat 9 path 044 row 034 on June 25, 2024. The
Sentinel-2 acquisition uses one tile part per tile. The split-part check
above uses a generated file.
