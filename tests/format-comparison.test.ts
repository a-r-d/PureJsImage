import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import geoManifestJson from '../capabilities/geo-manifest.json' with { type: 'json' }
import capabilityManifestJson from '../capabilities/manifest.json' with { type: 'json' }
import {
  comparisonChecked,
  comparisonSources,
  otherLibrarySupport,
} from '../docs-astro/src/data/format-comparison.ts'
import overview from '../docs-astro/src/data/format-overview.json' with { type: 'json' }
import { parseCapabilityManifest } from '../scripts/capability-manifest.ts'

const manifest = parseCapabilityManifest(capabilityManifestJson)
const publicCodecs = manifest.codecs.filter(({ packageFormat }) => packageFormat !== undefined)
const overviewCodecs = overview.codecGroups.flatMap(({ codecs }) => codecs)

describe('home page format grid and library comparison', () => {
  it('lists every public codec once, with HEIF only in the experimental group', () => {
    expect(overviewCodecs.map(({ id }) => id).sort()).toEqual(
      publicCodecs.map(({ id }) => id).sort(),
    )
    expect(overview.codecGroups.map(({ label }) => label)).toEqual([
      'Web images',
      'Other image formats',
      'Experimental',
    ])
    expect(overview.codecGroups[2]?.codecs.map(({ id }) => id)).toEqual(
      publicCodecs.filter(({ experimental }) => experimental).map(({ id }) => id),
    )
    for (const codec of publicCodecs) {
      const listed = overviewCodecs.find(({ id }) => id === codec.id)
      expect(listed?.read, codec.id).toBe(codec.read.status !== 'unsupported')
      expect(listed?.write, codec.id).toBe(
        codec.write.status === 'supported' || codec.write.status === 'limited',
      )
    }
  })

  it('lists every scientific reader and counts each geographic reader once', () => {
    expect(overview.scientificFamilies.flatMap(({ formats }) => formats).sort()).toEqual(
      manifest.scientificReaders.map(({ format }) => format).sort(),
    )
    const geoEntries = new Set(geoManifestJson.formats.map(({ publicEntry }) => publicEntry))
    expect(overview.geographicReaders).toHaveLength(geoEntries.size)
  })

  it('compares every listed codec with Sharp, Jimp and Canvas', () => {
    expect(Object.keys(otherLibrarySupport).sort()).toEqual(
      overviewCodecs.map(({ id }) => id).sort(),
    )
    expect(comparisonChecked).toMatch(/^\d{4}-\d{2}-\d{2}$/u)
    expect(comparisonSources.every(({ url }) => url.startsWith('https://'))).toBe(true)
  })

  it('shows both sections on the home page with the Sharp speed note', () => {
    const home = readFileSync('docs-astro/src/pages/index.astro', 'utf8')
    expect(home.indexOf('<FormatGrid />')).toBeGreaterThan(0)
    expect(home.indexOf('<FormatComparison />')).toBeGreaterThan(home.indexOf('<FormatGrid />'))
    const comparison = readFileSync('docs-astro/src/components/FormatComparison.astro', 'utf8')
    expect(comparison).toContain('Sharp is faster.')
    expect(comparison).toContain('headline.sharpWallMilliseconds')
    expect(comparison).toContain('Native binaries')
  })
})
