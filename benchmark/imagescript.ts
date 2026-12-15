import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'
import packageJson from '../package.json' with { type: 'json' }

const matrix = [
  [0, 0, 1, 0, 0],
  [0, -1, 0, 0, 1],
  [1, 0, 0, 0, 0],
  [0, 0, 0, 1, 0],
]

function fixture(width: number, height: number) {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      rgba[i] = x
      rgba[i + 1] = y
      rgba[i + 2] = (x ^ y) & 255
      rgba[i + 3] = (x + 3 * y) & 255
    }
  }
  return rgba
}

async function measure(engine: string, task: string, phase: string) {
  const edit = task === 'rgba-matrix'
  const width = edit ? 1024 : 256
  const height = edit ? 768 : 160
  const rgba = fixture(width, height)
  let input: Uint8Array = rgba
  if (!edit) {
    const png = new PNG({ width, height })
    png.data.set(rgba)
    input = PNG.sync.write(png)
  }
  const hash = createHash('sha256').update(input).digest('hex')
  const expected = rgba.slice()
  if (edit) {
    for (let i = 0; i < expected.length; i += 4) {
      expected[i] = Number(rgba[i + 2])
      expected[i + 1] = 255 - Number(rgba[i + 1])
      expected[i + 2] = Number(rgba[i])
    }
  }

  // Import just the selected engine in each child. Start timing after imports.
  let run: () => Promise<Uint8Array>
  if (engine === 'purejsimage') {
    const { createImageLibrary } = await import('purejsimage')
    const { pngCodec } = await import('purejsimage/codecs/png')
    const { avifCodec } = await import('purejsimage/codecs/avif')
    const { recomb } = await import('purejsimage/filters')
    const images = createImageLibrary([pngCodec, avifCodec])
    run = async () => {
      if (!edit) return (await images.open(input)).avif({ lossless: 'rgb' }).toUint8Array()
      const image = images.fromRaw(input, { width, height, format: 'rgba8', ownership: 'borrow' })
      const pixels = await image.filter(recomb(matrix)).toRaw()
      if (pixels.format !== 'rgba8') throw new Error('Expected RGBA8')
      return pixels.data
    }
  } else {
    const { Image } = await import('imagescript')
    const flat = matrix.flat()
    run = async () => {
      if (!edit)
        return (await Image.decode(input, { threads: 1 })).encodeAVIF({ quality: 100, threads: 1 })
      const image = new Image(width, height)
      image.bitmap.set(input)
      const output = image.colorMatrix(flat).bitmap
      return new Uint8Array(output.buffer, output.byteOffset, output.byteLength)
    }
  }
  const warm = phase === 'warm'
  if (warm) {
    await run()
    if (!global.gc) throw new Error('Run warm measurements with --expose-gc')
    global.gc()
    await new Promise<void>((resolve) => setImmediate(resolve))
    global.gc()
  }
  const baseline = process.memoryUsage()
  const times: number[] = []
  let result: Uint8Array = new Uint8Array()
  let firstHash: string | undefined
  for (let j = 0; j < (warm ? 3 : 1); j++) {
    result = new Uint8Array()
    const start = performance.now()
    result = await run()
    times.push(performance.now() - start)
    const digest = createHash('sha256').update(result).digest('hex')
    if (firstHash && firstHash !== digest) throw new Error('Output changed between trials')
    firstHash = digest
  }
  const peakRss = process.resourceUsage().maxRSS * 1024
  const { external, arrayBuffers } = process.memoryUsage()
  // Verification runs after capturing peak RSS so the oracle cannot inflate it.
  if (edit) {
    if (!Buffer.from(result).equals(expected)) throw new Error('Incorrect matrix output')
  } else {
    const { default: sharp } = await import('sharp')
    const { data, info } = await sharp(result)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    if (info.width !== width || info.height !== height || !data.equals(expected))
      throw new Error('Incorrect AVIF pixels')
  }
  const ms = times.sort((a, b) => a - b)[Math.floor(times.length / 2)]
  if (!ms) throw new Error('Missing timing')
  return {
    engine,
    task,
    phase,
    width,
    height,
    inputSha256: hash,
    ms,
    megapixelsPerSecond: (width * height) / (1000 * ms),
    baselineRss: baseline.rss,
    peakRss,
    external,
    arrayBuffers,
    outputBytes: result.length,
  }
}

const [, , engine, task, phase] = process.argv
if (engine && task && phase) {
  console.log(JSON.stringify(await measure(engine, task, phase)))
} else {
  const measurements: unknown[] = []
  for (const task of ['rgba-matrix', 'png-to-lossless-avif']) {
    for (const phase of ['cold', 'warm']) {
      for (const engine of ['purejsimage', 'imagescript']) {
        const output = execFileSync(
          process.execPath,
          ['--expose-gc', import.meta.filename, engine, task, phase],
          { encoding: 'utf8' },
        )
        measurements.push(JSON.parse(output))
      }
    }
  }
  console.log(
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        purejsimage: packageJson.version,
        imagescript: packageJson.devDependencies.imagescript,
        measurements,
      },
      null,
      2,
    ),
  )
}
