# Make JPEG previews with Deno and Supabase

[previews.ts](previews.ts) turns one JPEG into a 256 pixel thumbnail and a
1280 pixel web image. Both sizes preserve the aspect ratio and respect EXIF
orientation. If the original already fits inside 1280 × 1280, use it for
the web image and save only the thumbnail.

## Try it locally

Use Deno 2.9.9 and run these commands from the repository root. A sparse
checkout needs this example, `docs-astro/public/assets/readme` and
`docs-astro/public/fixtures/exif`.

```sh
cd examples/deno-supabase
deno task check
deno task test
deno task sample
```

The first run downloads PureJsImage 0.21.0 from npm. No Supabase account
or native library is needed. Open the files written by the last command.

| File | Dimensions | Bytes |
| --- | --- | ---: |
| [Sample photo](../../docs-astro/public/assets/readme/whole-slide-viewer.jpg) | 1400 × 864 | 231,879 |
| `.output/thumb.jpg` | 256 × 158 | 11,895 |
| `.output/web.jpg` | 1280 × 790 | 223,303 |

[check.ts](check.ts) runs local Auth and Storage mocks on loopback with fake
credentials. It checks the saved JPEGs, a rotated photo, bad sessions, blocked
reads, size limits, incorrect upload receipts and a failed second write.

## Connect a private Supabase bucket

Call this function from a terminal or your server. For cross-origin browser
requests, add [CORS handling](https://supabase.com/docs/guides/functions/cors)
for your app’s origin, including `OPTIONS` preflight and response headers.

1. Copy `index.ts`, `handler.ts`, `previews.ts`, `deno.json` and `deno.lock`
   into `supabase/functions/previews/`. Keep JWT verification enabled.
   [index.ts](index.ts) uses the project URL and the default publishable key.
2. Create a private `photos` bucket. Restrict [Storage policies](https://supabase.com/docs/guides/storage/security/access-control)
   to each user’s folder. Allow inserts and reads there. Restrict updates
   to that user’s `thumb.jpg` and `web.jpg` files.
3. Upload `user-id/photo-id/original.jpg` using the signed-in session.
   Use a new lowercase UUID per photo. The function accepts `image/jpeg`
   up to 2,000,000 bytes and 4 million pixels.
4. After the upload succeeds, POST to `/functions/v1/previews?photo=photo-id`
   with the publishable key in `apikey` and the session access token in
   `Authorization: Bearer …`. [handler.ts](handler.ts) gets the user ID from
   Auth and uses the caller’s permissions for every Storage request.

Use the returned `paths` only after HTTP 200. A failed second upload can leave
the first preview in place. If Auth or Storage returns HTTP 429, wait for
the time in `Retry-After` when provided. Retry the function with the same
photo ID to replace the previews. Each user can write their own files, so
treat previews as user content.

See the [Deno and Supabase guide](https://purejsimage.com/guides/deno-supabase/)
for the upload commands. We tested with local Deno mocks. Verify your project’s
policies, CPU use and memory under load before accepting uploads.
