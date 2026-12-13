export const tools = [
  {
    slug: 'image-memory-calculator',
    title: 'Image memory calculator',
    description:
      'Estimate how much RAM your pixel buffers need when several images resize at once.',
    keywords: 'memory calculator bitmap rgba buffers MiB megapixels concurrency RAM',
    next: 'compare-image-formats',
  },
  {
    slug: 'jpeg-inspector',
    title: 'JPEG structure inspector',
    description:
      'Check whether a JPEG is progressive. See its scans, chroma subsampling and metadata.',
    keywords: 'JPG progressive baseline scan EXIF metadata markers subsampling',
    next: 'hdr-gain-map-inspector',
  },
  {
    slug: 'browser-image-test',
    title: 'Browser image capability test',
    description:
      'Check which formats this browser can open and which ones Canvas can actually save.',
    keywords: 'Canvas encode decode support browser test toBlob PNG fallback WebP AVIF',
    next: 'compare-image-formats',
  },
  {
    slug: 'compare-image-formats',
    title: 'Compare JPEG, WebP and PNG',
    description:
      'Compare file sizes and zoom in on the same detail to see what compression changes.',
    keywords: 'compare formats JPEG vs WebP PNG compression quality artifacts size',
    next: 'jpeg-inspector',
  },
  {
    slug: 'alpha-debugger',
    title: 'Alpha transparency debugger',
    description:
      'Inspect edge pixels against different backgrounds to find the cause of dark outlines and halos.',
    keywords: 'transparent alpha channel premultiplied RGBA halos black matte',
    next: 'compare-image-formats',
  },
  {
    slug: 'hdr-gain-map-inspector',
    title: 'HDR gain map inspector',
    description:
      'Compare an original JPEG with an export to check whether the HDR gain map survived.',
    keywords: 'Ultra HDR JPEG gain map ISO XMP export resize',
    next: 'jpeg-inspector',
  },
] as const

export type ToolSlug = (typeof tools)[number]['slug']
