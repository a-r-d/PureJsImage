export const integrations = [
  {
    slug: 'jimp-webp',
    published: false,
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
    published: false,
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
    published: false,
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
    published: false,
    title: 'Process images in a Node-RED flow',
    description:
      'Pass an image Buffer to a node, resize it or read its dimensions, and route failures to a Catch node. Leave settings.js unchanged.',
    runtime: 'Node-RED',
    guide: '/guides/node-red/',
    alternative: 'Fit a JPEG into 100 KB with a Function node',
    keywords: 'palette automation msg.payload',
  },
] as const
