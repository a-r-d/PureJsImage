import {
  celestialFitsHeader,
  createCelestialWcs,
  type WcsHeader,
} from '../../../src/scientific/astronomy/wcs.ts'
import type { ScientificDataset } from '../../../src/scientific/dataset.ts'

export function fitsHeaderFor(dataset: ScientificDataset): WcsHeader | undefined {
  const header = dataset.descriptor.metadata?.['purejsimage:fits']
  if (!header || typeof header !== 'object' || !('cards' in header)) return
  const cards: unknown = header.cards
  if (
    !Array.isArray(cards) ||
    !cards.every(
      (card: unknown): card is { keyword: string } =>
        !!card && typeof card === 'object' && 'keyword' in card && typeof card.keyword === 'string',
    )
  )
    return
  return { cards }
}

// A missing or unsupported solution should never keep a user from reading the pixels.
export function readSkyGrid(header?: WcsHeader, origin?: { x: number; y: number }) {
  if (!header) return
  try {
    const cards = celestialFitsHeader(header, origin)
    return {
      cards,
      wcs: createCelestialWcs({
        cards: Object.entries(cards).map(([keyword, value]) => ({ keyword, value })),
      }),
    }
  } catch {
    return
  }
}
