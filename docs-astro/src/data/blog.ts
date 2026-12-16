export const blogUrl = 'https://purejsimage.com/blog/'
export const blogTitle = 'JavaScript image benchmarks and troubleshooting | PureJsImage blog'
export const blogDescription =
  'See how we speed up JavaScript image codecs, compare five Node.js libraries and fix sideways photos, black JPEG backgrounds and Sharp errors on AWS Lambda.'

export const blogPosts = [
  {
    href: '/blog/animated-logo/',
    topic: 'Animation',
    title: 'I used PureJsImage to animate its own logo',
    description:
      'I asked Codex to make me an animated GIF, WebP and PNG. PureJsImage did the whole thing, including rasterizing the SVG. Guess which file was smallest?',
  },
  {
    href: '/blog/faster-javascript-image-codecs/',
    topic: 'Compression research',
    title: 'How we use math and research papers to speed up JavaScript image codecs',
    description:
      'Why did one PNG job get three times as fast while another slowed down? See how we tested ideas for PNG, WebP and Zstd, then try a decoder step by step.',
  },
  {
    href: '/blog/tess-light-curve/',
    topic: 'Astronomy',
    title: 'Plot an exoplanet transit from NASA TESS data in JavaScript',
    description:
      'Read a FITS table in Node.js and line up five crossings of Pi Mensae c. See a 0.03% dip in the light from its star.',
  },
  {
    href: '/blog/hdr-jpeg-resize/',
    topic: 'HDR JPEG',
    title: 'Why does a JPEG lose its HDR gain map after resizing?',
    description:
      'Test a JPEG thumbnail for a missing gain map. Compare Sharp and PureJsImage, then resize both images together in Node.js.',
  },
  {
    href: '/blog/javascript-image-processing-benchmarks-2026/',
    topic: 'Node.js benchmarks',
    title: 'JavaScript image processing benchmarks 2026',
    description:
      'How long does a 12 MP JPEG thumbnail take? Compare time, peak memory and output quality across Sharp, Jimp, PureJsImage, ImageScript and jSquash. Download all 100 trials.',
  },
  {
    href: '/blog/browser-exif-orientation/',
    topic: 'Canvas and EXIF',
    title: 'Do browsers rotate JPEG, PNG and WebP on Canvas?',
    description:
      'Compare 288 orientation checks and 96 JPEG crops in Chrome, Firefox and WebKit. Try a Canvas workaround for a misplaced crop.',
  },
  {
    href: '/blog/sideways-phone-photos/',
    topic: 'EXIF orientation',
    title: 'Why phone photos turn sideways after resizing',
    description:
      'Apply EXIF orientation before resizing a JPEG, map a crop from the preview to the original and avoid rotating the photo twice.',
  },
  {
    href: '/blog/transparent-png-to-jpeg/',
    topic: 'PNG transparency',
    title: 'How to convert a transparent PNG to JPEG with a white background in JavaScript',
    description:
      'See why discarding alpha can turn a logo’s background black. Blend the edges onto white in Node.js or keep the PNG for use on different backgrounds.',
  },
  {
    href: '/blog/sharp-aws-lambda/',
    topic: 'AWS Lambda',
    title: 'How to fix Sharp’s linux-x64 and linux-arm64 errors on AWS Lambda',
    description:
      'Match Sharp and libvips to your Lambda architecture, or bundle a Node.js JPEG thumbnail handler in pure JavaScript. Test the ZIP locally.',
  },
  {
    href: '/blog/jpeg-file-size/',
    topic: 'JPEG file size',
    title: 'Why did a 232 KB JPEG grow to 319 KB?',
    description:
      'Compare seven quality settings on one screenshot. Then try four upload limits and see when reducing the width helps.',
  },
] as const
