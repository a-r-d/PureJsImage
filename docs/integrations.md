# Developing PureJsImage integrations

Each package in [packages/](../packages/) solves a task in an existing
application. The root package keeps its own source, version, build and exports.

## Implementation checklist

- [x] Check the package names on npm, keep core at 0.24.0 and create npm workspaces.
- [x] Build and typecheck each package against public PureJsImage imports.
- [x] Exercise WebP reads and writes with Jimp 1 and 2.
- [x] Exercise raw HTTP requests and in-memory Multer uploads in Express.
- [x] Check the bytes received by Uppy and run a browser worker.
- [x] Run Node-RED flows, including the Catch path, and check the editor.
- [x] Check webpack cache hits and asset hashes after changing JPEG settings.
- [x] Check Vite's output bytes, imports, HTML, CSS and manifest URLs.
- [x] Build an Astro app and serve two local JPEGs with native addons disabled.
- [x] Pack and install each workspace outside the checkout with registry and local core.
- [x] Check the website, adoption plan, release procedure and [ranked roadmap](integration-roadmap.md).
- [x] Verify affected CI selection, package metrics, browser checks and the fast suite locally.

Publication, tags, registry listings and deployments require separate approval.

## Build plugins and Astro

The [webpack](../packages/webpack/) and [Vite](../packages/vite/) plugins both
compile [the JPEG size check](../packages/shared/jpeg-budget.ts) into their
own tarballs. It uses the public core API. Keep the limits and metadata
rules in that file so the two hosts agree. When the encoder changes, check
the Vite filename revision and the Astro service’s cache version.

The [Astro service](../packages/astro/) uses local imports. Its consumer test
prerenders a static page, then starts the built server with native addons
disabled. Keep the Node adapter in development dependencies for this test.

On December 15, 2026, 55 workspace tests passed on Node.js 26.15.0.
All 16 clean installs passed with npm and local core 0.24.0. These include
both Jimp majors and the three new hosts below. The sizes are for the
verified `0.1.0` tarballs, before installing dependencies.

| Package | Tested host | Workspace tests | Tarball bytes | Installed bytes |
| --- | --- | ---: | ---: | ---: |
| [webpack](../packages/webpack/) | webpack 5.113.0 | 6 | 5,464 | 13,422 |
| [Vite](../packages/vite/) | Vite 8.3.8 and 8.4.4 | 5 | 5,415 | 13,532 |
| [Astro](../packages/astro/) | Astro 7.5.1 and @astrojs/node 11.2.0 | 3 | 5,476 | 13,952 |

The README examples used the same 231,879-byte sample JPEG. Both build
plugins produced a 146,786-byte JPEG at 1400 × 864. Chrome decoded the
Astro thumbnails at 160 × 99 and 320 × 197.

## First release verification

On December 15, 2026, all ten clean projects passed strict declaration
checks and host tests on Node.js 26.15.0. Each host version below ran once
with npm's `purejsimage@0.24.0` and once with a locally packed 0.24.0.
The sizes below are for `0.1.0`. Recheck them for each release.
The JavaScript consumer tests also passed on the minimum Node.js versions,
22.0.0 for Express, Jimp 2 and Uppy, and 22.9.0 for Node-RED. All five
tarballs, including core, matched the SHA-512 digests from npm's dry runs.

| Package | Tested host | Workspace tests | Tarball bytes | Installed bytes |
| --- | --- | ---: | ---: | ---: |
| [Jimp WebP](../packages/jimp-webp/) | Jimp and @jimp/core 1.7.0 and 2.3.1 | 9 | 5,085 | 12,495 |
| [Express](../packages/express/) | Express 5.3.0 with Multer 2.5.0 in the workspace | 12 | 8,639 | 24,999 |
| [Uppy](../packages/uppy/) | @uppy/core 6.4.0 | 18 | 7,733 | 21,037 |
| [Node-RED](../packages/node-red/) | Node-RED 5.0.10 | 2 | 8,713 | 29,397 |

We also checked the installation commands in fresh JavaScript projects on
Node.js 22.21.1, 24.22.1 and 26.15.0, substituting the local tarballs for
the package names. Express returned a 1400 × 864 WebP from the
sample JPEG. Jimp resized it to 640 × 395. Uppy sent 224,378 bytes from a
231,879-byte original. At quality 90 the same file grew to 318,616 bytes,
so the default now starts at 75. A highly compressed original can still grow.

The Uppy browser example totaled 280,178 bytes of minified JavaScript
and 105,815 bytes gzipped. Both core builds gave the same sizes.
Chrome, Firefox and WebKit sent an upright JPEG under 20,000 bytes and
made no second POST when the limit dropped to one byte. A separate
Node-RED host loaded the package from a clean user directory. The
[sample flow](../packages/node-red/examples/photo.json) reduced a 231,879-byte
JPEG to 87,677 bytes at 640 × 395. This flow ships so users can open it in
**Import → Examples**. The image, test code and development examples stay
outside the tarballs.

`npm run check` passed 5,678 tests with three skipped, including the CI
selection tests. The site passed 30 discovery checks in three browsers.
The package size check passed with both a full install and a core-only
install. All 239 slow tests passed. Release fuzzing used seed 1592598566
and 512 mutations for each of 14 pixel decoders. It produced no crash files.
Verify hosted CI for each release commit.

## Test a local package

Use Node.js 26 from `.nvmrc`, npm and Chrome. Run these commands from the
repository root. The full check needs access to the npm registry.

```sh
npm ci
npm run integrations:check
npm run check
```

For a quick edit, run `npm run build -w @purejsimage/express` followed by
`npm test -w @purejsimage/express`. Change the workspace name for another
package. Tests import the built package. Build again after changing its source.

To try the current code in another app, run `npm run build` and then
`npm run integrations:pack` from the repository root. In the app, use the README installation command
and replace the scoped package name with the absolute path to its tarball
in `.tmp/integrations/`. For Node-RED, install the tarball in the Node-RED
user directory and restart the host.

For example, in a Vite app, replace `/path/to/PureJsImage` with the checkout path.

```sh
npm install -D vite /path/to/PureJsImage/.tmp/integrations/purejsimage-vite-0.1.0.tgz
```

| Command | What it checks |
| --- | --- |
| `npm run integrations:build` | Build all workspaces from strict TypeScript, including declarations and the Node-RED editor. |
| `npm run integrations:typecheck` | Check source, tests and examples after building. |
| `npm run integrations:test` | Run the real hosts. Chrome runs the Uppy worker and the Node-RED editor. |
| `npm run integrations:pack` | Rebuild integrations, pack them in `.tmp/integrations/` and check the exact file lists. |
| `npm run integrations:check` | Build core, run all four commands, pack local core and check fresh consumers. |

The [consumer check](../scripts/integrations.ts) copies each workspace's
`test/consumer.ts` to a fresh directory outside the repository. In the first
install, npm must resolve core from the integration's dependencies. In the
second, npm must resolve the exact local tarball, verified by SHA-512. Each
consumer compiles against the published declarations and runs a real host.
The Uppy example also builds in browser mode with a separate worker. Its
reported totals include Uppy, the worker, shared chunks and the lazy fallback.
The installed package size is the sum of unpacked file bytes before dependencies.

## Add a workspace

Start from the closest package under `packages/`. Use a unique npm name and
check it with `npm view`. A 404 does not reserve a name. Keep new workspaces at `0.0.0-dev.0`
until Aaron chooses each initial version. Include the MIT license, independent
changelog, host versions, public exports, types, repository directory, keywords,
file allowlist and links in each package. Register the new manifest, packed
files and consumer matrix in the check script. The site uses each README for
the package page. Update the site index and search entries together.

Keep integration logic in its own workspace. The common TypeScript config
omits root source aliases so missing exports fail during the build. Use public
core imports only. The integration's single runtime dependency is
`purejsimage`. List the host as a peer and install an exact development
version for tests. Node-RED can be installed globally, so its peer is optional.
The host and parser fixtures exercise real plugin loading, HTTP handling,
multipart parsing and upload retries that the core suite cannot simulate.
Keep those dependencies out of core and follow the [dependency policy](../CONTRIBUTING.md#dependencies)
before adding external packages.

### Core compatibility

Start with `^0.24.0`. This accepts fixes through 0.24.x. For a new minor,
test the oldest and latest supported patches as well as the proposed local
tarball. Keep the existing range until the tests pass. To include another
tested minor, use a union such as `^0.24.0 || ^0.25.0`. Raise a minimum
only if the integration needs an API or fix that earlier versions lack.
Record any dropped versions. An existing release can continue to use 0.24.x
without an integration release. The registry check reports a difference
between the resolved version and npm's latest release. The local check uses
an npm override in the temporary consumer so a new core minor can be tested
before changing any published dependency ranges.

## Release one package

Only Aaron Decker (`a-r-d`) publishes. Obtain separate approval for the
package, version and each external action. Follow the
[release skill](../.agents/skills/release-purejsimage/SKILL.md) for repository
checks and authorization. Never publish the development version.

1. Review the diff, registry versions and existing tags. Choose the integration
   version independently of core. Use a patch for a compatible fix and a minor
   for new functionality. Before 1.0, document breaking changes in a new minor.
   From 1.0, use a major for breaking changes, including dropped host support.
2. Update only the chosen workspace's version and its entry in the root lockfile.
   Move completed changelog items under a dated heading and start a fresh
   Unreleased section. Update its README and installation examples for the
   candidate. Check that each install command matches the package name.
3. Run the checks above from a clean install. Include the release skill's
   full suite, fuzz, browser and dry-run gates. Check minimum runtimes and the
   supported host and core versions. Inspect `npm pack --dry-run --json
   -w @purejsimage/express` for an Express candidate. Confirm only intended
   files ship and review the compressed and installed sizes. Record the SHA-512
   of the exact verified tarball, version, commit and checks.
4. Follow the approved release process on synchronized main and verify hosted
   checks on that commit. Use package-specific tags such as
   `@purejsimage/express@<version>` only when authorized. Core tags stay
   separate. Prefer trusted publishing with provenance when configured.
5. For the selected workspace, give npm the **one verified tarball**. From
   outside the checkout the command for Aaron is
   `npm publish /absolute/path/to/purejsimage-express-<version>.tgz --access public`
   with the approved version and path substituted. Never use a wildcard,
   `--workspaces` or a bare `npm publish` from the repository root. Do not
   publish a rebuilt artifact. See [npm pack](https://docs.npmjs.com/cli/v11/commands/npm-pack/)
   and [npm publish](https://docs.npmjs.com/cli/v11/commands/npm-publish/).
6. Compare `npm view @purejsimage/express@<version> version dist.integrity repository dependencies peerDependencies engines`
   with the recorded artifact and manifest. Verify public access, dist-tag,
   publication time and provenance. Install that exact registry version in a
   fresh project. Run the README and consumer checks again. Verify any
   authorized tag and release against the same commit. If anything differs,
   stop and reconcile the published state before further changes.
7. Set `published` to `true` for the verified package in the
   [site data](../docs-astro/src/data/integrations.ts) to enable its npm link.
   Update the adoption log. Submit directory entries only with separate
   approval. See the [Jimp listing steps](../packages/jimp-webp/COMMUNITY.md)
   and [Node-RED Flow Library steps](../packages/node-red/LISTING.md).

Start with Jimp because it adds a single format to an existing workflow.
Next try Express with a real upload service. Follow with Uppy after checking
the application's bundler and retry behavior. Finish with Node-RED after
testing installation in a fresh Node-RED user directory. Check palette
discovery after its listing is public.
