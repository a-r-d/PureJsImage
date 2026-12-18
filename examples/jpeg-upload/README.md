# Resize a JPEG and fit it into 500 KB

[Open this starter in StackBlitz](https://stackblitz.com/fork/github/PureJsImage/PureJsImage/tree/main/examples/jpeg-upload)
or copy this directory to an empty folder outside the repository.
For local use, run the commands below with Node.js 22.12 or newer.

## Browser

```sh
npm install
npm run dev
```

Open the local address and choose a JPEG. The page reports the encoded byte
count. The file stays local. Use the prepared `FormData` as the body of your
own POST request when you have an endpoint. Validate the upload on the server.

Try the [sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg)
(231,879 bytes, 1400x864). With the 500 KB limit the page should show
`Ready to upload 318616 bytes`. Your browser may produce a slightly different
count, but it should stay below 500,000 bytes. The page shows an error message
instead if the file is too large or no attempt fits.

## Node.js

After `npm install`, copy `upload.ts` to `upload.mjs`. It uses JavaScript syntax and runs in Node.js 22.
Pass the path to a JPEG. The script refuses to overwrite an existing output file.

```sh
node upload.mjs photo.jpg
```

Open `upload.jpg` and compare it with the original. The terminal prints the
encoded bytes, chosen quality and number of attempts. Both examples accept a
JPEG up to 12,000,000 bytes and 24 million pixels. They allow a smaller width
when quality 45 still misses the target. If no attempt fits, no file is written.

For a fixed bounding box instead, import `thumbnail` from `thumbnail.ts` in a
TypeScript project and pass JPEG bytes. See the [Node.js guide](https://purejsimage.com/resize-image-nodejs/)
and [interactive compressor](https://purejsimage.com/compress-image-before-upload/).
