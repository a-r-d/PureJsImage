// The browser tests bundle the checkout. The published 0.24.0 examples
// encode 20,480 bytes before the subsampled JPEG chroma fix.
export const previewJpegBytes = 20_537
export const sampleRanking = [
  { name: 'Recompressed copy', bits: 2 },
  { name: 'Second JPEG', bits: 32 },
]
