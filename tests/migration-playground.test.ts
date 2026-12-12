import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { avatar } from '../examples/migrations/jimp.ts'
import { resizePhoto } from '../examples/migrations/playground/recipes.ts'
import { preview } from '../examples/migrations/sharp.ts'

it('produces the same JPEGs from the browser starter and both Node migration guides', async () => {
  const bytes = await readFile(
    new URL('../examples/migrations/playground/sample.jpg', import.meta.url),
  )
  const outputs = await resizePhoto(new Blob([bytes], { type: 'image/jpeg' }))
  expect(outputs.avatar.type).toBe('image/jpeg')
  expect(outputs.preview.type).toBe('image/jpeg')
  expect(Buffer.from(await outputs.avatar.arrayBuffer()).equals(await avatar(bytes))).toBe(true)
  expect(Buffer.from(await outputs.preview.arrayBuffer()).equals((await preview(bytes)).data)).toBe(
    true,
  )
})
