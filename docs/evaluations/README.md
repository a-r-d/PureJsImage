# Can a new user solve a task from the docs?

Give a fresh agent one [prompt](./tasks.md) and only the local documentation site. Record whether its first answer works with the installed package and which pages helped. The agent should never see this scoring guide, the verifier or other answers.

## Run a comparison

1. Build the docs with `npm run docs:build` and serve `benchmark/.tmp/docs-site` on localhost. Start each run at `/docs/`. To compare two versions, repeat the same prompts against each build with the same model, tool permissions and time limit.
2. Start a new context for every task. Give it read access to the local site only. Save the answer verbatim as `<task>.md` and record the requested paths, HTTP errors and elapsed time. If the site fails to load, fix the setup and rerun.
3. Review the answer before executing it. The verifier imports the code with your permissions. Run it in a disposable, network-disabled environment without secrets. Reject unexpected imports, filesystem or network access. Never feed unreviewed replies into CI.
4. Score the first attempt. Record any later success after a hint or edit separately. Use several independent runs per task before drawing a conclusion about either build.

## Check the code

Use Node.js 24 and the repository’s installed development dependencies. Save answers under `.tmp/docs-answers/`. Run the verifier from the repository root with a separate installation of 0.21.0 so the checkout cannot supply unreleased APIs. Skip the install if you already have a consumer directory.

```sh
npm install --prefix .tmp/docs-consumer --ignore-scripts --no-audit --no-fund purejsimage@0.21.0
node docs/evaluations/verify.ts thumbnail .tmp/docs-answers/thumbnail.md .tmp/docs-consumer
node docs/evaluations/verify.ts upload .tmp/docs-answers/upload.md .tmp/docs-consumer
node docs/evaluations/verify.ts badge .tmp/docs-answers/badge.md .tmp/docs-consumer
```

The verifier bundles each answer in memory and uses Sharp to decode the output. The browser task uses a browser bundle and a Node.js `File`. A pass here does not verify browser UI behavior. The JPEG cases use the [same photo](../../docs-astro/public/assets/readme/whole-slide-viewer.jpg) plus a small EXIF-rotated image.

| Task | Required evidence |
| --- | --- |
| thumbnail | Verifier passes. Check quality 82, both requested library limits and no disk access. The sample should be 320 × 197. |
| upload | Verifier passes. Check `encodeToSize`, quality 90 down to 45, 640-pixel fallback and no Node-only imports or globals. The photo falls back to 640 × 395. Noise at the minimum width must raise `LIMIT_EXCEEDED`. |
| badge | Verifier passes. Check that only PNG is registered. Samples from the centered crop must preserve transparent, translucent and opaque pixels. |
| similarity | The answer declines to use the development import in 0.21.0. Check the installed `package.json` exports and compare the versioned docs with the development page. |
| drawing | The answer keeps a drawing surface such as Canvas and passes pixels through `fromCanvas()`, `fromImageData()` or `fromRaw()` to a registered PNG encoder. |

Give one point for each task that meets its row **and** cites a local page supporting the answer. Check citations against the same build. A valid URL alone earns no credit. A failed run should identify the first missing step, incorrect call or unsupported claim so an editor knows what to fix.

| Docs revision | Model and attempt | Task | Paths used | First answer (0 or 1) | Seconds | First failure |
| --- | --- | --- | --- | --- | --- | --- |
| | | | | | | |

## First run on December 12, 2026

Five fresh agents each started at the new local `/docs/` page with one prompt. The three code answers passed as submitted with npm 0.21.0. Both decisions matched the published package. All 32 cited paths resolved on the same build. The table lists a useful page for each task and the number of paths the answer cited.

| Task | First answer | Cited paths | Evidence |
| --- | --- | ---: | --- |
| [Thumbnail](https://purejsimage.com/docs/input-limits/) | Pass | 7 | The sample produced a 320 × 197 JPEG. Both input limits rejected oversized files. The rotated photo stayed upright at its original size. |
| [Upload](https://purejsimage.com/docs/api/encode-to-size/) | Pass | 7 | A real browser File yielded 87,677 bytes at 640 × 395. An image that could not fit raised `LIMIT_EXCEEDED`. |
| [Badge](https://purejsimage.com/docs/api/resize/) | Pass | 8 | The 64 × 64 center crop preserved transparent, half-transparent and opaque pixels. |
| [Similarity](https://purejsimage.com/docs/api/perceptual-hash/) | Pass | 6 | The agent declined the import. The installed package has no `./similarity` export. |
| [Drawing](https://purejsimage.com/docs/api/from-canvas/) | Pass after rubric correction | 4 | The agent kept Canvas for drawing. A PNG saved with `fromCanvas()` reproduced the canvas pixels, including translucent edges. |

The original drawing rubric listed two longer ways to pass pixels to the encoder. We added the direct `fromCanvas()` route after checking it in Chrome, Firefox and WebKit. The answer stayed unchanged. We also ran the upload answer in all three engines.

This was one trial per task on the pre-merge build. We did not measure time, capture the model revision or run the old site as a control. Use these results to choose regression cases. To measure improvement, repeat the comparison above and include first-time human readers.

## Check the examples on the website

Run `npm run build`, then `npm run docs:examples` to execute the Node.js examples against the checkout. Use `npm run docs:examples -- --published .tmp/docs-consumer` to check released examples against the separate npm install above. Unreleased examples always run against the checkout. This check catches exceptions, missing output and empty files. The task verifier checks specific image properties.

Run `npm run browser:test -- docs.pw.ts docs-examples.pw.ts` with the repository’s browser fixtures installed to test the navigation, copied code, Markdown downloads and browser examples.
