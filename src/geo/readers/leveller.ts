import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { ascii, gridReader, gridSize, gridView } from './terrain-grid.ts'

export const levellerReader = gridReader(
  'leveller',
  'Leveller terrain',
  ['ter'],
  5,
  (b) => ascii(b.subarray(0, 5)) === 'trrn\x06',
  async (context) => {
    // v6 tags are length-prefixed. Stop before reading the float plane.
    const { source } = context.primary
    if (ascii(await readExactly(source, 0, 5, context)) !== 'trrn\x06')
      throw unsupportedOperation('Expected Leveller version 6')
    const fields = new Map<string, number>()
    let pos = 5
    for (let count = 0; count < 512; count++) {
      if (pos >= source.size || pos > 1048576) throw invalidInput('Missing Leveller height field')
      const n = (await readExactly(source, pos, 1, context))[0]
      if (!n || n > 128) throw invalidInput('Invalid Leveller tag length')
      const entry = await readExactly(source, pos + 1, n + 4, context)
      const key = ascii(entry.subarray(0, n))
      const size = gridView(entry).getUint32(n, true)
      pos += 5 + n
      if (pos + size > source.size) throw invalidInput('Truncated Leveller tag')
      if (key === 'hf_data') {
        const width = fields.get('hf_w'),
          height = fields.get('hf_b'),
          step = fields.get('hf_worldspacing')
        if (
          !width ||
          !height ||
          !step ||
          fields.get('hf_type') !== 1 ||
          size !== 4 * gridSize(width, height, 1073741823) ||
          pos + size !== source.size
        )
          throw unsupportedOperation('Expected a single Leveller float32 height map')
        return {
          width,
          height,
          type: 'float32',
          payload: { source, start: pos },
          scale: step,
          offset: 0,
          encoding: 'Leveller v6',
          elevation: true,
          registration: 'pixel-is-point',
          transform: [step, 0, (1 - width / 2) * step, 0, step, (1 - height / 2) * step],
        }
      }
      if (['hf_type', 'hf_w', 'hf_b', 'hf_worldspacing'].includes(key)) {
        const spacing = key === 'hf_worldspacing'
        if (fields.has(key) || size !== (spacing ? 8 : 4))
          throw invalidInput('Invalid Leveller height metadata')
        const view = gridView(await readExactly(source, pos, size, context))
        fields.set(key, spacing ? view.getFloat64(0, true) : view.getUint32(0, true))
      }
      pos += size
    }
    throw limitExceeded('More than 512 Leveller tags')
  },
)
