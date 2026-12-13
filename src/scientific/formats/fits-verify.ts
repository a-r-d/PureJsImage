import { throwIfAborted } from '../../abort.ts'
import { resolveLimits } from '../../limits.ts'
import { createImageSource, type ImageInput, readExactly } from '../../source.ts'
import { type FitsHeaderValue, type FitsOpenOptions, openFits } from './fits.ts'
import { fitsChecksum } from './fits-checksum.ts'
import { openFitsGzip } from './fits-compression.ts'

export type FitsChecksumStatus = 'valid' | 'invalid' | 'missing'

export interface FitsChecksumResult {
  readonly hdu: number
  readonly checksum: FitsChecksumStatus
  readonly datasum: FitsChecksumStatus
}

const checkData = (card: FitsHeaderValue | undefined, sum: number): FitsChecksumStatus => {
  if (card === undefined || (typeof card === 'string' && card.trim() === '')) return 'missing'
  return typeof card === 'string' && /^ *\d+ *$/u.test(card) && Number(card) === sum
    ? 'valid'
    : 'invalid'
}

const checkHdu = (card: FitsHeaderValue | undefined, sum: number): FitsChecksumStatus => {
  if (card === undefined || (typeof card === 'string' && card.trim() === '')) return 'missing'
  return typeof card === 'string' && sum === 0xffff_ffff ? 'valid' : 'invalid'
}

/**
 * Check every padded data unit and HDU, including compressed tables as stored.
 * Reads the entire file, separate from the normal lazy region path. A malformed
 * file can fail parsing before any checksum status is available.
 */
export const verifyFitsChecksums = async (
  input: ImageInput,
  options: Readonly<FitsOpenOptions> = {},
): Promise<readonly FitsChecksumResult[]> => {
  const { signal } = options
  throwIfAborted(signal)
  const limits = resolveLimits(options)
  const source = await createImageSource(input, limits, { ...options, buffering: 'none' })
  const prefix = await readExactly(source, 0, 2, options)
  const raw =
    prefix[0] === 0x1f && prefix[1] === 0x8b ? await openFitsGzip(source, limits, signal) : source
  const fits = await openFits(raw, options)
  const results: FitsChecksumResult[] = []
  let offset = 0
  for (const hdu of fits.hdus) {
    const sumTo = async (end: number): Promise<number> => {
      let sum = 0
      while (offset < end) {
        throwIfAborted(signal)
        const length = Math.min(2880 * 64, end - offset)
        sum = fitsChecksum(await readExactly(raw, offset, length, options), sum)
        offset += length
      }
      return sum
    }
    const header = await sumTo(hdu.dataByteOffset)
    const data = await sumTo(hdu.dataByteOffset + Math.ceil(hdu.dataByteLength / 2880) * 2880)
    const sum = header + data
    results.push({
      hdu: hdu.index,
      checksum: checkHdu(
        hdu.cards.find((card) => card.keyword === 'CHECKSUM')?.value,
        sum > 0xffff_ffff ? sum - 0xffff_ffff : sum,
      ),
      datasum: checkData(hdu.cards.find((card) => card.keyword === 'DATASUM')?.value, data),
    })
  }
  throwIfAborted(signal)
  return results
}
