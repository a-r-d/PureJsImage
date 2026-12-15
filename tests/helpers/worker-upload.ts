import { compressUpload, createUploadClient } from '../../examples/worker-upload.ts'
import { createImageLibrary, ImageError } from '../../src/browser.ts'
import { jpegCodec } from '../../src/codec-entries/jpeg.ts'
import { pngCodec } from '../../src/codec-entries/png.ts'
import { webpCodec } from '../../src/codec-entries/webp.ts'
import { encodeToSize } from '../../src/encode-to-size.ts'
import { createImageWorker } from '../../src/worker.ts'

const same = (actual: Uint8Array, expected: Uint8Array, name: string) => {
  if (actual.length !== expected.length || actual.some((v, i) => v !== expected[i]))
    throw new Error(`Worker output differs from direct pipeline for ${name}`)
}

const rejected = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    if (error instanceof ImageError) return error.code
    if (error instanceof DOMException) return error.name
    throw error
  }
  throw new Error('Expected worker rejection')
}

// Messages sent directly to the worker bypass the client's typed job shape.
const checkInvalidJobs = async (url: string) => {
  const worker = new Worker(url, { type: 'module' })
  try {
    const input = new ArrayBuffer(1)
    for (const message of [
      { job: { format: 'jpeg', sizeTarget: { maxBytes: 100 } } },
      { input, job: { format: 'jpeg', autoOrient: 'true' } },
      { input, job: { format: 'jpeg', crop: { x: -1, y: 0, width: 1, height: 1 } } },
      { input, job: { format: 'png', resize: { width: 1.5 } } },
      { input, job: { format: 'png', sizeTarget: { maxBytes: 100 } } },
      { input, job: { format: 'avif', sizeTarget: { maxBytes: 100 } } },
      { input, job: { format: 'webp', sizeTarget: null } },
      { input, job: { format: 'webp', sizeTarget: {} } },
    ]) {
      const reply = await new Promise<unknown>((resolve, reject) => {
        worker.onmessage = (event: MessageEvent<unknown>) => resolve(event.data)
        worker.onerror = reject
        worker.postMessage({ id: 1, ...message })
      })
      if (
        !reply ||
        typeof reply !== 'object' ||
        !('code' in reply) ||
        reply.code !== 'INVALID_INPUT'
      )
        throw new Error('Worker accepted an invalid job')
    }
  } finally {
    worker.terminate()
  }
}

export const run = async (code: string, samples: number[][]) => {
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
  let current: Worker | undefined
  const client = createUploadClient(() => {
    current = new Worker(url, { type: 'module' })
    return current
  })
  const images = createImageLibrary([jpegCodec, pngCodec, webpCodec])
  const size = async (bytes: Uint8Array) => {
    const { width, height } = await (await images.open(bytes)).metadata()
    return [width, height]
  }
  try {
    await checkInvalidJobs(url)
    const crop = { x: 7, y: 12, width: 23, height: 17 }
    const resize = { width: 15 }
    for (const [index, sample] of samples.entries()) {
      const input = Uint8Array.from(sample)
      const direct = (await images.open(input)).autoOrient().crop(crop).resize(resize)
      const png = await client.run(input, { autoOrient: true, crop, resize, format: 'png' })
      same(png, await direct.png().toBuffer(), `orientation ${index + 1}`)
    }
    const portrait = samples[5]
    if (!portrait) throw new Error('Missing EXIF 6 photo')
    const input = Uint8Array.from(portrait)
    const file = new File([input], 'portrait.jpg', { type: 'image/jpeg' })
    const raw = await images.open(file)
    const upright = raw.autoOrient()
    const defaultJob = { format: 'jpeg', quality: 30 } as const
    const original = await client.run(file, defaultJob)
    same(original, await raw.jpeg({ quality: 30 }).toBuffer(), 'orientation off by default')
    same(await client.run(file, { ...defaultJob, autoOrient: false }), original, 'orientation off')
    const progress: string[] = []
    for (const format of ['jpeg', 'webp'] as const) {
      const resize = { width: 36, withoutEnlargement: true }
      const image = upright.resize(resize)
      const maxBytes = (await image[format]({ quality: 48 }).toBuffer()).length
      const sizeTarget = { maxBytes, minQuality: 35, maxAttempts: 6 }
      const expected = await encodeToSize(image[format]({ quality: 90 }), sizeTarget)
      if (expected.attempts < 2) throw new Error('Expected quality search')
      const output = await client.run(file, {
        format,
        quality: 90,
        autoOrient: true,
        resize,
        sizeTarget,
      })
      same(output, expected.data, format)
      const worker = current
      if (!worker) throw new Error('Missing upload worker')
      const decodes = await new Promise<unknown>((resolve) => {
        worker.addEventListener('message', (event: MessageEvent<unknown>) => resolve(event.data), {
          once: true,
        })
        worker.postMessage('decode-count')
      })
      if (decodes !== expected.attempts) throw new Error('Expected a fresh decode on each attempt')
    }
    const fallback = await upright.resize({ width: 12 }).jpeg({ quality: 75 }).toBuffer()
    const sizeTarget = {
      maxBytes: fallback.length,
      minQuality: 75,
      maxAttempts: 2,
      fallbackWidth: 12,
    }
    const job = { autoOrient: true, format: 'jpeg', quality: 75, sizeTarget } as const
    const pending = client.run(file, job, { onProgress: (stage) => progress.push(stage) })
    const queued = { ...job, sizeTarget: { ...sizeTarget } }
    const waiting = client.run(file, queued)
    queued.sizeTarget.maxBytes = 1
    const smaller = await pending
    same(smaller, fallback, 'fallback width at exact byte budget')
    same(await waiting, fallback, 'queued job snapshot')
    const impossible = await rejected(
      client.run(file, {
        ...job,
        sizeTarget: { ...sizeTarget, maxBytes: fallback.length - 1 },
      }),
    )
    const serverLimit = await rejected(
      client.run(file, {
        format: 'jpeg',
        quality: 100,
        sizeTarget: { maxBytes: 1_000_000, minQuality: 100 },
      }),
    )
    const limited = await encodeToSize(upright.jpeg(), { maxBytes: 2048 })
    if (limited.attempts < 2) throw new Error('Expected the worker limit to lower quality')
    same(
      await client.run(file, {
        format: 'jpeg',
        autoOrient: true,
        sizeTarget: { maxBytes: 1_000_000 },
      }),
      limited.data,
      'worker limit with the default quality ceiling',
    )
    for (const sizeTarget of [
      { maxBytes: 0 },
      { maxBytes: 1.5 },
      { maxBytes: 1000, minQuality: 76 },
      { maxBytes: 1000, maxAttempts: 101 },
      { maxBytes: 1000, fallbackWidth: -1 },
    ]) {
      const invalid = await rejected(client.run(input, { ...job, sizeTarget }, { transfer: true }))
      if (invalid !== 'INVALID_INPUT' || !input.length)
        throw new Error('Invalid target must fail before transfer')
    }
    for (const invalidJob of [
      { crop: { ...crop, x: -1 } },
      { crop: { ...crop, y: NaN } },
      { crop: { ...crop, width: 0 } },
      { crop: { ...crop, height: 2.5 } },
      { resize: { width: Infinity } },
      { resize: { height: -1 } },
      { resize: { width: 15, fit: 'cover' } },
    ] as const) {
      const invalid = await rejected(
        client.run(input, { ...defaultJob, ...invalidJob }, { transfer: true }),
      )
      if (invalid !== 'INVALID_INPUT' || !input.length)
        throw new Error('Invalid dimensions must fail before transfer')
    }

    const controller = new AbortController()
    const active = rejected(
      client.run(file, job, {
        signal: controller.signal,
        onProgress(stage) {
          if (stage === 'processing') controller.abort()
        },
      }),
    )
    const recovery = compressUpload(client, file, 2048, new AbortController().signal)
    const abort = await active
    const prepared = await recovery
    if (prepared.length > 2048) throw new Error('Example exceeded upload limit')

    const transferred = input.slice()
    same(await client.run(transferred, job, { transfer: true }), fallback, 'transferred upload')
    for (const missing of [new File([], 'empty.jpg'), transferred, transferred.buffer]) {
      if ((await rejected(client.run(missing, job))) !== 'INVALID_INPUT')
        throw new Error('Expected empty or detached upload to be rejected')
    }

    const staleUrl = URL.createObjectURL(
      new Blob(['onmessage = ({data}) => postMessage({id:data.id,output:new ArrayBuffer(2)})'], {
        type: 'text/javascript',
      }),
    )
    const stale = createImageWorker(() => new Worker(staleUrl))
    try {
      const staleWorker = await rejected(
        stale.run(file, { format: 'jpeg', sizeTarget: { maxBytes: 1 } }),
      )
      const staleOrientation = await rejected(stale.run(file, { ...defaultJob, autoOrient: true }))
      const staleResize = await rejected(
        stale.run(file, { ...defaultJob, resize: { width: 12, withoutReduction: true } }),
      )
      const staleTarget = await rejected(
        stale.run(file, { format: 'jpeg', sizeTarget: { maxBytes: 2048 } }),
      )
      if ((await stale.run(file, defaultJob)).length !== 2)
        throw new Error('Older workers must still handle ordinary jobs')
      return {
        defaultSize: await size(original),
        uprightSize: await size(prepared),
        fallbackSize: await size(smaller),
        progress,
        abort,
        impossible,
        serverLimit,
        staleWorker,
        staleOrientation,
        staleResize,
        staleTarget,
      }
    } finally {
      stale.close()
      URL.revokeObjectURL(staleUrl)
    }
  } finally {
    client.close()
    URL.revokeObjectURL(url)
  }
}
