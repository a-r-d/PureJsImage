import { createImageLibrary, ImageError, Uint8ArraySink } from '../../src/browser.ts'
import { jpegCodec } from '../../src/codec-entries/jpeg.ts'
import { explainImage } from '../../src/evidence.ts'
import { encodeWithBudget, explainVariants, variants } from '../../src/variants.ts'

export const run = async (data: number[]) => {
  const image = await createImageLibrary([jpegCodec]).open(new Blob([Uint8Array.from(data)]))
  const budget = { maxWorkingBytes: 64 * 1024 * 1024 }
  const pipeline = image.resize({ width: 64 }).jpeg()
  const memory = (await explainImage(pipeline, budget)).workingMemory
  if (!memory?.fits) throw new Error('Missing budget')
  const bytes = await encodeWithBudget(pipeline, { maxWorkingBytes: memory.requiredBytes })
  const expected = await pipeline.toUint8Array()
  if (bytes.length !== expected.length || bytes.some((x, i) => expected[i] !== x))
    throw new Error('Unexpected JPEG')
  const sink = new Uint8ArraySink()
  const requests = {
    first: { width: 64, format: 'jpeg' },
    second: { width: 64, format: 'jpeg', sink },
  } as const
  const plan = await explainVariants(image, requests, budget)
  const files = await variants(image, requests, budget)
  if (
    !plan[0]?.workingMemory?.fits ||
    files.first.length !== bytes.length ||
    sink.toUint8Array().length !== bytes.length
  )
    throw new Error('Unexpected variants')
  try {
    await encodeWithBudget(pipeline, { maxWorkingBytes: memory.requiredBytes - 1 })
    throw new Error('Budget was ignored')
  } catch (error) {
    if (!(error instanceof ImageError && error.code === 'LIMIT_EXCEEDED')) throw error
  }
  const enlarged = image
    .autoOrient()
    .resize({ width: 1920, height: 1920, fit: 'fill', kernel: 'bilinear' })
    .jpeg()
  const largePlan = await explainImage(enlarged, {
    destination: 'sink',
    maxWorkingBytes: 6 * 1024 * 1024,
  })
  if (largePlan.workingMemory?.fits !== false) throw new Error('Missing enlarged orientation store')
  const destination = new Uint8ArraySink()
  const options = { quality: 80 }
  Reflect.set(options, 'progressive', 'yes')
  try {
    await variants(
      image,
      {
        first: { width: 16, format: 'jpeg', sink: destination },
        second: { width: 32, format: 'jpeg', options },
      },
      { maxBatchBytes: 1 },
    )
    throw new Error('Expected invalid JPEG options to be rejected')
  } catch (error) {
    if (!(error instanceof ImageError && error.code === 'INVALID_INPUT')) throw error
  }
  if (destination.toUint8Array().length) throw new Error('Published an invalid batch')
  return { plan, memory, bytes: Array.from(bytes), enlarged: largePlan.workingMemory }
}
