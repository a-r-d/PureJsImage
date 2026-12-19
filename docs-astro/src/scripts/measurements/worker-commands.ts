import { parseMeasurementRequest } from '../../../../src/analysis/measurements/request.ts'
import { invalidInput } from '../../../../src/errors.ts'
import {
  arrayValue,
  positiveInteger,
  recordValue,
  requiredString,
} from '../../../../src/scientific/dataset.ts'
import type { StackRequest, StackSelection } from './conversion-model.ts'
import type { SpectralCommand } from './spectral-model.ts'
import { isMemoryBundle, type VerifierRequest } from './verifier-types.ts'

// Structured cloning does not enforce TypeScript types. Construct a command only
// for a recognized action and validate its arguments before changing a session.
function index(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw invalidInput('Expected a non-negative pixel or plane index.')
  return value
}

function file(value: unknown) {
  if (!(value instanceof File)) throw invalidInput('Choose a local file.')
  return value
}

export function spectralCommand(value: unknown): SpectralCommand {
  const task = recordValue(value, 'Map command')
  const id = positiveInteger(task.id, 'Command ID')
  switch (task.action) {
    case 'open':
      if ((task.kind === 'bcf' || task.kind === 'wdf') && task.file instanceof Blob)
        return { id, action: 'open', kind: task.kind, file: task.file }
      break
    case 'close':
      return { id, action: 'close' }
    case 'cancel': {
      const { target } = task
      if (target === 'point' || target === 'preview' || target === 'open' || target === 'save')
        return { id, action: 'cancel', target }
      break
    }
    case 'point': {
      const at = recordValue(task.at, 'Map point')
      return { id, action: 'point', at: { x: index(at.x), y: index(at.y) } }
    }
    case 'preview':
    case 'save': {
      const request = parseMeasurementRequest(task.request)
      if (request.operation !== 'peak-ratio') break
      if (task.action === 'preview') return { id, action: 'preview', request }
      if (typeof task.embed === 'boolean') return { id, action: 'save', request, embed: task.embed }
      break
    }
  }
  throw invalidInput('Invalid spectral map command.')
}

export function verifierCommand(value: unknown): VerifierRequest {
  const task = recordValue(value, 'Verification command')
  switch (task.action) {
    case 'open': {
      const input = recordValue(task.input, 'Measurement files')
      if (input.kind === 'memory' && isMemoryBundle(input.files))
        return { action: 'open', input: { kind: 'memory', files: input.files } }
      if (input.kind === 'files') {
        const files = arrayValue(input.files, 'Files').map(file)
        return { action: 'open', input: { kind: 'files', files } }
      }
      break
    }
    case 'pixel':
      return { action: 'pixel', x: index(task.x), y: index(task.y) }
    case 'verify':
      if (task.mode === 'subset') return { action: 'verify', mode: 'subset' }
      if (task.mode === 'original') {
        const originals = arrayValue(task.originals, 'Original files').map((item) => {
          const entry = recordValue(item, 'Original file')
          return { name: requiredString(entry.name, 'Filename'), file: file(entry.file) }
        })
        return { action: 'verify', mode: 'original', originals }
      }
  }
  throw invalidInput('Invalid verification command.')
}

function stackSelection(value: unknown): StackSelection {
  const selection = recordValue(value, 'Stack selection')
  const { fidelity, tileWidth, tileHeight } = recordValue(selection.conversion, 'Stack options')
  if (fidelity !== 'strict' && fidelity !== 'report') throw invalidInput('Choose a fidelity mode.')
  return {
    dataset: requiredString(selection.dataset, 'Stack dataset'),
    channel: index(selection.channel),
    depth: index(selection.depth),
    conversion: {
      fidelity,
      ...(tileWidth !== undefined ? { tileWidth: positiveInteger(tileWidth, 'Tile width') } : {}),
      ...(tileHeight !== undefined
        ? { tileHeight: positiveInteger(tileHeight, 'Tile height') }
        : {}),
    },
  }
}

export function stackCommand(value: unknown): StackRequest {
  const task = recordValue(value, 'Stack command')
  switch (task.action) {
    case 'open':
      return { action: 'open', file: file(task.file) }
    case 'inspect':
      return { action: 'inspect', selection: stackSelection(task.selection) }
    case 'cancel':
      return { action: 'cancel' }
    case 'discard':
      return { action: 'discard' }
    case 'resume':
      return task.file === undefined
        ? { action: 'resume' }
        : { action: 'resume', file: file(task.file) }
    case 'start': {
      const { pause, folder } = task
      if (typeof pause !== 'boolean') break
      const selection = stackSelection(task.selection)
      if (folder === undefined) return { action: 'start', selection, pause }
      if (
        typeof FileSystemDirectoryHandle !== 'undefined' &&
        folder instanceof FileSystemDirectoryHandle
      )
        return { action: 'start', selection, pause, folder }
    }
  }
  throw invalidInput('Invalid stack command.')
}
