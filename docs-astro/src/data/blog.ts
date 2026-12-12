export const blogUrl = 'https://purejsimage.com/blog/'
export const blogTitle = 'JavaScript image troubleshooting | PureJsImage blog'
export const blogDescription =
  'Fix sideways photos, black JPEG backgrounds and Sharp errors on AWS Lambda. See why a JPEG can grow after compression.'

export const blogPosts = [
  {
    href: '/blog/browser-exif-orientation/',
    topic: 'Canvas and EXIF',
    title: 'Do browsers rotate JPEG, PNG and WebP on Canvas?',
    description:
      'Compare 288 measurements across Chrome, Firefox and WebKit. Download the test files to check your own preview and crop.',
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
