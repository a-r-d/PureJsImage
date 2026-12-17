# Developer adoption and organic search

The first goal is for a developer to find a specific solution, run it with a
real file and keep it in a project. The second is to learn which jobs keep
bringing developers back. Changes to the library should follow evidence of
missing functionality, high memory use or poor output on those jobs.

## Baseline and measurement

Start the experiment clock on deployment. Save the deployment date, commit and
exact URL in the experiment log. Keep private analytics exports outside git.

- The [npm download count](https://api.npmjs.org/downloads/point/2026-11-13:2026-12-10/purejsimage)
  was 15,661 from November 13 to December 10, 2026, compared with
  [16,721 in the previous 28 days](https://api.npmjs.org/downloads/point/2026-10-16:2026-11-12/purejsimage).
  CI and repeated installs can affect these counts. Do not use them to count users.
- On December 12 the [sitemap](https://purejsimage.com/sitemap-index.xml) listed
  35 unique URLs. The raw pixels, guides, demo and API URLs returned HTTP 200
  with matching canonical URLs. The [robots file](https://purejsimage.com/robots.txt)
  allowed crawling. Check indexing separately in Search Console.
- Before drawing conclusions, check the domain and HTTPS URL-prefix properties
  in [Search Console](https://search.google.com/search-console). Confirm the
  sitemap was read and inspect the indexed URL and Google-selected canonical for
  each guide. Save the Pages and Queries exports for the same complete 28 days.
  Split brand variations such as PureJsImage and pure js image from task queries.
  Keep unreported queries separate. Record clicks, impressions and position by page.
- In GA4 use landing page and session source/medium, filtered to organic search.
  Keep first-user acquisition separate. Record sessions, engaged sessions and
  distinct sessions with a sample result, successful copy or project link click.
  Check the same URL with direct, referral and search traffic separately.
- For actual adoption, review new public projects importing the package, repeat
  releases of dependents and voluntary reports of use. Exclude forks, mirrors,
  lockfile-only mentions and our own projects. Record a link, task and date for
  each independent example. Never add telemetry to the package.

## Find developers through the tools they use

The [integration packages](integrations.md) let people add image processing to
Jimp, Express, Uppy, Node-RED, webpack, Vite or Astro. Each package
has a local example, a README and a page under
[/integrations/](../docs-astro/src/pages/integrations/).
Keep the core examples available for people who want to assemble their own pipeline.
After each release, test the npm instructions and add the registry link. Check
the host project's listing rules before asking for a listing.

On December 15, 2026, we published version 0.1.0 of
[Jimp WebP](https://www.npmjs.com/package/@purejsimage/jimp-webp),
[Express](https://www.npmjs.com/package/@purejsimage/express),
[Uppy](https://www.npmjs.com/package/@purejsimage/uppy) and
[Node-RED](https://www.npmjs.com/package/@purejsimage/node-red).
All four installed with PureJsImage 0.24.0 in fresh projects. The tarballs
matched the [tested commit](https://github.com/PureJsImage/PureJsImage/commit/5bed788d503a2bc59df96514acbed251aa1c4455)
and all 32 consumer tests passed. Exclude these verification installs from
counts of independent projects.

Later that day, we released version 0.1.0 of
[webpack](https://www.npmjs.com/package/@purejsimage/webpack),
[Vite](https://www.npmjs.com/package/@purejsimage/vite) and
[Astro](https://www.npmjs.com/package/@purejsimage/astro).
The [same commit](https://github.com/PureJsImage/PureJsImage/commit/697eb7a23577f9e4fedade718cd426113bfcbac3)
updated the READMEs and npm search keywords for Jimp WebP, Express, Uppy and
Node-RED in version 0.1.1. Core stayed at 0.24.0.

On December 16, 2026, we published Astro, Vite and webpack 0.1.1 and
Jimp WebP, Express, Uppy and Node-RED 0.1.2. All seven support PureJsImage
0.25.x and 0.24.x. The seven npm downloads matched the tested tarballs
byte for byte. Fresh installs resolved PureJsImage 0.25.0.

Start a separate 28-day baseline for each release. Repeat at 56 and 84 days.
Save the date range, package version, evidence link and any missing data.

| Question | Measurement |
| --- | --- |
| Which packages get installed? | Query npm downloads separately for each scoped name and for `purejsimage`. A single installation can fetch both. Never add these counts together or subtract them to estimate direct users. |
| Who uses them in an application? | Verify a public import and a real call site. Count each independent application once and record which packages it uses. Exclude our own workspaces, demos, tests, forks, mirrors and lockfile mentions. |
| Who distributes them? | Inspect the published manifests of third-party npm dependents for direct runtime dependencies. Exclude all first-party packages, including every `@purejsimage/*` dependent of core. Keep this count separate from applications. |
| Do people keep using them? | Recheck each project after 28 and 84 days for an active integration, a repeat release or a version upgrade. Record removals and unknowns separately. |
| Where do visitors come from? | Compare directory referrals, npm referrals and organic search by package page. Track directory acceptance separately. A missing referrer leaves the source unknown. |
| Can readers finish the task? | Compare engaged visits and available example and source clicks with the number of landing sessions. Repeat each example from an empty project. Count reproducible bug reports, fixes and voluntary confirmations of successful use separately. |

Keep all measurement outside the runtime. Use recurring setup problems and
verified usage to revisit the [next package ranking](integration-roadmap.md).

## Search topics and experiments

Treat every query as a hypothesis. A developer's question can establish a use
case. It cannot establish search volume. Follow the [Google Search starter
guide](https://developers.google.com/search/docs/fundamentals/seo-starter-guide)
for titles, internal links and useful content. Keep related variants together.

| Task and possible query | Primary destination | Result to verify | Next decision |
| --- | --- | --- | --- |
| Compress a JPEG to 500 KB before upload in JavaScript | [Upload guide](https://purejsimage.com/compress-image-before-upload/) | Decode the saved image and check its byte count. Show failure when the target cannot be met. | If many people try the sample but skip the code, test a short form integration above the detailed example. |
| Resize an image in Node.js without native modules, resize a Buffer in Lambda | [Thumbnail guide](https://purejsimage.com/resize-image-nodejs/) | Compare file, Buffer and binary handler output locally. | If deployment questions recur, publish a tested deployment example with costs and runtime versions. |
| Turn an RGBA Uint8Array into PNG, resize Canvas ImageData | [Raw pixels](https://purejsimage.com/raw-pixels/) | Export a PNG, verify pixel values and copy a working example. | If stride, alpha or color space is confusing, add a small before and after example. |
| Convert an image in a Web Worker, keep the UI responsive | [Browser guide](https://purejsimage.com/guides/#browser) | Show transfer ownership, cancellation, measured input lag and output parity. | Build a standalone example if worker queries or support requests justify it. |
| Crop a profile picture, reduce a transparent PNG | [Recipes](https://purejsimage.com/guides/#recipes) | Compare focal point and automatic crops, or lossless and palette output on the same file. | Promote the most requested task after validating the quality tradeoff. |
| Migrate from Jimp or Sharp in Node.js | [Jimp guide](https://purejsimage.com/guides/migrate-from-jimp/) and [Sharp guide](https://purejsimage.com/guides/migrate-from-sharp/) | Compare crop, dimensions, transparency and output metadata. | Use the [Jimp comparison](jimp-parity.md) to prioritize reported blockers. |
| Sharp linux-x64 or linux-arm64 module error on AWS Lambda | [Lambda packaging](https://purejsimage.com/blog/sharp-aws-lambda/) | Test the ZIP locally with the documented event. | Separate packaging questions from measured performance on AWS. |
| Phone photo rotated after resize, PNG turns black as JPEG | [Orientation](https://purejsimage.com/blog/sideways-phone-photos/) and [transparency](https://purejsimage.com/blog/transparent-png-to-jpeg/) | Check the crop and corner pixels in a second decoder. | Link the relevant fix from any guide where the same error recurs. |
| Draw a text watermark in Node.js | [Watermark guide](https://purejsimage.com/guides/text-watermark/) | Check position and clipping on a sample JPEG with a local font. | Collect missing font and layout features before expanding text support. |

Two examples of the problems behind the first guides are [client-side
compression](https://stackoverflow.com/questions/14672746/how-to-compress-an-image-via-javascript-in-the-browser)
and [native image module deployment on Lambda](https://stackoverflow.com/questions/78987391/how-to-use-sharp-in-aws-lambda-function-i-keep-getting-errors-node-js-for-im).
Developers who already have a working native installation may prefer it.
Compare the same dimensions, orientation, output quality, memory and cold
start before recommending a migration.

## Site events

The existing site tag can receive seven actions on the home page, guides, raw
pixels, EXIF test, upload and resize pages and the blog articles. The
[allowlist](../docs-astro/src/scripts/recipe-events.ts) contains the exact paths.
Task filtering stays in the browser. Never send search terms to analytics.
Custom parameters contain the allowlisted page path only. Keep image contents,
file names, sizes, clipboard text, form values and exceptions out of the events.
A sample result on the upload page counts only when the built-in sample was used.
The file picker works without analytics. The JPEG XL tools keep analytics off.

| Event | When it counts |
| --- | --- |
| `demo_success` | A user changes the pixel demo and receives a new PNG, or compresses the built-in JPEG and the preview decodes. Initial renders do not count. |
| `install_copy` | The clipboard accepts the installation commands. |
| `example_copy` | The clipboard accepts a recipe or example command. |
| `npm_click` | A visitor follows a package link. |
| `github_click` | A visitor follows a project link, including examples or issues. |
| `starter_click` | A visitor chooses one of the StackBlitz starters. Check a clean import separately. |
| `fixture_click` | A visitor chooses the EXIF test archive. This cannot confirm a completed download or a test run. |

After deployment verify each action in the site's analytics debug view with a
sample, then exclude the test session. Do not count automatic outbound clicks
again. Divide sessions with at least one action by eligible landing sessions
on that page. Keep each action separate. Report counts alongside ratios.
A copy or a click cannot tell us if the package ran successfully.

## Distribution and feedback

1. **First week.** Run each starter from a clean folder against the published npm
   version. Link the task from the homepage, guides, README and machine-readable
   guide. Check mobile layouts, keyboard navigation and working links. Check
   that the README appears on npm after the next release. Recheck the sitemap
   and indexing for new pages. The build already generates the sitemap and the
   Pages workflow submits URLs to IndexNow when configured.
2. **Weeks two to four.** Look for recent unresolved questions with a precise
   input, desired output and deployment constraint. Read the thread, project
   rules and accepted workarounds. Reproduce the problem with a public fixture.
   Offer a direct fix in the existing tool first when available. Mention the
   maintainer relationship and limits if a PureJsImage example genuinely adds
   value. Keep drafts private for review. Avoid duplicate replies, cross-posts,
   unsolicited promotion, closed discussions and unsupported format promises.
   Ask willing users what they ran, where it failed and whether they kept it.
3. **Days 28 and 56.** Compare complete 28-day windows for existing pages. For a
   new guide use its first 28 days as baseline. If impressions are scarce, first
   examine indexing and query coverage. If impressions increase but clicks stay
   flat at similar positions, test one title or first answer. If readers reach
   the page but do not complete a task, reproduce the first failure on mobile
   and in a fresh project. Below 20 organic sessions per page, report counts
   and collect examples of friction before ranking conversion rates.
4. **Days 57 to 90.** Pick one follow-up from repeated questions, search queries
   and independent usage. Prioritize a tested framework example or migration
   path over another broad comparison page. For each migration document the API
   mapping, unsupported operations, input limits and a reproducible comparison.
   Ask for permission before featuring a user's project. Keep one canonical guide
   per job and merge overlapping pages if they attract the same queries.

## Experiment log

| Change | Status | Evidence needed next |
| --- | --- | --- |
| Raw pixels and Canvas | Available in 0.21.0 | Check queries and user-initiated saves or copies. |
| JPEG upload and Node thumbnail guides, links and site events | Shipped December 12 in [#39](https://github.com/PureJsImage/PureJsImage/pull/39) and [#40](https://github.com/PureJsImage/PureJsImage/pull/40) | Verify event receipt in Analytics. Keep automated sessions out of counts. |
| Homepage task finder, guides and blog with RSS | Deployed December 12 at [e033d953](https://github.com/PureJsImage/PureJsImage/commit/e033d9530af8a6fae697e6011ae4ee20297fba38) | Compare each new landing page with its first 28 days. |
| Community support | Initial replies sent by the maintainer | Follow up on reproducible problems. Keep drafts and contact history private. |
| [Migration playground](../examples/migrations/playground/), [React upload](../examples/react-upload/) and [server examples](../examples/image-endpoints/) | Merged in [#43](https://github.com/PureJsImage/PureJsImage/pull/43). Both StackBlitz links resolve. | Test the first interaction inside StackBlitz after a clean install. A successful link check only verifies the URL. |
| [EXIF test kit](../docs-astro/src/pages/exif-orientation-test.astro) and [browser experiment](../docs-astro/src/pages/blog/browser-exif-orientation.astro) | Merged in [#43](https://github.com/PureJsImage/PureJsImage/pull/43) | Compare the ZIP and CSV with the repository files and try the CSS toggle in the target browser before citing results. |
| [Method links](../docs-astro/src/pages/api.astro) | Checked six common methods on phones and desktops, with and without scripts | Use a method link in a relevant answer. Check that the reader can reach a runnable example even with the reference filtered. |
| [WebP in Jimp](../examples/jimp-webp/) | Read, resized and wrote images with Jimp 1.7.0 and 2.3.0 | Try the [package](../packages/jimp-webp/) in an existing Jimp project and record any setup or compatibility issues. |
| [Worker upgrade](../examples/worker-upgrade/) | Compared 0.17.0 and 0.21.0 in Miniflare. Measured peak memory separately in Node.js. | Ask for one independent run with the same input and settings before extending the comparison. Keep deployed Worker measurements separate. |
| [JPEG byte limits in webpack](../examples/webpack-jpeg-budget/) | The same 1400 × 864 input passed a 150,000-byte cap and failed a 100,000-byte cap with a warm cache. | Check whether an existing build can adopt the rule alongside its other minimizers. Record the webpack version and any setup errors. |
| [Nifra backend](../examples/nifra/) | Tested orientation, transparency, size limits and cache validation in the 5.19.0 router | Recheck format negotiation before offering the example upstream. This release chooses WebP even for `image/webp;q=0`. |
| [Astro image service](../examples/astro-image-service/) | Tested two thumbnail sizes in the production Node server with native addons disabled. The build still uses Sharp. | Compare the HTML dimensions with the JPEG after replacing the source. Include a portrait and a height that rounds to half a pixel. |
| [Deno and Supabase](../examples/deno-supabase/) | Ran the signed-in upload handler with local Auth and Storage responses, including rate limits. | Verify storage policies in a real project. Confirm that one user cannot read or replace another user's files. |
| [Node-RED](../examples/node-red/) | A local flow reduced a 231,879-byte photo to 87,677 bytes. An impossible limit stopped the photo at the error output. | Have a new user import the flow and connect an existing camera or file node. Record setup steps that need administrator access. |
| [Finding similar photos](../examples/recipes/find-duplicate-images.ts) | The browser example compares images on the device. Saved Jimp hashes require a separate index. | Try labeled pairs from a real collection. Record false matches and missed copies before choosing a threshold. |
| [Local Worker migration tests](../examples/worker-upgrade/README.md#test-a-migration-from-patched-codecs) | The development checkout passes a 48 MP progressive JPEG, two malformed PNG cases and both WebP table limits in workerd. | Replay the application's own files and measure concurrent requests before removing its patches. |
| [JPEG thumbnail study](../benchmark/ordinary/jpeg-2026/) | 100 isolated trials use five published libraries and two encodings of one photo. | Invite a repeat on a different CPU. Compare new machines separately and check hashes first. |
| [Canvas crop measurements](../docs-astro/public/fixtures/exif/crop-results.csv) | Linux Playwright WebKit differed on 18 of 24 partial crops. Drawing with a negative offset matched the reference on all three engines. | Check a physical iPhone with both a scaled and an original-size crop. |

The migration, Worker, webpack and Nifra examples landed in
[#44](https://github.com/PureJsImage/PureJsImage/pull/44). The Astro, Deno and
Node-RED examples use 0.22.0. The similarity example uses the `purejsimage/similarity` entry point in
0.22.0.

For each review record the URL, window, source, counts, one observation, one
change and the next review date. Mark inaccessible reports as unknown. Keep
the observations separate from proposed explanations.

## Earn references by solving a specific problem

Use the Search Console Links export as a baseline. Group existing references
by domain and inspect which pages they link to. Keep the export and the
outreach log private. Count a new reference when a relevant page outside
the project actually links to the example. Record the source, destination,
first observed date and reason for inclusion. Check the live page after a
merge. A submission, directory mirror or draft has a separate status.

| Reader | Contribution to offer | How to verify it |
| --- | --- | --- |
| Developers debugging a browser crop | Eight reusable JPEGs, a side-by-side CSS comparison and Canvas results | Download the ZIP, compare tags 2 and 6, and rerun the [three-engine test](../scripts/measure-browser-orientation.ts). |
| Upload library maintainers | Show why input limits and output limits differ, including retries | Send the 232 KB sample to a mock uploader with a 100 KB output cap. Retry without encoding twice. |
| Framework cookbook readers | A build-time size limit or an upload endpoint with byte and pixel limits | Check the success case, impossible limit and oversized request. Follow that project's contribution process. |
| Format and scientific tool directories | A scoped reader or writer entry with its public test data and version | Reproduce the example with the installed package and a second implementation. Include limitations and warnings. |

Start with the smallest useful change. Ask the editor when scope is unclear,
disclose the maintainer relationship and skip duplicate submissions. Only
offer links that help the reader repeat the result. Track accepted references,
referral visits, starter clicks and verified downstream use separately. Some
sites omit the referrer, so a missing referral cannot rule out visits.

## What to publish next

- **Guides** answer a task. Check the browser starter on StackBlitz after merge,
  then use the [Uppy integration](https://purejsimage.com/compress-image-before-upload/#uppy)
  to show upload limits and retry behavior. Verify the actual file that reaches
  the uploader. For a static site generator, show how to build a responsive
  image set and use each output's measured width in the HTML.
- **The [blog](https://purejsimage.com/blog/)** answers a question with a
  reproducible experiment. The first articles cover JPEG file size,
  EXIF orientation, browser decoding, transparency and Lambda packaging.
  Next measure worker startup and UI responsiveness on the same input, or inspect
  actual output types when a browser cannot export WebP. Link to existing
  guides and benchmark tables. Publish only when the input, commands, output
  and limits are available. Check how often readers continue to a working
  example. Check that new articles appear in the [RSS feed](https://purejsimage.com/blog/rss.xml).
- **Distribution** starts with one working example per audience. After checking
  live URLs, offer a concise, disclosed technical write-up to a relevant editor.
  [Node Weekly](https://nodeweekly.com/issues/649) has covered JavaScript image
  libraries. [Console](https://console.dev/selection-criteria) reviews tools.
  For microscopy, refresh the existing [bio.tools record](https://bio.tools/purejsimage)
  before considering [BIII](https://biii.eu/howtocurate) or the
  [OME-NGFF tools list](https://ngff.openmicroscopy.org/resources/tools/index.html).
  Check the scope and maintainer rules for each listing. Record referrals,
  runnable examples and independent integrations separately.

## A first contribution

Three people contributed six pull requests for the first five starter issues.
[PR #57](https://github.com/PureJsImage/PureJsImage/pull/57) merged all six, including
two solutions to the same search problem. The
[mirrored crop](https://github.com/PureJsImage/PureJsImage/issues/45) and
[transparent logo recipe](https://github.com/PureJsImage/PureJsImage/issues/52)
show how a fixture, expected pixels and one test command can define a small task.
For the next round, check open pull requests as well as issue comments before
suggesting a task. Link the [setup instructions](../CONTRIBUTING.md#tests-and-benchmarks).
Answer setup questions, record where time went and improve the instructions.
Try one mentored task before sponsoring work. If a specific gap remains,
agree on the deliverable, reviewer, budget, deadline and payment terms with
one contributor before they start. Pay for a verifiable contribution. Keep
promotion, stars and endorsements out of the agreement.

Review after 30 days. Count first-time authors, completed changes, time to
first review, maintenance effort and contributors who chose a second task.
Keep paid and unpaid work separate. If several people get stuck on setup,
fix that before adding more tasks.
