# Terrain and elevation grids

Open one band with the [geo raster API](geo-architecture.md). Each reader exposes a
dataset named `grid`. A pixel read returns the native values described below. Apply
the band's scale and offset after excluding missing values.

```ts
import { BlobSource } from 'purejsimage/geo/browser'
import { surferReader } from 'purejsimage/geo/readers/surfer'

export async function readCorner(file: File) {
  const doc = await surferReader.open({
    primary: { id: 'topography', name: file.name, source: new BlobSource(file) },
  })
  try {
    const dataset = await doc.openDataset('grid')
    const view = dataset.createView({
      levelId: dataset.descriptor.primaryLevelId,
      spatialDimensions: ['x', 'y'],
      nonSpatial: [],
      sourceBands: [0],
    })
    for await (const tile of view.readPixelRegion({
      region: { x: 0, y: 0, width: 2, height: 2 },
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

## Choose a reader

Append the entry name to `purejsimage/geo/readers/`. The explicit `all` entry exports
these readers in `geoReaders`. Supply the original file name for detection, especially
for `.gxf`, `.isg` and `.mem`. The two `.ter` formats have different signatures.

| Entry | Export | Tested profile | Files |
| --- | --- | --- | ---: |
| `surfer` | `surferReader` | DSAA text and DSRB version 1 float64, DSBB float32. One unrotated grid. The blank marker is available as nodata. | 3 |
| `grass-ascii` | `grassAsciiReader` | Six fields in north, south, east, west, rows, cols order. Integer samples include negative values. No null declaration. | 1 |
| `gxf` | `gxfReader` | Plain text or fixed-width base-90 values and runs, default scan order and zero rotation. | 2 |
| `isg` | `isgReader` | Gravimetric ISG 1.0 with regular cell bounds in degrees, heights in meters and a float32 nodata marker. | 1 |
| `leveller` | `levellerReader` | Version 6 with a float32 height field at the end. The height scale is the world spacing. | 1 |
| `terragen` | `terragenReader` | Square SIZE, SCAL and ALTW chunks. The band scale and offset convert signed 16-bit values to meters. | 1 |
| `jdem` | `jdemReader` | Fixed-length mesh rows. The reader converts decimeters to float32 meters and uses the Tokyo datum. | 1 |
| `dted` | `dtedReader` | Level 0, 121 by 121 posts on WGS 72 or WGS 84. The reader checks profile numbers and checksums. Missing columns and void posts use -32767. | 2 |

GXF follows the [base-90 encoding on pages 8 and 9](https://pubs.usgs.gov/of/1999/of99-514/grids/gxf.pdf#page=8).
The compressed dummy code produces the float32 representation of -10¹². As in the
GDAL reference, this value has no separate validity mask. Custom dummy codes are unsupported.

DTED, Terragen and Leveller transforms map integer indices to sample points. The other
transforms map pixel corners. Terragen and Leveller use a positive Y step. Only DTED and
JDEM identify a geographic CRS in this implementation. The ISG example names an ellipsoid.
The reader leaves its datum unknown. GXF projection text is not interpreted.

## Access and memory limits

Binary Surfer, Terragen and Leveller read just the selected row spans after parsing
the header. Leveller searches up to 512 tags with header offsets up to 1 MiB.
The shared array reader limits each read block to 64 MiB and 32 rows. DTED reads
the complete tile to check each available column, at most 34,162 input bytes.

The text readers load up to 16 MiB of input and buffer up to 4,194,304 cells.
The largest float64 plane takes 32 MiB in addition to text and parser storage.
A small crop still incurs this opening cost.

## Verify the 12 reference files

Use [the same corpus revision as the compatibility run](scientific-corpus-expansion.md#reproduce).
With dependencies installed in adjacent checkouts, fetch only the files for these readers.

```sh
cd ../PureJsImage-corpus
npm run --silent corpus -- list --domain geo |
  awk '$2 ~ /^(surfer|grass-ascii|gxf|isg|leveller|terragen|jdem|dted)$/ { print $1 }' |
  while read -r id; do npm run corpus -- sync --case "$id" || exit 1; done
cd ../PureJsImage
node scripts/check-terrain-grids.ts ../PureJsImage-corpus
```

The [checker](../scripts/check-terrain-grids.ts) verifies each input SHA-256 before
opening it. The 12 files contain 37,170 cells. To reproduce the independent digests,
open each input under its original name with Rasterio 1.5.2 and GDAL 3.12.2.
Read the first band with `read(1)` without scaling. Serialize it in row-major order
with the band's native sample type and little-endian byte order. Append the bytes of
`read_masks(1)` in the same order, using 0 for invalid and 255 for valid. Hash the
concatenation with SHA-256. Record dimensions, type, nodata, scales, offsets,
the first six affine coefficients and the `AREA_OR_POINT` tag separately.
For point grids the checker moves the GDAL corner origin half a cell along each axis.

The [unit tests](../tests/geo-terrain-grids.test.ts) and
[browser tests](../browser-tests/geo-terrain-grids.pw.ts) use generated grids and run offline.

## Remaining work

After the NetCDF changes, 50 geospatial datasets remain unsupported. The largest
groups are RMF (six), HFA and NITF (five each) and BAG (four). Three NetCDF-4 files
still need work. Two have data in subgroups without the dimension ID links used
by the reader. The older grouped file lacks `_NCProperties`.

Before testing GTX, address the comparison in the
[corpus mask checker](https://github.com/PureJsImage/PureJsImage-corpus/blob/99a2387a031266f69f7416bb57d15d326d830fca/src/purejsimage/regions.ts#L245-L269).
The `hydroc1.gtx` reference preserves the metadata value -88.8888, while the
float32 cells store -88.88880157470703. Compare the original marker as metadata
and round it to the sample type when computing validity. The current exact
comparison cannot satisfy both checks. This batch leaves GTX unsupported.
