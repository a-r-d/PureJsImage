# Crop an avatar and resize a JPEG in the browser

[Open in StackBlitz](https://stackblitz.com/fork/github/PureJsImage/PureJsImage/tree/main/examples/migrations/playground?file=recipes.ts)
or copy this directory into an empty folder. With Node.js 22.12 or newer,
start the local server and open the URL it prints.

```sh
npm install
npm run dev
```

Both recipes run with PureJsImage 0.22.0. Jimp and Sharp are not installed.
The included JPEG is the 1400 × 864 whole-slide viewer screenshot from the
two migration guides. Compare the results or choose a JPEG from your device.
The page processes files locally and accepts up to 12 MB and 24 megapixels.

- The [Jimp avatar port](https://purejsimage.com/guides/migrate-from-jimp/)
  crops the center to 128 × 128 pixels. It enlarges small photos.
- The [Sharp preview port](https://purejsimage.com/guides/migrate-from-sharp/)
  keeps the whole picture inside 480 × 320 pixels. The sample becomes 480 × 296.
  A smaller photo keeps its original size.

Edit `recipes.ts` to try a different size or quality. The Node.js guides return
buffers. Here both calls use `toBlob()` so the browser can display and save
each JPEG.
