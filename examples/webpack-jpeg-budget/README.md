# Set a JPEG size limit in webpack 5

Use Node.js 24.16 or later. Copy this folder outside the repo, open the copy
in a terminal and run these commands.

```sh
npm install
curl -fsS https://purejsimage.com/assets/readme/whole-slide-viewer.jpg -o photo.jpg
npm run build
node -p "require('node:fs').statSync('dist/photo.jpg').size"
npm test
```

The 150,000-byte limit produced a 146,786-byte JPEG from the 231,879-byte
sample. Both files display at 1400 × 864. Run `npm run build -- 100000`
to see the build fail. A failed build can leave old files in `dist`.
Deploy only after a successful build.

To use the [recipe](https://purejsimage.com/guides/webpack-jpeg-budget/)
in an existing TypeScript build, install `minimizer-webpack-plugin@5.16.1` and
`purejsimage@0.21.0` as dev dependencies. Copy [jpeg-budget.ts](./jpeg-budget.ts)
and add `jpegBudget(150_000)` to the minimizers in your production configuration.
See [build.ts](./build.ts) for the full example. Keep your project's asset
filenames and entry points.

- The check covers emitted `.jpg` and `.jpeg` files. Inline images and files
  copied after minimization are outside its scope.
- Use standard web photos up to 12,000,000 bytes and 24,000,000 pixels.
  Files within budget pass through with all metadata after a header check.
  Remove private metadata beforehand.
- Oversized files get up to ten JPEG attempts at qualities 45 to 90. This
  applies EXIF orientation, keeps compatible ICC profiles and drops EXIF.
  It never resizes. Check the result visually before publishing.
- The budget is part of the cache key. Update `getMinimizerVersion` if you
  change the recipe or the codec version.

`npm test` typechecks the example and runs production builds in temporary
folders. Only the tests use Sharp to make fixtures and read the output.
