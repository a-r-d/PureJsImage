# Serve JPEG thumbnails

Copy this folder outside the repository. Use Node.js 24 and run `npm install`
in the copy. The sample includes all three development servers. Start one at a
time on port 3000.

| Server | Command | Entry point |
| --- | --- | --- |
| Express | `npm run express` | [express.ts](express.ts) |
| Next.js App Router | `npm run next` | [app/api/thumbnail/route.ts](app/api/thumbnail/route.ts) |
| Cloudflare Workers, local only | `npm run worker` | [worker.ts](worker.ts) |

For Express alone, copy just `thumbnail.ts` and `express.ts` into an empty
folder. Run the following commands there to skip the other two frameworks.

```sh
npm init -y
npm pkg set type=module
npm install -D express@5.3.0 purejsimage@0.22.0
node express.ts
```

In a second terminal, run these commands in a fresh folder.

```sh
curl -fsS https://purejsimage.com/assets/readme/whole-slide-viewer.jpg -o photo.jpg
curl -fsS -H 'Content-Type: image/jpeg' --data-binary @photo.jpg \
  http://127.0.0.1:3000/api/thumbnail -o thumb.jpg
```

Open `thumb.jpg`. The sample produces a 320 × 197 JPEG. To test the size limit,
send a JPEG over 2,000,000 bytes and check for HTTP 413. In the complete
project, run `npm run typecheck` to check all three entry points.

[thumbnail.ts](thumbnail.ts) accepts JPEG bytes directly in the POST body.
It rejects more than 2,000,000 bytes or 4,000,000 pixels, applies EXIF
orientation and fits the photo inside 320 × 320 without enlargement. The
thumbnail uses JPEG quality 80. The server does not save either image.

This local demo has no authentication or rate limits. Before public use, limit
access and concurrent requests. Check your hosting provider’s CPU, memory and
upload limits against real photos. See the [endpoint guide](https://purejsimage.com/guides/image-endpoints/).
