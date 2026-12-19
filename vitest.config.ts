import { configDefaults, defineConfig } from 'vitest/config'
import { TestSequencer } from './scripts/test-sequencer.ts'

// Keep saved experiment sources and agent worktrees out of repository test discovery.
const exclude = [
  ...configDefaults.exclude,
  '.tmp/**',
  'benchmark/.tmp/**',
  '.claude/**',
  'browser-tests/site/**',
]

// JPEG XL encoder searches run separately from the fast suite. The same files use
// full-size stress inputs when PUREJSIMAGE_JPEGXL_EXHAUSTIVE=1.
export const slowTests = [
  'tests/jpegxl-artwork.test.ts',
  'tests/jpegxl-cone-selection.test.ts',
  'tests/jpegxl-dc-model.test.ts',
  'tests/jpegxl-document-patches.test.ts',
  'tests/jpegxl-encoder-memory.test.ts',
  'tests/jpegxl-grouped-search.test.ts',
  'tests/jpegxl-learned-lossless.test.ts',
  'tests/jpegxl-luma-contexts-async.test.ts',
  'tests/jpegxl-luma-contexts.test.ts',
  'tests/jpegxl-m7-lossless.test.ts',
  'tests/jpegxl-m7-vardct-encode.test.ts',
  'tests/jpegxl-opaque-color-tools.test.ts',
]

export default defineConfig({
  test: {
    sequence: { sequencer: TestSequencer },
    projects: [
      {
        resolve: { tsconfigPaths: true },
        test: {
          name: 'fast',
          exclude: [...exclude, ...slowTests],
          // A full parallel run makes some 1.6 s tests take over 5 s, Vitest's default limit.
          testTimeout: 20_000,
        },
      },
      { test: { name: 'slow', include: slowTests, exclude } },
    ],
  },
})
