import { previews } from './previews.ts'

const sample = await Deno.readFile('../../docs-astro/public/assets/readme/whole-slide-viewer.jpg')
const outputs = await previews(sample)
await Deno.mkdir('.output', { recursive: true })
for (const [name, data] of Object.entries(outputs)) {
  const path = `.output/${name}.jpg`
  await Deno.writeFile(path, data)
  console.log(path, data.byteLength, 'bytes')
}
