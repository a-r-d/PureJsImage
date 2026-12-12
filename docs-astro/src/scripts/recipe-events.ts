// Use the existing site tag only. Keep files, URLs, clipboard contents and error messages out.
type Action = 'example_copy' | 'install_copy' | 'demo_success' | 'npm_click' | 'github_click'
const pages = new Set([
  '/',
  '/guides/',
  '/raw-pixels/',
  '/compress-image-before-upload/',
  '/resize-image-nodejs/',
  '/blog/jpeg-file-size/',
])

export function recordAction(action: Action) {
  if (!pages.has(location.pathname)) return
  if ('gtag' in window && typeof window.gtag === 'function') {
    window.gtag('event', action, { page_path: location.pathname })
  }
}
