# Measure ink on a scanned TIFF page with image-js

Use Node.js 24 in this directory. The example installs the published PureJsImage 0.22.0 and
image-js 1.7.0 packages. You can run it without installing the rest of this repository.

```sh
npm ci --ignore-scripts
npm test
node inspect.ts scans/ccittfax4.tif 2
```

Page 2 has two black squares. Each line gives the top-left corner as (column, row) and
the area of one connected region.

```text
(4, 5) 36 pixels
(32, 22) 100 pixels
```

Use page 1 to see only the smaller square. Swap in `scans/packbits.tif` or `scans/lzw.tif`
for the same pixels under different compression. The test checks the compression tags,
every pixel and both region measurements before and after a 90° clockwise rotation.
It also checks invalid pages, an oversized file and a one-pixel RGB image.

Copy [scan.ts](scan.ts) into a browser project to call `readPage(file, 2)` with a browser
`File`. This helper only accepts packed 8-bit grayscale output. It holds the whole selected
page in memory. See the [guide](https://purejsimage.com/guides/image-js/) for the input
limits and the threshold used to separate ink from paper.

The small TIFFs are synthetic. To regenerate them, run `node examples/image-js/scans/generate.ts`
from a full checkout with the root development dependencies installed. Only this optional step
uses Sharp to encode the fixtures.
