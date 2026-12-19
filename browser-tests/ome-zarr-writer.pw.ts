import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { createScientificPathContext } from '../src/scientific/node.ts'
import { type OmeZarrSink, writeOmeZarrStack } from '../src/scientific/ome-zarr/index.ts'
import { createOmeZarrDirectorySink } from '../src/scientific/ome-zarr/node.ts'
import { lifReader } from '../src/scientific/readers/lif.ts'

test('a resumed portable CZYX export reopens and matches a fresh Node directory byte for byte', async ({
  page,
}) => {
  const file = 'tests/fixtures/scientific-containers/channels.lif'
  const bundle = await build({
    stdin: {
      contents: `
        export * from './examples/verified-measurements/memory-zarr.ts'
        export { createVirtualOmeZarrStore } from 'purejsimage/scientific'
        export { preflightOmeZarrStack } from 'purejsimage/scientific/writers/ome-zarr'
      `,
      loader: 'ts',
      resolveDir: process.cwd(),
    },
    tsconfigRaw: {},
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const body = bundle.outputFiles[0]?.text
  if (!body) throw Error('Missing browser bundle')
  await page.route('/stack.html', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.route('/writer.js', (route) => route.fulfill({ contentType: 'text/javascript', body }))
  await page.route('/channels.lif', (route) => route.fulfill({ path: file }))
  await page.goto('/stack.html')
  const browser = await page.evaluate(async (modulePath) => {
    const {
      exportLeicaStack,
      openMemoryStack,
      memoryZarrSink,
      createVirtualOmeZarrStore,
      preflightOmeZarrStack,
    }: Pick<typeof import('purejsimage/scientific/writers/ome-zarr'), 'preflightOmeZarrStack'> &
      typeof import('../examples/verified-measurements/memory-zarr.ts') &
      Pick<typeof import('purejsimage/scientific'), 'createVirtualOmeZarrStore'> = await import(
      modulePath
    )
    const input = new File([await (await fetch('/channels.lif')).blob()], 'private.lif')
    const { sink, objects } = memoryZarrSink()
    const conversion = { fidelity: 'report', tileWidth: 2, tileHeight: 2 } as const
    const damaged: OmeZarrSink = {
      async begin(mode, signal) {
        const session = await sink.begin(mode, signal)
        return {
          ...session,
          async put(key, bytes, prefix, signal) {
            if (key === '.zattrs') bytes[0] = 0
            await session.put(key, bytes, prefix, signal)
          },
        }
      },
    }
    try {
      await exportLeicaStack(input, 'Scan', damaged, { conversion })
      throw Error('Expected a metadata mismatch')
    } catch (error) {
      if (!(error instanceof Error && error.message.includes('content mismatch for .zattrs')))
        throw error
    }
    if (objects.size) throw Error('Damaged stack survived cleanup')
    // Leave an earlier hole and a short, corrupt later tile. Resume must
    // refuse before making even a single write to the checkpoint.
    const broken = memoryZarrSink()
    const interrupted: OmeZarrSink = {
      async begin(mode, signal) {
        const session = await broken.sink.begin(mode, signal)
        return {
          ...session,
          async put(key, bytes, prefix, signal) {
            if (key === '0/0/0/0/0') return
            if (key === '0/0/0/0/1') {
              await session.put(key, Uint8Array.of((bytes[0] ?? 0) ^ 255), prefix, signal)
              throw Error('Stopped at second tile')
            }
            await session.put(key, bytes, prefix, signal)
          },
        }
      },
    }
    try {
      await exportLeicaStack(input, 'Scan', interrupted, { conversion, mode: 'checkpoint' })
      throw Error('Expected a failed write')
    } catch (error) {
      if (!(error instanceof Error && error.message === 'Stopped at second tile')) throw error
    }
    try {
      await exportLeicaStack(input, 'Scan', broken.sink, { conversion, mode: 'resume' })
      throw Error('Expected a mismatched prefix')
    } catch (error) {
      if (!(error instanceof Error && error.message.includes('mismatch for 0/0/0/0/1'))) throw error
    }
    if (broken.objects.size !== 2 || broken.objects.has('0/0/0/0/0'))
      throw Error('Changed a conflicting checkpoint')
    const old = await sink.begin('create')
    await old.abort(true)
    const controller = new AbortController()
    try {
      await exportLeicaStack(input, 'Scan', sink, {
        conversion,
        mode: 'checkpoint',
        signal: controller.signal,
        onProgress({ phase, completed }) {
          if (phase === 'write' && completed === 4) controller.abort()
        },
      })
      throw Error('Expected interruption')
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) throw error
    }
    if (objects.has('.zgroup')) throw Error('Partial group exposed')
    const partial = objects.size
    await old.abort(true)
    if (objects.size !== partial) throw Error('Closed session removed a later checkpoint')
    const result = await exportLeicaStack(input, 'Scan', sink, { conversion, mode: 'resume' })
    await old.abort(true)
    const doc = await openMemoryStack(objects)
    try {
      const dataset = await doc.openDataset('image')
      const { axes, sampleType, components, capabilities } = dataset.descriptor
      const preflight = preflightOmeZarrStack(
        {
          schemaVersion: 1,
          axes: axes.map((axis) =>
            axis.id === 'x'
              ? {
                  ...axis,
                  coordinates: { type: 'linear', origin: 2 ** 53 + 2, step: 1.5 },
                }
              : axis,
          ),
          sampleType,
          components,
          capabilities: { ...capabilities, resolutionLevels: false },
        },
        conversion,
      )
      if (
        preflight.status !== 'refused' ||
        !preflight.fields.some(
          (field) =>
            field.field === 'x' &&
            field.disposition === 'unsupported' &&
            field.reason.includes('collapse'),
        )
      )
        throw new Error('Expected a refusal for repeated X positions')
      const volume = createVirtualOmeZarrStore(dataset, {
        fixedIndices: [{ axisId: 'c', index: 0 }],
        includeZ: true,
        tileSize: 2,
      })
      const tile = await volume.get('0/0.0.0')
      const original = objects.get('0/0/0/0/0')
      if (
        !tile ||
        !original ||
        tile.length !== original.length ||
        !tile.every((v, i) => v === original[i])
      )
        throw new Error('Reopened virtual chunk differs')
      const values: number[] = []
      for await (const block of dataset.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [
          { axisId: 'c', index: 0 },
          { axisId: 'z', index: 0 },
        ],
      })) {
        const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        for (let y = 0; y < block.height; y++)
          for (let x = 0; x < block.width; x++)
            values[(block.y + y) * 3 + block.x + x] = view.getFloat32(y * block.stride + x * 4)
        block.release?.()
      }
      return {
        partial,
        values,
        reused: result.reusedChunks,
        verified: result.verifiedChunks,
        items: [...objects].map(([key, data]) => ({ key, bytes: Array.from(data) })),
      }
    } finally {
      await doc.close?.()
    }
  }, '/writer.js')
  expect(browser).toMatchObject({
    partial: 5,
    reused: 4,
    verified: 12,
    values: [99.5, 100.5, 101.5, 109.5, 110.5, 111.5],
  })
  const root = await mkdtemp(join(tmpdir(), 'ome-browser-'))
  const target = join(root, 'stack')
  try {
    const doc = await lifReader.open(await createScientificPathContext(file, { id: 'primary' }))
    try {
      const scan = await doc.openDataset('Scan')
      await writeOmeZarrStack(scan, createOmeZarrDirectorySink(target), {
        conversion: { fidelity: 'report', tileWidth: 2, tileHeight: 2 },
      })
    } finally {
      await doc.close?.()
    }
    expect(browser.items).toHaveLength(17)
    for (const { key, bytes } of browser.items)
      expect(bytes, key).toEqual([...(await readFile(join(target, key)))])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
