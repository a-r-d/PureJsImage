import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

type Consumer = Pick<
  typeof import('purejsimage/scientific/browser'),
  'createScientificFileContext'
> &
  Pick<typeof import('purejsimage/scientific/readers/xisf'), 'xisfReader'>

test('XISF reads inline hex and embedded base64 with and without native byte decoders', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        export { createScientificFileContext } from 'purejsimage/scientific/browser'
        export { xisfReader } from 'purejsimage/scientific/readers/xisf'
      `,
    },
    tsconfigRaw: {},
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const body = bundle.outputFiles[0]?.text
  if (!body) throw new Error('Missing XISF consumer bundle')
  await page.route('/xisf.js', (route) => route.fulfill({ contentType: 'text/javascript', body }))
  await page.route('/xisf.html', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  for (const fallback of [false, true]) {
    await page.goto('/xisf.html')
    const values = await page.evaluate(
      async ({ url, fallback }) => {
        if (fallback) {
          Object.defineProperty(Uint8Array, 'fromHex', { value: undefined })
          Object.defineProperty(Uint8Array, 'fromBase64', { value: undefined })
        }
        const { createScientificFileContext, xisfReader }: Consumer = await import(url)
        const header = new TextEncoder().encode(`<xisf version="1.0">
        <Image sampleFormat="UInt8" geometry="2:1:1" location="inline:hex">FF 0a</Image>
        <Image sampleFormat="UInt8" geometry="2:1:1" location="embedded">
          <Data encoding="base64"> A QI </Data>
        </Image>
      </xisf>`)
        const prefix = new Uint8Array(16)
        prefix.set(new TextEncoder().encode('XISF0100'))
        new DataView(prefix.buffer).setUint32(8, header.length, true)
        const file = new File([prefix, header], 'inline.xisf')
        const doc = await xisfReader.open(createScientificFileContext(file))
        const samples: number[] = []
        for (const id of ['image-0', 'image-1']) {
          const ds = await doc.openDataset(id)
          for await (const block of ds.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
            samples.push(...block.data)
            block.release?.()
          }
        }
        return samples
      },
      { url: '/xisf.js', fallback },
    )
    expect(values).toEqual([255, 10, 1, 2])
  }
})
