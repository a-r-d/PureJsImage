import assert from 'node:assert/strict'
import { test } from 'node:test'
import ImageOptimizer from '@purejsimage/uppy'
import { installImageWorker } from '@purejsimage/uppy/worker'
import Uppy from '@uppy/core'
import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const pixels = Uint8Array.from({ length: 320 * 240 * 3 }, (_, i) => i * 17)
const jpeg = await images
  .fromRaw(pixels, { width: 320, height: 240, format: 'rgb8' })
  .jpeg()
  .toBuffer()
const photo = new File([Uint8Array.from(jpeg)], 'photo.jpg', {
  type: 'image/jpeg',
  lastModified: 1234,
})

test('defaults fit a detailed photo in 500,000 bytes with an optional smaller size', async (t) => {
  const uppy = new Uppy({ infoTimeout: 1 }).use(ImageOptimizer)
  t.after(() => uppy.destroy())
  // A reproducible high-detail JPEG that misses the limit at quality 65.
  let seed = 1234
  const noise = new Uint8Array(1280 * 960 * 3)
  for (let i = 0; i < noise.length; i++) {
    seed = Math.imul(seed, 1664525) + 1013904223
    noise[i] = seed >>> 24
  }
  const input = await images
    .fromRaw(noise, { width: 1280, height: 960, format: 'rgb8' })
    .jpeg({ quality: 90 })
    .toBuffer()
  const original = new File([Uint8Array.from(input)], 'detail.jpg', { type: 'image/jpeg' })
  assert.ok(original.size > 500_000)
  const id = uppy.addFile(original)
  let uploads = 0
  uppy.addUploader(() => {
    uploads++
  })
  await uppy.upload()
  const optimized = uppy.getFile(id).data
  assert.ok(optimized instanceof File && optimized.size <= 500_000)
  const { width, height } = await (await images.open(optimized)).metadata()
  assert.deepEqual([width, height], [960, 720])
  uppy.cancelAll()
  const plugin = uppy.getPlugin('ImageOptimizer')
  assert.ok(plugin)
  plugin.setOptions({ fallbackWidth: false, maxAttempts: 2 })
  uppy.addFile(original)
  await assert.rejects(uppy.upload(), /maxBytes=500000 in 2 attempts/)
  assert.equal(uploads, 1)
})

test('invalid options fail immediately without changing the active settings', (t) => {
  const uppy = new Uppy().use(ImageOptimizer)
  t.after(() => uppy.destroy())
  const plugin = uppy.getPlugin('ImageOptimizer')
  assert.ok(plugin)
  assert.throws(() => plugin.setOptions({ maxBytes: 0 }), /maxBytes/)
  assert.throws(() => plugin.setOptions({ maxBytes: 33_554_433 }), /maxBytes/)
  assert.throws(() => plugin.setOptions({ maxInputBytes: 33_554_433 }), /maxInputBytes/)
  assert.throws(() => plugin.setOptions({ maxQuality: 101 }), /maxQuality/)
  assert.throws(() => plugin.setOptions({ maxQuality: 64 }), /minQuality/)
  assert.throws(() => plugin.setOptions({ maxAttempts: 101 }), /maxAttempts/)
  assert.throws(() => plugin.setOptions({ fallbackWidth: 0 }), /fallbackWidth/)
  assert.throws(() => plugin.setOptions({ id: 'AnotherPlugin' }), /plugin id/)
  assert.equal(plugin.opts.maxBytes, 500_000)
  assert.equal(plugin.opts.maxQuality, 75)
})

test('a fixed quality and custom fallback width reach the encoder', async (t) => {
  const uppy = new Uppy().use(ImageOptimizer, {
    maxBytes: 10_000,
    fallbackWidth: 80,
    minQuality: 70,
    maxQuality: 70,
    maxAttempts: 2,
  })
  t.after(() => uppy.destroy())
  const id = uppy.addFile(photo)
  await uppy.upload()
  const optimized = uppy.getFile(id).data
  assert.ok(optimized instanceof File)
  const expected = await (await images.open(photo))
    .autoOrient()
    .resize({ width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true })
    .resize({ width: 80, withoutEnlargement: true })
    .jpeg({ quality: 70 })
    .toBuffer()
  assert.deepEqual(new Uint8Array(await optimized.arrayBuffer()), expected)
})

test('upload and retry use the same JPEG under budget and retain metadata', async (t) => {
  assert.equal(typeof installImageWorker, 'function')
  const uppy = new Uppy<{ caption: string }, { ok: boolean }>({
    restrictions: { maxFileSize: 12_000_000, allowedFileTypes: ['image/jpeg'] },
    infoTimeout: 1,
  })
  t.after(() => uppy.destroy())
  const maxBytes = 10_000
  assert.ok(photo.size > maxBytes)
  uppy.use(ImageOptimizer, {
    maxBytes,
    maxWidth: 80,
    format: 'jpeg',
    minQuality: 65,
    autoOrient: true,
  })
  const id = uppy.addFile({
    data: photo,
    name: photo.name,
    type: photo.type,
    meta: { caption: 'A test' },
  })
  const attempts: File[] = []
  uppy.addUploader(async (ids) => {
    assert.deepEqual(ids, [id])
    const file = uppy.getFile(id)
    assert.ok(file.data instanceof File)
    assert.equal(file.data.name, photo.name)
    assert.equal(file.data.type, photo.type)
    assert.equal(file.data.lastModified, photo.lastModified)
    assert.equal(file.meta.caption, 'A test')
    assert.equal(file.size, file.data.size)
    assert.equal(file.progress.bytesTotal, file.size)
    assert.ok(file.size <= maxBytes)
    const raw = await (await images.open(file.data)).toRaw()
    assert.deepEqual([raw.width, raw.height], [80, 60])
    attempts.push(file.data)
    uppy.emit('upload-start', [file])
    if (attempts.length === 1) uppy.emit('upload-error', file, new Error('Synthetic failure'))
    else uppy.emit('upload-success', file, { status: 200, body: { ok: true } })
  })
  assert.equal((await uppy.upload())?.failed?.length, 1)
  assert.equal((await uppy.retryUpload(id))?.successful?.length, 1)
  assert.equal(attempts.length, 2)
  assert.equal(attempts[1], attempts[0])
})

for (const { options, input, error } of [
  { options: { maxBytes: 1 }, input: photo, error: /maxBytes=1/ },
  { options: { maxInputBytes: 10, maxBytes: 100_000 }, input: photo, error: /maxInputBytes/ },
  {
    options: { maxBytes: 1000 },
    input: new File(['test'], 'test.txt', { type: 'text/plain' }),
    error: /local JPEG/,
  },
  {
    options: { maxBytes: 1000 },
    input: new File(['invalid'], 'bad.jpg', { type: 'image/jpeg' }),
    error: /bad.jpg/,
  },
]) {
  test(`rejects ${error} before handing data to the uploader`, async (t) => {
    const uppy = new Uppy({ infoTimeout: 1 }).use(ImageOptimizer, options)
    t.after(() => uppy.destroy())
    const id = uppy.addFile(input)
    let calls = 0
    uppy.addUploader(() => {
      calls++
    })
    await assert.rejects(uppy.upload(), error)
    assert.equal(calls, 0)
    assert.equal(uppy.getFile(id).data, input)
    assert.equal(uppy.getFile(id).progress.preprocess, undefined)
  })
}

test('rejects remote files even when their declared type is JPEG', async (t) => {
  const uppy = new Uppy({ infoTimeout: 1 }).use(ImageOptimizer, { maxBytes: 10_000 })
  t.after(() => uppy.destroy())
  uppy.addFile({ name: photo.name, type: photo.type, isRemote: true, data: { size: 20 } })
  await assert.rejects(uppy.upload(), /local JPEG/)
})

test('cancelAll during compression removes the files and cancels the upload', async (t) => {
  const uppy = new Uppy().use(ImageOptimizer, { maxBytes: 10_000 })
  t.after(() => uppy.destroy())
  uppy.addFile(photo)
  uppy.on('preprocess-progress', () => queueMicrotask(() => uppy.cancelAll()))
  uppy.addUploader(() => assert.fail('Cancelled file uploaded'))
  await uppy.upload()
  assert.deepEqual(uppy.getFiles(), [])
})

test('removing one file leaves only the other file in the upload', async (t) => {
  const uppy = new Uppy().use(ImageOptimizer, { maxBytes: 10_000, maxWidth: 80 })
  t.after(() => uppy.destroy())
  const first = uppy.addFile(photo)
  const second = uppy.addFile(new File([photo], 'second.jpg', { type: photo.type }))
  uppy.once('preprocess-progress', () => queueMicrotask(() => uppy.removeFile(first)))
  const sent: string[] = []
  uppy.addUploader((ids) => {
    sent.push(...ids)
  })
  await uppy.upload()
  assert.deepEqual(sent, [second])
})

for (const replaceFirst of [true, false]) {
  test(`protects ${replaceFirst ? 'an earlier result' : 'the active file'} from replacement mid-batch`, async (t) => {
    const uppy = new Uppy({ infoTimeout: 1 }).use(ImageOptimizer, {
      maxBytes: 10_000,
      maxWidth: 80,
    })
    t.after(() => uppy.destroy())
    const first = uppy.addFile(photo)
    const second = uppy.addFile(new File([photo], 'second.jpg', { type: photo.type }))
    const changed = replaceFirst ? first : second
    const replacement = new File([photo], 'new.jpg', { type: photo.type })
    uppy.on('preprocess-progress', (file) => {
      if (file?.id === second)
        queueMicrotask(() => uppy.setFileState(changed, { data: replacement }))
    })
    uppy.addUploader(() => assert.fail('Unverified replacement uploaded'))
    await assert.rejects(uppy.upload(), /File changed/)
    assert.equal(uppy.getFile(changed).data, replacement)
  })
}

test('a new selection can reuse an ID immediately after cancellation', async (t) => {
  const uppy = new Uppy().use(ImageOptimizer, { maxBytes: 10_000, maxWidth: 80 })
  t.after(() => uppy.destroy())
  const id = uppy.addFile(photo)
  const sent: string[] = []
  uppy.addUploader((ids) => {
    sent.push(...ids)
  })
  const first = uppy.upload()
  uppy.cancelAll()
  assert.equal(uppy.addFile(photo), id)
  await Promise.all([first, uppy.upload()])
  assert.deepEqual(sent, [id])
})

test('tightening a budget invalidates a previous result', async (t) => {
  const uppy = new Uppy({ infoTimeout: 1 }).use(ImageOptimizer, { maxBytes: 10_000, maxWidth: 80 })
  t.after(() => uppy.destroy())
  const plugin = uppy.getPlugin('ImageOptimizer')
  assert.ok(plugin instanceof ImageOptimizer)
  const id = uppy.addFile(photo)
  let calls = 0
  uppy.addUploader(() => {
    calls++
  })
  await uppy.upload()
  const prepared = uppy.getFile(id).data
  plugin.setOptions({ locale: { strings: {} } })
  plugin.setOptions({ maxBytes: 10_000, maxWidth: 80 })
  await uppy.retryUpload(id)
  assert.equal(uppy.getFile(id).data, prepared)
  plugin.setOptions({ maxBytes: 1 })
  await assert.rejects(uppy.retryUpload(id), /maxBytes=1/)
  assert.equal(calls, 2)
})

test('removing the plugin in a preceding hook prevents stale compression and upload', async (t) => {
  const uppy = new Uppy({ infoTimeout: 1 })
  t.after(() => uppy.destroy())
  uppy.addPreProcessor(() => {
    const plugin = uppy.getPlugin('ImageOptimizer')
    assert.ok(plugin)
    uppy.removePlugin(plugin)
  })
  uppy.use(ImageOptimizer)
  const id = uppy.addFile(photo)
  uppy.addUploader(() => assert.fail('Uploaded after uninstall'))
  await assert.rejects(uppy.upload(), /removed during upload/)
  assert.equal(uppy.getFile(id).data, photo)
})

test('uninstalling during preprocessing aborts the job and detaches the hook', async (t) => {
  const uppy = new Uppy({ infoTimeout: 1 }).use(ImageOptimizer, { maxBytes: 10_000, maxWidth: 80 })
  t.after(() => uppy.destroy())
  const plugin = uppy.getPlugin('ImageOptimizer')
  assert.ok(plugin)
  const id = uppy.addFile(photo)
  uppy.once('preprocess-progress', () => uppy.removePlugin(plugin))
  let calls = 0
  uppy.addUploader(() => {
    calls++
  })
  await assert.rejects(uppy.upload(), /abort/i)
  assert.equal(calls, 0)
  await uppy.upload()
  assert.equal(calls, 1)
  assert.equal(uppy.getFile(id).data, photo)
})
