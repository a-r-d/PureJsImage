import { createImageLibrary } from '../src/browser.ts'
import { browserRuntime } from '../src/browser-runtime.ts'
import { jpegxlCodec } from '../src/codec-entries/jpegxl.ts'
import { type JpegXlEncodeJob, runJpegXlEncodeJob } from '../src/codecs/jpegxl-parallel-encode.ts'
import { embedJpegXlGainMap, readJpegXlGainMap, renderJpegXlGainMap } from '../src/jpegxl.ts'

import { decodeBands } from '../tests/helpers/jpegxl-bands.ts'

const images = createImageLibrary([jpegxlCodec])

export const verifyGainMap = async () => {
  const rgb = new Uint8Array(8 * 4 * 3).fill(160)
  const map = Uint8Array.of(0, 0, 255, 255, 0, 0, 255, 255)
  const base = await images
    .fromRaw(rgb, { width: 8, height: 4, format: 'rgb8' })
    .jpegxl()
    .toUint8Array()
  const encoded = await images
    .fromRaw(map, { width: 4, height: 2, format: 'gray8' })
    .jpegxl()
    .toUint8Array()
  const combined = await embedJpegXlGainMap(base, encoded)
  const extracted = await readJpegXlGainMap(combined)
  if (!extracted) throw new Error('Missing gain map')
  const raw = await (await images.open(combined)).toRaw()
  const recovered = await (await images.open(extracted.codestream)).toRaw()
  const hdr = await renderJpegXlGainMap(combined, { displayBoost: 4 })
  return {
    sdr: raw.data.length === rgb.length && rgb.every((v, i) => raw.data[i] === v),
    map: recovered.data.length === map.length && map.every((v, i) => recovered.data[i] === v),
    gain: extracted.metadata.maximum,
    format: hdr.format,
    shadow: hdr.data[0],
    highlight: hdr.data[21],
  }
}

export const verifyWorker = async () => {
  const worker = await browserRuntime.createJpegXlWorker?.()
  if (!worker) return 'unavailable'
  try {
    const pixels = Uint8Array.from({ length: 33 * 17 * 3 }, (_, i) => i * 31)
    const job: JpegXlEncodeJob = {
      kind: 'encode',
      width: 33,
      height: 17,
      pixels,
      format: 'rgb8',
      workingBytes: 16777216,
      limit: 1048576,
      outputLimit: 1048576,
    }
    const expected = await runJpegXlEncodeJob(job)
    const actual = await worker.run(job, [pixels.buffer])
    if (!actual) return 'unavailable'
    return pixels.byteLength === 0 &&
      expected.length === actual.length &&
      actual.every((v, i) => v === expected[i])
      ? 'matched'
      : 'mismatch'
  } finally {
    await worker.close()
  }
}

export const verifyBands = async () => {
  const width = 513
  const height = 259
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i * 19 + (i >>> 10))
  const input = images.fromRaw(pixels, { width, height, format: 'rgb8' })
  const bytes = await input.jpegxl({ mode: 'lossy', effort: 1, distance: 1 }).toUint8Array()
  const bands = await decodeBands(bytes, browserRuntime)
  if (!bands || bands.length !== pixels.length) throw new Error('Missing browser worker result')
  const rgba = await (await images.open(bytes)).toRaw({ format: 'rgba8' })
  for (let p = 0; p < width * height; p++) {
    for (let c = 0; c < 3; c++)
      if (bands[p * 3 + c] !== rgba.data[p * 4 + c]) throw new Error('Worker pixels changed')
    if (rgba.data[p * 4 + 3] !== 255) throw new Error('Unexpected alpha')
  }
  const lossless = await input.jpegxl().toUint8Array()
  const raw = await (await images.open(lossless)).toRaw()
  return pixels.length === raw.data.length && pixels.every((v, i) => raw.data[i] === v)
}
