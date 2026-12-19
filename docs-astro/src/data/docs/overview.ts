import type { Chapter } from './types.ts'

export const introduction: Chapter = {
  id: 'index',
  title: 'PureJsImage documentation',
  summary:
    'Resize, crop and convert photos in Node.js and browsers. Use PureJsImage to share image code across runtimes or deploy without native binaries.',
  runtime: 'Node.js',
  sections: [
    {
      id: 'first-crop',
      title: 'Make a square thumbnail',
      text: 'A profile photo needs to fill a square. Use `cover` to crop the edges and keep the subject in proportion. Switch to `inside` to keep the entire photo.',
      code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('lake.jpg')

await photo.autoOrient()
  .resize({ width: 160, height: 160, fit: 'cover' })
  .jpeg({ quality: 82 })
  .toFile('avatar.jpg')`,
      expected:
        'Open avatar.jpg. You should see a 160 × 160 JPEG with the left and right edges cropped. Only part of the sun remains.',
      links: [
        {
          href: '/playground/#width=160&height=160',
          label: 'Try this crop and move the focal point',
        },
        { href: '/docs/resize-and-crop/', label: 'Compare five resize modes' },
        { href: '/docs/browser/', label: 'Use a browser File or Blob' },
        { href: '/docs/input-limits/', label: 'Set limits for user uploads' },
      ],
    },
    {
      id: 'choose',
      title: 'Choose a starting point',
      text: 'For phone photos, apply the camera orientation before cropping. For upload limits, check the output bytes. A fixed quality setting gives different sizes for different pictures.',
      links: [
        { href: '/docs/orientation/', label: 'Fix a sideways photo' },
        { href: '/docs/compression/', label: 'Fit a JPEG into a byte limit' },
        { href: '/docs/transparency/', label: 'Avoid a black JPEG background' },
        { href: '/raw-pixels/', label: 'Work with Canvas or raw pixels' },
        { href: '/docs/science/', label: 'Read measurements from a scientific image' },
      ],
    },
    {
      id: 'switching',
      title: 'Already using Jimp or Sharp?',
      text: 'If large JPEGs exhaust memory in Jimp, try passing the original file to PureJsImage for the resize. If you can deploy native binaries and speed matters most, Sharp was faster in our 12 MP JPEG test.',
      links: [
        { href: '/guides/jimp-webp/', label: 'Keep Jimp and add WebP' },
        { href: '/guides/migrate-from-jimp/', label: 'Move one avatar crop from Jimp' },
        { href: '/blog/sharp-aws-lambda/', label: 'Fix Sharp packaging on Lambda' },
        {
          href: '/blog/javascript-image-processing-benchmarks-2026/#measurements',
          label: 'Compare speed and peak memory',
        },
      ],
    },
  ],
  related: ['open', 'auto-orient', 'resize', 'jpeg', 'to-file'],
}

export const science: Chapter = {
  id: 'science',
  title: 'Scientific images and maps',
  summary:
    'Use an image codec to make a preview. Choose a scientific reader when you need the original numbers, units or axes. For map coordinates, start with the geographic tools.',
  sections: [
    {
      id: 'inspect',
      title: 'Find the right reader',
      text: 'Look up your file extension and check the required companion files. For example, an ENVI header describes the data, but you also need the file that holds the samples.',
      links: [
        { href: '/scientific-formats/', label: 'Find a format and copy its import' },
        { href: '/scientific/', label: 'Inspect a sample or open a local file' },
        { href: '/scientific/envi/', label: 'Read an ENVI header and its data' },
        { href: '/scientific/astronomy/', label: 'Read a FITS cube or stack telescope images' },
      ],
    },
    {
      id: 'region',
      title: 'Read a region or a plane',
      text: 'A slide viewer only needs the visible region. For a volume, choose two display axes and a position along each remaining axis. If the file lives on a server, check whether it accepts HTTP range requests before downloading large data.',
      links: [
        { href: '/wsi/', label: 'Zoom into a pathology slide' },
        { href: '/scientific/volumes/', label: 'Select a cross-section' },
        { href: '/geo/', label: 'Inspect a GeoTIFF' },
        { href: '/xray/', label: 'See which file ranges a reader requests' },
      ],
    },
    {
      id: 'measure',
      title: 'Measure the original samples',
      text: 'A rendered PNG can lose precision or map intensities to display colors. Read the numeric samples before rendering if you need a measurement. The scientific application APIs are in alpha.',
      links: [
        { href: '/api/#entry-scientific-readers', label: 'Import a reader' },
        { href: '/api/#scientific', label: 'Read pixels and release blocks' },
        { href: '/scientific/platform/', label: 'Measure a region of interest' },
      ],
    },
    {
      id: 'repeat',
      title: 'Save and repeat a measurement (unreleased)',
      text: 'Move the peak boundaries on a Raman map and check how the ratio changes. Save the selected channels, result and validity mask. These examples use the development build. For a local project, install the tarball from this source checkout.',
      links: [
        { href: '/scientific/measurements/', label: 'Plan a measurement and check its cost' },
        { href: '/scientific/raman/', label: 'Explore a WDF map and spectrum' },
        { href: '/scientific/eds/', label: 'Compare BCF map counts and the stored EDS spectrum' },
        { href: '/scientific/spectral-windows/', label: 'Calculate several spectral windows' },
        { href: '/scientific/hdf5/', label: 'Set a cache limit for decoded HDF5 chunks' },
        {
          href: '/scientific/ome-zarr-writing/',
          label: 'Write a calibrated Leica stack to OME-Zarr',
        },
        { href: '/scientific/reproducibility/', label: 'Verify the saved bundle' },
        { href: '/cli/', label: 'Install and use the local CLI' },
      ],
    },
  ],
  related: ['metadata', 'window', 'convert-pixel-format'],
}
