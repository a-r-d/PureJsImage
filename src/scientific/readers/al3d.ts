import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument } from './instrument-array.ts'
import { heightField } from './surface-array.ts'
export const al3dReaderDescriptor = instrument('al3d', 'Alicona AL3D', ['al3d'])
export const al3dReader = arrayReader(
  al3dReaderDescriptor,
  (b) => new TextDecoder().decode(b.subarray(0, 17)) === 'AliconaImaging\0\r\n',
  (bytes) => {
    const decoder = new TextDecoder('latin1')
    const text = (start: number, n: number) =>
      decoder
        .decode(bytes.subarray(start, start + n))
        .split('\0')[0]
        ?.trim()
    const count = Number(text(89, 30))
    if (
      text(17, 20) !== 'Version' ||
      text(37, 30) !== '1' ||
      text(69, 20) !== 'TagCount' ||
      !Number.isInteger(count) ||
      count < 3 ||
      count > 4096
    )
      throw unsupportedOperation('Expected Alicona version 1 tags')
    const fields = new Map<string, string>()
    for (let i = 121; i < 121 + 52 * count; i += 52)
      fields.set(text(i, 20) ?? '', text(i + 20, 30) ?? '')
    const offset = Number(fields.get('DepthImageOffset'))
    const w = Number(fields.get('Cols'))
    if (!Number.isSafeInteger(offset) || offset < 121 + 52 * count || w % 2)
      throw invalidInput('Invalid or padded Alicona depth grid')
    const grid = heightField(
      w,
      Number(fields.get('Rows')),
      Number(fields.get('PixelSizeXMeter')),
      Number(fields.get('PixelSizeYMeter')),
      'm',
      bytes.subarray(offset),
      'float32',
      1,
    )
    const missing = Number(fields.get('InvalidPixelValue'))
    return Number.isFinite(missing) ? { ...grid, noDataValue: Math.fround(missing) } : grid
  },
)
