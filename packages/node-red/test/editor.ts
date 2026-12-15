import assert from 'node:assert/strict'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { chromium } from '@playwright/test'
import RED from 'node-red'
import flow from '../examples/photo.json' with { type: 'json' }

test('load the sample in the Node-RED editor and inspect the compression dialog', async (t) => {
  const userDir = await mkdtemp(join(tmpdir(), 'purejsimage-editor-'))
  t.after(() => rm(userDir, { recursive: true, force: true }))
  const sample = new URL(
    '../../../docs-astro/public/assets/readme/whole-slide-viewer.jpg',
    import.meta.url,
  )
  await copyFile(sample, join(userDir, 'photo.jpg'))
  await copyFile(
    new URL('../../../docs-astro/public/research/hdr-gain-maps/paired.jpg', import.meta.url),
    join(userDir, 'paired.jpg'),
  )
  const nodes: object[] = flow.map((node) =>
    node.type === 'inject' ? { ...node, once: true } : node,
  )
  const z = flow.find((node) => node.type === 'tab')?.id
  const actions = ['metadata', 'validate', 'transform', 'compress']
  nodes.push(
    {
      z,
      id: 'start',
      type: 'inject',
      once: true,
      onceDelay: 0.1,
      x: 130,
      y: 320,
      wires: [['read']],
    },
    {
      z,
      id: 'read',
      type: 'file in',
      filename: 'paired.jpg',
      filenameType: 'str',
      format: '',
      x: 300,
      y: 320,
      wires: [actions],
    },
    ...actions.map((action, i) => ({
      z,
      id: action,
      type: `purejsimage-${action}`,
      name: `Test ${action}`,
      x: 500,
      y: 260 + 60 * i,
      wires: [['unexpected']],
    })),
    { z, id: 'unexpected', type: 'debug', name: 'Unexpected success', x: 740, y: 320, wires: [] },
    { z, id: 'errors', type: 'catch', scope: actions, x: 500, y: 500, wires: [['failures']] },
    { z, id: 'failures', type: 'debug', name: 'Expected errors', x: 740, y: 500, wires: [] },
  )
  await writeFile(join(userDir, 'flows.json'), JSON.stringify(nodes))
  const server = createServer()
  const settings = {
    userDir,
    flowFile: 'flows.json',
    fileWorkingDirectory: userDir,
    uiHost: '127.0.0.1',
    uiPort: 0,
    httpAdminRoot: '/',
    httpNodeRoot: false,
    functionExternalModules: false,
    telemetry: { enabled: false },
    editorTheme: { tours: false, projects: { enabled: false } },
  } as const
  RED.init(server, settings)
  server.on('request', RED.httpAdmin)
  await new Promise<void>((resolve) => server.listen(0, settings.uiHost, resolve))
  t.after(() => {
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  t.after(() => RED.stop())
  const information = new Promise<unknown>((resolve, reject) => {
    const failures = new Set<string>()
    let details: unknown
    const timeout = setTimeout(() => reject(new Error('Missing sample image output')), 20000)
    t.after(() => clearTimeout(timeout))
    RED.hooks.add('onReceive', ({ destination, msg }) => {
      if (destination.node.name === 'Upload details') details = msg.image
      if (destination.node.name === 'Unexpected success')
        reject(new Error('Accepted a multi-picture JPEG'))
      if (destination.node.name === 'Expected errors') {
        const error = msg.error
        assert.ok(error && typeof error === 'object' && 'message' in error && 'source' in error)
        assert.match(String(error.message), /LIMIT_EXCEEDED: Expected a single image frame/)
        const source = error.source
        assert.ok(source && typeof source === 'object' && 'id' in source)
        assert.ok(actions.includes(String(source.id)))
        failures.add(String(source.id))
      }
      if (details && failures.size === actions.length) resolve(details)
    })
  })
  await RED.start()
  const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(15000)
  const origin = `http://127.0.0.1:${address.port}`
  const example = await fetch(`${origin}/library/examples/flows/@purejsimage/node-red/photo`)
  assert.ok(example.ok)
  assert.deepEqual(await example.json(), flow)
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  const errors: Error[] = []
  page.on('pageerror', (error) => errors.push(error))
  await page.goto(origin)
  await page.locator('.red-ui-flow-node-group').filter({ hasText: 'Prepare JPEG' }).dblclick()
  assert.equal(await page.locator('#node-input-maxBytes').inputValue(), '100000')
  assert.equal(await page.locator('#node-input-format').inputValue(), 'jpeg')
  assert.equal(await page.locator('#node-input-minQuality').inputValue(), '45')
  assert.equal(await page.locator('#node-input-fallbackWidth').inputValue(), '640')
  await page.locator('#node-dialog-cancel').click()
  await page.locator('.red-ui-flow-node-group').filter({ hasText: 'Test transform' }).dblclick()
  const quality = page.locator('#node-input-quality')
  assert.equal(await quality.inputValue(), '90')
  assert.equal(await page.locator('#node-input-maxInputBytes').inputValue(), '10000000')
  assert.equal(await page.locator('#node-input-maxPixels').inputValue(), '20000000')
  assert.ok(await quality.isEnabled())
  await page.locator('#node-input-format').selectOption('png')
  assert.ok(await quality.isDisabled())
  await page.locator('#node-input-fit').selectOption('original')
  assert.ok(await page.locator('#node-input-maxWidth').isDisabled())
  assert.ok(await page.locator('#node-input-maxHeight').isDisabled())
  await page.locator('#node-dialog-cancel').click()
  await page.locator('#node-dialog-cancel').waitFor({ state: 'hidden' })
  await page.keyboard.press('Control+i')
  await page.locator('#red-ui-clipboard-dialog-import-tabs').getByText('Examples').click()
  const examples = page.locator('#red-ui-clipboard-dialog-import-tab-examples')
  await examples.getByText('@purejsimage/node-red', { exact: true }).click()
  await examples.getByText('photo', { exact: true }).click()
  assert.ok(await page.locator('#red-ui-clipboard-dialog-ok').isEnabled())
  assert.deepEqual(errors, [])
  assert.deepEqual(await information, {
    inputBytes: 231879,
    maxBytes: 100000,
    bytes: 87677,
    width: 640,
    height: 395,
    quality: 90,
    attempts: 3,
    format: 'jpeg',
    mimeType: 'image/jpeg',
  })
})
