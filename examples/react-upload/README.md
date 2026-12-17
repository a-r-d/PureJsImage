# Resize a JPEG before upload in React

[Try the React starter in StackBlitz](https://stackblitz.com/fork/github/PureJsImage/PureJsImage/tree/main/examples/react-upload?file=main.tsx)
or copy this folder outside the repository. To run locally, use Node.js 22.12 or newer.

```sh
npm install
npm run dev
```

Open the local address and choose a JPEG up to 12 MB and 24 megapixels.
Try the [sample image](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg)
with the 100 KB limit. Compare the byte counts and save the resized file.
The example makes no upload requests.

The worker runs `preparePhoto` from [photo.ts](./photo.ts) with PureJsImage 0.22.0.
Changing the file or limit stops the previous worker and removes its preview.
Use `result.photo` from [usePhoto.ts](./usePhoto.ts) as the processed File in
your own form. Validate the upload again on the server.

Run `npm run build` to typecheck and build the app.
See the [React upload guide](https://purejsimage.com/guides/react-image-upload/)
for the size limits, worker setup and integration steps.
