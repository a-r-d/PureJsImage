// Each child imports one browser entry. Sharp and the fixture generator stay in the parent.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { limits, size } from './endpoint.ts'

const version = process.argv[2]
if (version === '0.17.0' || version === '0.21.0') {
  const input = readFileSync(0)
  const images =
    version === '0.17.0'
      ? (await import('purejsimage-old/browser')).createImageLibrary([
          (await import('purejsimage-old/codecs/jpeg')).jpegCodec,
        ])
      : (await import('purejsimage-021/browser')).createImageLibrary([
          (await import('purejsimage-021/codecs/jpeg')).jpegCodec,
        ])
  const photo = await images.open(input, { limits })
  const bytes = await photo.autoOrient().resize(size).jpeg({ quality: 80 }).toUint8Array()
  process.stderr.write(String(process.resourceUsage().maxRSS))
  process.stdout.write(bytes)
} else {
  const { progressive } = await import('./fixtures.ts')
  const { default: sharp } = await import('sharp')
  const input = await progressive()
  const before: number[] = []
  const after: number[] = []
  let reference: Buffer | undefined
  for (let pair = 0; pair < 3; pair++) {
    const order = pair % 2 === 0 ? ['0.17.0', '0.21.0'] : ['0.21.0', '0.17.0']
    for (const build of order) {
      const result = spawnSync(process.execPath, ['memory.ts', build], { input })
      assert.equal(result.status, 0, result.stderr.toString())
      const kib = Number(result.stderr.toString())
      assert(Number.isSafeInteger(kib) && kib > 0)
      const peaks = build === '0.17.0' ? before : after
      peaks.push(kib)
      if (!reference) {
        reference = result.stdout
        const { info } = await sharp(reference).raw().toBuffer({ resolveWithObject: true })
        assert.deepEqual([info.width, info.height], [960, 720])
      }
      assert(reference.equals(result.stdout), 'Fixed quality outputs differ')
      console.log(
        build,
        (kib / 1024).toFixed(1),
        'MiB peak RSS,',
        result.stdout.byteLength,
        'bytes',
      )
    }
  }
  for (const [build, peaks] of [
    ['0.17.0', before],
    ['0.21.0', after],
  ] as const) {
    const median = peaks.sort((a, b) => a - b)[1]
    assert(median)
    console.log(build, (median / 1024).toFixed(1), 'MiB median peak RSS')
  }
}
