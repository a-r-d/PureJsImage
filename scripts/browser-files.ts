// New test files run in compatibility unless explicitly moved to a heavy suite.
const pipeline = ['**/jpegxl-pipeline.pw.ts', '**/jpegxl-luma-contexts.pw.ts']
const photos = ['**/jpegxl-cone-selection.pw.ts', '**/jpegxl-fine-selection.pw.ts']
export const chromiumOnly = ['**/benchmark.pw.ts', '**/scientific-competitors.pw.ts']

export const browserFiles = (suite?: string) => {
  const testIgnore = ['**/viewer-benchmarks.pw.ts']
  if (suite === 'jpegxl') return { testMatch: [...pipeline, ...photos], testIgnore }
  if (suite === 'photos') return { testMatch: photos, testIgnore }
  if (suite === 'pipeline') return { testMatch: pipeline, testIgnore }
  if (suite === 'compatibility') testIgnore.push(...pipeline, ...photos)
  else if (suite !== undefined) throw new Error(`Unknown browser suite: ${suite}`)
  return { testMatch: ['**/*.pw.ts'], testIgnore }
}
