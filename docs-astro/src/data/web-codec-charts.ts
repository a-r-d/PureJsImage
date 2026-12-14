import documentation from './documentation-data.json' with { type: 'json' }

const { charts } = documentation.ordinary

export const webCodecCharts = [
  {
    id: 'memory',
    tab: 'Peak memory',
    title: 'Web codec peak memory',
    explanation: 'Median peak RSS · lower is better',
    ...charts.memory,
    alt: 'Peak memory used by each library and the Node.js process running it',
    caption:
      'Peak RSS is the most memory the process held in RAM at once. It includes Node.js and native allocations.',
    badge: 'Isolated worker processes',
    eager: true,
  },
  {
    id: 'speed',
    tab: 'Speed',
    title: 'Web codec speed',
    explanation: 'Median wall time · logarithmic scale · lower is faster',
    ...charts.speed,
    alt: 'Median time to read, resize and save images with each library',
    caption:
      'Each library used its default resize filter. PureJsImage and Sharp use Lanczos 3. Jimp uses bilinear.',
    badge: 'Sharp uses native libvips',
  },
  {
    id: 'quality',
    tab: 'Quality',
    title: 'Web codec quality',
    explanation: 'Premultiplied-RGBA PSNR · higher is better',
    ...charts.quality,
    alt: 'How closely each library’s output matches the reference image, measured in decibels',
    caption:
      'PSNR measures how closely the output matches a reference image, including transparency. A higher score means smaller pixel differences. Exact means all compared channels matched.',
    badge: 'Compared with a reference image',
  },
] as const
