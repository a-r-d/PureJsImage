# Geo browser showcase

## Quick Answer

The `/geo/` documentation page opens COG and GeoZarr sources through the public `purejsimage/geo`
package. It reads bounded viewports in a worker and reports the source access measured by each
reader. A static section shows a Sentinel-2 image and the STAC code that read it. PureJsImage
Atlas provides the larger catalog and project workflow.

## Public package boundary

The showcase client and worker import only these documented package entry points:

- `purejsimage/geo`
- `purejsimage/geo/browser`
- `purejsimage/geo/readers/geotiff`
- `purejsimage/geo/readers/geozarr`

The browser entry exports portable memory, Blob, and HTTP Range source adapters. Format readers stay
in explicit reader subpaths. The page does not import `src/geo`, TIFF parser files, Zarr substrate
files, or scientific reader internals.

## Deterministic examples

The docs build generates a small time/band/Y/X GeoZarr v3 pyramid from
`scripts/geo-showcase-fixtures.ts`. It also copies the deterministic rotated, tiled GeoTIFF with a
SubIFD overview from `tests/fixtures/cog/showcase-subifd-deflate-rotated.tif`. The browser test server
serves both fixtures with exact byte-range responses.

The featured COG is the `N082E280_2019_6IN_cog.tif` leaf-off ortho from Kentucky From Above. It is a
10,000 by 10,000 pixel, four-band, seven-level JPEG COG in EPSG:3089. The Kentucky Division of
Geographic Information publishes the source under CC BY 4.0. The preset uses the documented Atlas
display mappings: RGB bands `[0, 1, 2]` and color infrared bands `[3, 0, 1]`. The demo does not infer
an NIR band from component count. Normalized difference uses the curated NIR and red pair. The page
opens this source automatically at overview level 3 so the first viewport has room to pan.

The terrain preset is a public-domain U.S. Geological Survey 3DEP 1 metre DEM for Grand Canyon
National Park. It is a 10,012 by 10,012 pixel, single-band Float32 COG with six levels in EPSG:26912.
The preset opens a populated part of level 3 and identifies band 1 as metre elevation for Hillshade,
statistics, and line profiles. Normalized difference is disabled because the source has one band.
The initial elevation preview applies viewport-local auto contrast after excluding the DEM nodata
sentinel. The visible display badge reports the active elevation range and the number of hidden
nodata pixels, so a valid terrain read cannot collapse into an unexplained white canvas.
Zooming in follows the visible data footprint when the current overview includes empty coverage.
An intentionally empty pan is rendered in a dark neutral color and reports that the viewport has no
data instead of looking like a successful blank image.

The viewport uses an indeterminate progress indicator because one bounded GeoTIFF region read does
not expose false byte-level completion percentages. It reports the current metadata, viewport, or
analysis stage, elapsed time, and a visible Cancel action. Existing imagery remains visible while a
new viewport is being read.

Cached reads wait briefly before showing the loading overlay, which avoids a flash for work that
finishes immediately. The status says when a viewport came from cache without network transfer.
Pan and zoom controls become disabled at their boundary, and keyboard or drag attempts that cannot
move the viewport report that no change occurred without starting another worker read.

The GeoZarr public preset is Pangeo's TCI pyramid on Source Cooperative. That store currently uses
newer v1 convention metadata. The package's v0.1 reader reports the unsupported transform boundary
instead of claiming compatibility from a successful metadata response. Public sources are optional.

## Sentinel-2 example

The `#satellite` section is static. It shows a 720 by 480 JPEG of the salt ponds near Newark and
Fremont, California, and a TypeScript example for the same read. The page makes no STAC or
archive request when it loads.

`scripts/render-sentinel2-showcase.ts` made the image. It searches Earth Search for
`S2B_10SEG_20240627_0_L2A` and opens the `visual` asset, the 8-bit true color COG, through
`openStacAsset`. It reads the native 1,440 by 960 pixel window at x 7776, y 4480 and checks the asset
grid before reading. Then it resizes the window with Lanczos-3 and encodes it with the PureJsImage
JPEG codec. The read touches four 1024 by 1024 tiles and fetched 9,961,473 bytes of the 351,412,341
byte object. Run it again with:

```sh
node scripts/render-sentinel2-showcase.ts
```

The script needs network access. No test runs it. The homepage gallery and the page credit the
image as "Contains modified Copernicus Sentinel data 2024".

## Limits and failure behavior

- A viewport or analysis output admits at most 196,608 decoded pixels. Hillshade may read a
  one-pixel source border around that output, up to 198,404 pixels, to calculate edge gradients.
- The showcase admits range-backed TIFF objects up to 256 MiB and keeps decoded-region limits
  separate from the remote object size.
- The browser sends remote requests directly. There is no arbitrary server proxy.
- Remote TIFF and Zarr objects must support CORS and valid byte ranges. The TIFF source can use a
  HEAD `Content-Length` when CORS hides `Content-Range`; every data response must still be HTTP 206
  with the requested byte count.
- Cancellation reaches source reads, format decoding, and package-native analysis.
- Source URLs, metadata, and diagnostics are assigned as text. They are not injected as HTML.
- Coordinate transformation remains caller supplied. The showcase does not load a projection engine.
- The capability table reads the compact generated geo manifest. It does not maintain a second set of
  support claims.

## Analysis scope

Band mapping, normalized difference, hillshade, point samples, regional statistics, and line profiles
operate on the current viewport. A whole-source analysis is not implicit. Target-grid and reprojection
APIs use the same public geo grid contract and require explicit output limits and, for cross-CRS work,
an explicit coordinate transform provider.
