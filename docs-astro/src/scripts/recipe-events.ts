// Use the existing site tag only. Keep files, URLs, clipboard contents and error messages out.
type Action =
  | 'example_copy'
  | 'install_copy'
  | 'demo_success'
  | 'npm_click'
  | 'github_click'
  | 'starter_click'
  | 'fixture_click'
const pages = new Set([
  '/',
  '/guides/',
  '/guides/astro-image-service/',
  '/guides/deno-supabase/',
  '/guides/find-duplicate-images/',
  '/guides/node-red/',
  '/guides/image-endpoints/',
  '/guides/jimp-webp/',
  '/guides/nifra/',
  '/guides/react-image-upload/',
  '/guides/upgrade-from-0-17/',
  '/guides/webpack-jpeg-budget/',
  '/exif-orientation-test/',
  '/guides/migrate-from-jimp/',
  '/guides/migrate-from-sharp/',
  '/guides/text-watermark/',
  '/raw-pixels/',
  '/compress-image-before-upload/',
  '/resize-image-nodejs/',
  '/blog/jpeg-file-size/',
  '/blog/browser-exif-orientation/',
  '/blog/sharp-aws-lambda/',
  '/blog/sideways-phone-photos/',
  '/blog/transparent-png-to-jpeg/',
])

export function recordAction(action: Action) {
  if (!pages.has(location.pathname)) return
  if ('gtag' in window && typeof window.gtag === 'function') {
    window.gtag('event', action, { page_path: location.pathname })
  }
}
