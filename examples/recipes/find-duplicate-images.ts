import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { hammingDistance, perceptualHash } from 'purejsimage/similarity'

const images = createImageLibrary([jpegCodec])
const limits = { maxInputBytes: 12_000_000, maxPixels: 24_000_000 }
type Jpeg = Blob | Uint8Array

export async function fingerprint(file: Jpeg) {
  const image = await images.open(file, { limits })
  return perceptualHash(image.autoOrient())
}

export function closestFirst(query: string, index: readonly { name: string; hash: string }[]) {
  return index
    .map(({ name, hash }) => ({ name, bits: hammingDistance(query, hash) }))
    .sort((a, b) => a.bits - b.bits)
}

export async function compareJpegs(first: Jpeg, second: Jpeg) {
  const original = (await images.open(first, { limits })).autoOrient()
  const query = await perceptualHash(original)
  const copy = await original
    .resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 60 })
    .toUint8Array()

  return closestFirst(query, [
    { name: 'Second JPEG', hash: await fingerprint(second) },
    { name: 'Recompressed copy', hash: await fingerprint(copy) },
  ])
}
