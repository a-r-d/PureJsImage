export const integrations = [
  {
    slug: 'jimp-webp',
    published: true,
    title: 'Read and write WebP in Jimp',
    description:
      'Keep your Jimp plugins and add a JavaScript format for still WebP. Write a lossy preview or a lossless image with transparency.',
    runtime: 'Node.js',
    guide: '/guides/jimp-webp/',
    alternative: 'Register a WebP format by hand',
    keywords: 'format plugin createJimp',
  },
  {
    slug: 'express',
    published: true,
    title: 'Check and resize uploads in Express',
    description:
      'Decode an image from a raw request body or a Multer memory upload. Reject broken images before you save a thumbnail.',
    runtime: 'Node.js',
    guide: '/guides/image-endpoints/',
    alternative: 'Serve a JPEG from an Express route',
    keywords: 'middleware validateImage processImage imageEndpoint',
  },
  {
    slug: 'uppy',
    published: true,
    title: 'Limit JPEG uploads in Uppy',
    description:
      'Compress a local JPEG in the browser before the uploader runs. Stop the upload if the encoded file still exceeds the byte limit.',
    runtime: 'Browser',
    guide: '/compress-image-before-upload/#uppy',
    alternative: 'Write an Uppy preprocessor',
    keywords: 'ImageOptimizer plugin maxBytes',
  },
  {
    slug: 'node-red',
    published: true,
    title: 'Process images in a Node-RED flow',
    description:
      'Pass an image Buffer to a node, resize it or read its dimensions, and route failures to a Catch node. Leave settings.js unchanged.',
    runtime: 'Node-RED',
    guide: '/guides/node-red/',
    alternative: 'Fit a JPEG into 100 KB with a Function node',
    keywords: 'palette automation msg.payload',
  },
  {
    slug: 'webpack',
    published: false,
    title: 'Limit JPEG size in webpack builds',
    description:
      'Keep each emitted JPEG under a byte limit without resizing it. Report the file that failed when compression cannot meet the limit.',
    runtime: 'webpack 5',
    guide: '/guides/webpack-jpeg-budget/',
    alternative: 'Add a JPEG minimizer by hand',
    keywords: 'JpegBudgetPlugin compression asset resource maxBytes',
  },
  {
    slug: 'vite',
    published: false,
    title: 'Compress JPEGs during a Vite build',
    description:
      'Add jpegBudget() to your Vite config to cap JPEGs at 150,000 bytes each. Keep your existing HTML, CSS and JavaScript imports.',
    runtime: 'Vite 8',
    guide: '/guides/webpack-jpeg-budget/#limits',
    alternative: 'Choose a JPEG size and quality limit',
    keywords: 'vite-plugin jpegBudget optimization assets maxBytes',
  },
  {
    slug: 'astro',
    published: false,
    title: 'Serve JPEG thumbnails on demand in Astro',
    description:
      'Choose local photos and widths for your Node.js server. Keep Sharp for static pages and serve thumbnails without native addons at runtime.',
    runtime: 'Astro 7',
    guide: '/guides/astro-image-service/',
    alternative: 'Build a service for one local photo',
    keywords: 'jpegService getImage image service assets SSR',
  },
] as const
