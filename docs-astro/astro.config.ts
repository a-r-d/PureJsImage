import { fileURLToPath } from 'node:url'
import react from '@astrojs/react'
import sitemap from '@astrojs/sitemap'
import { defineConfig } from 'astro/config'
import { docsDevAssets } from '../scripts/docs-dev-assets.ts'

export default defineConfig({
  site: 'https://purejsimage.com',
  integrations: [react(), sitemap()],
  output: 'static',
  outDir: '../benchmark/.tmp/docs-site',
  trailingSlash: 'always',
  build: {
    format: 'directory',
  },
  vite: {
    worker: { format: 'es' },
    // Run the copyable npm example against this checkout, even before dist exists.
    resolve: {
      alias: {
        'purejsimage/scientific/browser': fileURLToPath(
          new URL('../src/scientific/browser.ts', import.meta.url),
        ),
        'purejsimage/scientific/readers/lif': fileURLToPath(
          new URL('../src/scientific/readers/lif.ts', import.meta.url),
        ),
        'purejsimage/scientific/readers/ome-zarr': fileURLToPath(
          new URL('../src/scientific/readers/ome-zarr.ts', import.meta.url),
        ),
        'purejsimage/scientific/writers/ome-zarr': fileURLToPath(
          new URL('../src/scientific/ome-zarr/index.ts', import.meta.url),
        ),
        'purejsimage/browser': fileURLToPath(new URL('../src/browser.ts', import.meta.url)),
        'purejsimage/similarity': fileURLToPath(new URL('../src/similarity.ts', import.meta.url)),
        'purejsimage/codecs/jpeg': fileURLToPath(
          new URL('../src/codec-entries/jpeg.ts', import.meta.url),
        ),
        'purejsimage/encode-to-size': fileURLToPath(
          new URL('../src/encode-to-size.ts', import.meta.url),
        ),
        purejsimage: fileURLToPath(new URL('../src/browser.ts', import.meta.url)),
      },
    },
    plugins: [docsDevAssets()],
  },
})
