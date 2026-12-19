import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  spectralCommand,
  stackCommand,
  verifierCommand,
} from '../docs-astro/src/scripts/measurements/worker-commands.ts'

const request: unknown = JSON.parse(
  readFileSync('examples/verified-measurements/raman.json', 'utf8'),
)
const file = new File(['example'], 'example.wdf')
const selection = {
  dataset: 'volume',
  channel: 0,
  depth: 0,
  conversion: { fidelity: 'strict', tileWidth: 5, tileHeight: 3 },
}

describe('measurement worker commands', () => {
  it('distinguishes a point, preview, and explicit save', () => {
    const id = 1
    const point = { id, action: 'point', at: { x: 0, y: 2 } }
    expect(spectralCommand(point)).toEqual(point)
    const preview = { id, action: 'preview', request }
    expect(spectralCommand({ ...preview, embed: true })).toEqual(preview)
    expect(spectralCommand({ id, action: 'save', request, embed: false })).toEqual({
      id,
      action: 'save',
      request,
      embed: false,
    })
    expect(spectralCommand({ id, action: 'open', kind: 'wdf', file })).toMatchObject({ file })
    expect(spectralCommand({ id, action: 'cancel', target: 'point' })).toMatchObject({
      target: 'point',
    })
  })

  it('rejects unknown actions, invalid coordinates and ambiguous save instructions', () => {
    for (const task of [
      { action: 'save', request },
      { action: 'save', request, embed: 'false' },
      { action: 'other', request, embed: true },
      { action: 'preview', request: {} },
      { action: 'point', at: { x: -1, y: 0 } },
      { action: 'cancel', target: 'close' },
      { action: 'close', id: 0 },
      { action: 'open', kind: 'wdf', file: 'path' },
    ])
      expect(() => spectralCommand({ id: 1, ...task })).toThrow()
  })

  it('keeps original files and subset replay separate', () => {
    const originals = [{ name: 'folder/example.wdf', file }]
    const original = { action: 'verify', mode: 'original', originals }
    expect(verifierCommand(original)).toEqual(original)
    expect(verifierCommand({ ...original, mode: 'subset' })).toEqual({
      action: 'verify',
      mode: 'subset',
    })
    for (const task of [
      { action: 'verify', mode: 'original' },
      { action: 'verify', mode: 'original', originals: [{ name: 'map', file: 'file' }] },
      { action: 'verify', mode: 'integrity' },
      { action: 'check', mode: 'subset' },
      { action: 'pixel', x: 0.5, y: 0 },
    ])
      expect(() => verifierCommand(task)).toThrow()
  })

  it('validates memory and dropped-file inputs before opening a result', () => {
    const open = (kind: string, files: unknown) =>
      verifierCommand({ action: 'open', input: { kind, files } })
    const bytes = new Uint8Array([1])
    const files = new Map([['values.npy', bytes]])
    expect(open('memory', files)).toMatchObject({ input: { files } })
    expect(open('files', [file])).toMatchObject({ input: { files: [file] } })
    expect(() => open('files', [bytes])).toThrow()
    expect(() => open('memory', new Map([['values.npy', 'invalid']]))).toThrow()
    expect(() =>
      open('memory', new Map(Array.from({ length: 10 }, (_, i) => [String(i), bytes]))),
    ).toThrow()
  })

  it('requires explicit start, resume or discard and a valid stack selection', () => {
    const start = { action: 'start', selection, pause: false }
    expect(stackCommand(start)).toEqual(start)
    expect(stackCommand({ action: 'resume', file })).toEqual({ action: 'resume', file })
    expect(stackCommand({ action: 'discard' })).toEqual({ action: 'discard' })
    for (const command of [
      { ...start, folder: {} },
      { ...start, action: 'write' },
      { ...start, pause: 0 },
      { ...start, selection: { ...selection, depth: -1 } },
      { ...start, selection: { ...selection, conversion: { fidelity: 'other' } } },
      { action: 'resume', file: 'path' },
    ])
      expect(() => stackCommand(command)).toThrow()
  })
})
