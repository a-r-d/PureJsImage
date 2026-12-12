import MinimizerPlugin from 'minimizer-webpack-plugin'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const images = createImageLibrary([jpegCodec])
const limits = { maxInputBytes: 12_000_000, maxPixels: 24_000_000 }
type Budget = { maxBytes: number }

async function compress(files: MinimizerPlugin.Input, _map: unknown, { maxBytes }: Budget) {
  // The plugin calls this function once per matching asset.
  const input = Object.values(files)[0]
  if (!Buffer.isBuffer(input)) throw new Error('Expected a binary JPEG asset')

  const image = await images.open(input, { limits, tolerantDecoding: false })
  if (input.length <= maxBytes) {
    await image.metadata() // Enforce dimensions without re-encoding.
    return { code: input }
  }

  const photo = image.autoOrient().keepIcc().jpeg({ quality: 90 })
  const { data } = await encodeToSize(photo, { maxBytes, minQuality: 45, maxAttempts: 10 })
  return { code: Buffer.from(data.buffer, data.byteOffset, data.byteLength) }
}

compress.supportsBinary = () => true
// A previous optimizer may already have set the generic minimized flag.
compress.getAssetFlag = () => 'jpegBudgetChecked'
// Bump this cache key when changing the codec or the recipe.
compress.getMinimizerVersion = () => 'purejsimage-0.21.0-jpeg-1'

export function jpegBudget(maxBytes: number) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new Error('JPEG budget must be a positive integer in bytes')

  return new MinimizerPlugin<Budget>({
    test: /^[^?#]*\.jpe?g(?:[?#].*)?$/i,
    minify: compress,
    minimizerOptions: { maxBytes },
    parallel: false,
    extractComments: false,
  })
}
