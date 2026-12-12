export default {
  // Discover worker imports before the first selection so Vite won't reload the page mid-resize.
  optimizeDeps: {
    include: ['purejsimage/browser', 'purejsimage/codecs/jpeg', 'purejsimage/encode-to-size'],
  },
}
