export const recipes = [
  { task: 'thumbnail', page: '/resize-image-nodejs/', title: 'Make a JPEG thumbnail in Node.js' },
  {
    task: 'upload',
    page: '/compress-image-before-upload/',
    title: 'Fit a browser upload into 500 KB',
  },
  {
    task: 'jimp',
    page: '/guides/migrate-from-jimp/',
    title: 'Move a Jimp avatar crop to PureJsImage',
  },
  {
    task: 'sharp',
    page: '/guides/migrate-from-sharp/',
    title: 'Move a Sharp preview to PureJsImage',
  },
  {
    task: 'lambda',
    page: '/blog/sharp-aws-lambda/',
    title: 'Test a Lambda thumbnail handler locally',
  },
] as const

export function recipePath(page: string): string | undefined {
  const recipe = recipes.find((item) => item.page === page)
  if (recipe) return `/recipes/${recipe.task}.md`
}
