interface Task {
  topic: 'Photos' | 'Pixels' | 'Uploads' | 'Migration' | 'Science'
  title: string
  href: string
  keywords: string
}

export const imageTasks = (codecNames: readonly string[]): Task[] => [
  {
    topic: 'Photos',
    title: 'Resize a JPEG in Node.js',
    href: '/resize-image-nodejs/',
    keywords:
      'jpg thumbnail buffer file photo resize images withoutEnlargement make smaller nodejs javascript without native dependencies',
  },
  {
    topic: 'Uploads',
    title: 'Compress an upload to 500 KB',
    href: '/compress-image-before-upload/',
    keywords:
      'browser upload jpeg jpg target file size bytes reduce 500kb limit_exceeded images too large before uploading fit under shrink',
  },
  {
    topic: 'Pixels',
    title: 'Convert Canvas or RGBA to PNG',
    href: '/raw-pixels/',
    keywords: 'raw pixels bitmap imagedata uint8array fromraw toraw browser',
  },
  {
    topic: 'Photos',
    title: 'Crop around a focal point',
    href: '/resize-image-nodejs/#crop',
    keywords:
      'smart crop cover attention avatar resize fit inside contain outside fill focal point',
  },
  {
    topic: 'Uploads',
    title: 'Package a thumbnail service for Lambda',
    href: '/blog/sharp-aws-lambda/',
    keywords:
      'sharp linux x64 arm64 libvips serverless aws node.js jpeg without no native dependencies binaries could not load module using runtime',
  },
  {
    topic: 'Pixels',
    title: 'Add a text watermark',
    href: '/guides/text-watermark/',
    keywords: 'label draw print font composite jimp',
  },
  {
    topic: 'Photos',
    title: 'Convert JPEG, PNG or WebP in your browser',
    href: '/demo/',
    keywords: 'demo playground jpg images converter',
  },
  {
    topic: 'Pixels',
    title: 'Make a round avatar in the browser',
    href: '/raw-pixels/#try',
    keywords: 'circle mask alpha transparent png canvas jimp profile picture',
  },
  {
    topic: 'Migration',
    title: 'Switch from Jimp',
    href: '/guides/migrate-from-jimp/',
    keywords:
      'migrate alternative thumbnail cover avatar crop bitmap large images resize out memory heap allocation failed',
  },
  {
    topic: 'Migration',
    title: 'Switch from Sharp',
    href: '/guides/migrate-from-sharp/',
    keywords: 'migrate alternative libvips resize metadata buffer',
  },
  {
    topic: 'Migration',
    title: 'Fix Sharp on Vercel',
    href: '/guides/sharp-vercel/',
    keywords:
      'not working Next.js linux-x64 libvips cannot find module file tracing native dependencies upload',
  },
  {
    topic: 'Migration',
    title: 'Jimp vs Sharp vs PureJsImage for serverless functions',
    href: '/guides/serverless-image-libraries/',
    keywords: 'compare Node.js memory thumbnail JPEG resize Lambda Vercel performance',
  },
  {
    topic: 'Migration',
    title: 'Read and write WebP in Jimp',
    href: '/guides/jimp-webp/',
    keywords:
      'node.js javascript plugin format adapter without wasm webassembly alpha lossless unsupported mime type image',
  },
  {
    topic: 'Migration',
    title: 'Upgrade a Worker from 0.17 to 0.22',
    href: '/guides/upgrade-from-0-17/',
    keywords: 'purejsimage 0.17.0 0.21.0 0.22.0 cloudflare workers migrate jpeg bytes encodeToSize',
  },
  {
    topic: 'Photos',
    title: 'Set a JPEG size limit in webpack',
    href: '/guides/webpack-jpeg-budget/',
    keywords: 'jpg compress asset bytes budget webpack 5 build minimizer plugin',
  },
  {
    topic: 'Photos',
    title: 'Resize images in Nifra',
    href: '/guides/nifra/',
    keywords: 'imagebackend webp png jpeg accept header cache exif image server',
  },
  {
    topic: 'Photos',
    title: 'Serve JPEG thumbnails in Astro',
    href: '/guides/astro-image-service/',
    keywords: 'image service build server node.js sharp getImage',
  },
  {
    topic: 'Uploads',
    title: 'Resize an upload in Deno and Supabase',
    href: '/guides/deno-supabase/',
    keywords: 'edge function storage jpeg variants thumbnails',
  },
  {
    topic: 'Uploads',
    title: 'Compress a JPEG to 100 KB in Node-RED',
    href: '/guides/node-red/',
    keywords: 'node red flow import byte limit buffer attachment 100kb',
  },
  {
    topic: 'Photos',
    title: 'Find near-duplicate images',
    href: '/guides/find-duplicate-images/',
    keywords: 'similarity compare photos perceptual hash phash jimp hamming distance duplicates',
  },
  {
    topic: 'Photos',
    title: 'Fix sideways phone photos',
    href: '/blog/sideways-phone-photos/',
    keywords: 'rotate jpeg orientation autoorient exif iphone picture upload rotated',
  },
  {
    topic: 'Photos',
    title: 'Test all 8 EXIF orientations',
    href: '/exif-orientation-test/',
    keywords: 'jpeg jpg fixtures images rotation flip mirror download sample canvas browser',
  },
  {
    topic: 'Photos',
    title: 'Compare browser image orientation',
    href: '/blog/browser-exif-orientation/',
    keywords: 'canvas jpeg png webp exif createimagebitmap chrome firefox webkit',
  },
  {
    topic: 'Uploads',
    title: 'Resize a photo in React before upload',
    href: '/guides/react-image-upload/',
    keywords: 'browser worker compression jpeg file limit preview',
  },
  {
    topic: 'Uploads',
    title: 'Build a thumbnail API',
    href: '/guides/image-endpoints/',
    keywords:
      'express next.js nextjs app router vercel cloudflare workers post jpeg upload endpoint',
  },
  {
    topic: 'Photos',
    title: 'Make responsive images for srcset',
    href: '/resize-image-nodejs/#srcset',
    keywords: 'variants resize multiple sizes jpeg',
  },
  {
    topic: 'Pixels',
    title: 'Put a transparent PNG on white',
    href: '/blog/transparent-png-to-jpeg/',
    keywords: 'alpha flatten black background convert jpeg jpg transparent turns',
  },
  {
    topic: 'Uploads',
    title: 'Compress images in a Web Worker',
    href: '/compress-image-before-upload/#worker',
    keywords: 'browser off thread file resize freezes unresponsive UI blocking',
  },
  {
    topic: 'Uploads',
    title: 'Resize files with Uppy',
    href: '/compress-image-before-upload/#uppy',
    keywords: 'browser upload preprocessor plugin',
  },
  {
    topic: 'Uploads',
    title: 'Set a WebP size limit',
    href: '/compress-image-before-upload/#webp',
    keywords: 'compress upload encode bytes quality',
  },
  {
    topic: 'Photos',
    title: 'How a JPEG resize saves memory',
    href: '/#memory-model',
    keywords: 'baseline progressive rows heap out of memory large files Lambda',
  },
  {
    topic: 'Photos',
    title: 'Find out why a JPEG got bigger',
    href: '/blog/jpeg-file-size/',
    keywords: 'jpg compress compression quality file size',
  },
  {
    topic: 'Photos',
    title: 'Keep EXIF or ICC data',
    href: '/api/#preservation',
    keywords: 'metadata profile color photo gps',
  },
  {
    topic: 'Pixels',
    title: 'Choose PNG palette and filter options',
    href: '/api/#options',
    keywords: 'quantize compression colors quality',
  },
  {
    topic: 'Pixels',
    title: 'See how PNG, WebP and Zstd got faster',
    href: '/blog/faster-javascript-image-codecs/',
    keywords:
      'dithering lossless compression research papers math benchmarks LZ77 speed JavaScript',
  },
  {
    topic: 'Photos',
    title: 'Check format and animation support',
    href: '/codecs/',
    keywords: ['read write codec convert images apng jxl heif heic', ...codecNames].join(' '),
  },
  {
    topic: 'Science',
    title: 'Explore a microscopy dataset',
    href: '/scientific/',
    keywords: 'scientific raster medical dicom fits viewer',
  },
  {
    topic: 'Science',
    title: 'Read TIFF strips and tiles',
    href: '/tiff/',
    keywords: 'ome tiff pages regions',
  },
  {
    topic: 'Science',
    title: 'Open a whole-slide image',
    href: '/wsi/',
    keywords: 'pathology svs viewer pyramid microscopy',
  },
  {
    topic: 'Science',
    title: 'Inspect geographic rasters',
    href: '/geo/',
    keywords: 'geo geotiff map elevation geospatial',
  },
  {
    topic: 'Science',
    title: 'Browse OME-Zarr volumes',
    href: '/ome-zarr/',
    keywords: 'ome zarr microscopy multidimensional viewer',
  },
  {
    topic: 'Pixels',
    title: 'Inspect an HDR image',
    href: '/hdr-surgery/',
    keywords: 'gain map radiance hdr viewer',
  },
]
