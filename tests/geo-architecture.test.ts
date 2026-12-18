import { globSync, readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { describe, expect, expectTypeOf, it } from 'vitest'
import * as geoZarrConventionApi from '../src/geo/conventions/geozarr/index.ts'
import type {
  GeoRasterDataset,
  GeoRasterDescriptor,
  GeoSpatialReference,
  GeoTargetGrid,
} from '../src/geo/index.ts'
import * as geoApi from '../src/geo/index.ts'
import * as allGeoReaders from '../src/geo/readers/all.ts'
import { bagReader } from '../src/geo/readers/bag.ts'
import { bsbReader } from '../src/geo/readers/bsb.ts'
import { bynReader } from '../src/geo/readers/byn.ts'
import { dtedReader } from '../src/geo/readers/dted.ts'
import { landsatReader } from '../src/geo/readers/landsat.ts'
import { sentinel2Reader } from '../src/geo/readers/sentinel2.ts'
import { ehdrReader } from '../src/geo/readers/ehdr.ts'
import * as geoEnviReaderApi from '../src/geo/readers/envi.ts'
import { ersReader } from '../src/geo/readers/ers.ts'
import * as asciiGridReaderApi from '../src/geo/readers/esri-ascii-grid.ts'
import * as geoTiffReaderApi from '../src/geo/readers/geotiff.ts'
import * as geoZarrReaderApi from '../src/geo/readers/geozarr/index.ts'
import { grassAsciiReader } from '../src/geo/readers/grass-ascii.ts'
import { gtxReader } from '../src/geo/readers/gtx.ts'
import { gxfReader } from '../src/geo/readers/gxf.ts'
import { hfaReader } from '../src/geo/readers/hfa.ts'
import * as geoReaderApi from '../src/geo/readers/index.ts'
import { irisReader } from '../src/geo/readers/iris.ts'
import { isgReader } from '../src/geo/readers/isg.ts'
import { jdemReader } from '../src/geo/readers/jdem.ts'
import { lanReader } from '../src/geo/readers/lan.ts'
import { lcpReader } from '../src/geo/readers/lcp.ts'
import { levellerReader } from '../src/geo/readers/leveller.ts'
import * as geoNetCdfReaderApi from '../src/geo/readers/netcdf.ts'
import { geoNetCdf4Reader } from '../src/geo/readers/netcdf4.ts'
import { nitfReader } from '../src/geo/readers/nitf.ts'
import { ntv2Reader } from '../src/geo/readers/ntv2.ts'
import { nwtGrcReader } from '../src/geo/readers/nwt-grc.ts'
import { nwtGrdReader } from '../src/geo/readers/nwt-grd.ts'
import { pcidskReader } from '../src/geo/readers/pcidsk.ts'
import { pcrasterReader } from '../src/geo/readers/pcraster.ts'
import { rmfReader } from '../src/geo/readers/rmf.ts'
import * as hgtReaderApi from '../src/geo/readers/srtm-hgt.ts'
import { surferReader } from '../src/geo/readers/surfer.ts'
import { terragenReader } from '../src/geo/readers/terragen.ts'
import { usgsDemReader } from '../src/geo/readers/usgsdem.ts'
import * as worldFileReaderApi from '../src/geo/readers/world-file.ts'
import type { ScientificDataset } from '../src/scientific/dataset.ts'

const repositoryRoot = resolve(import.meta.dirname, '..')
const sourceRoot = resolve(repositoryRoot, 'src')

const importedSpecifiers = (path: string): readonly string[] => {
  const source = readFileSync(path, 'utf8')
  return [
    ...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g),
    ...source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]/g),
    ...source.matchAll(/(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g),
  ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]))
}

const resolvedImport = (path: string, specifier: string): string | undefined =>
  specifier.startsWith('.') ? resolve(dirname(path), specifier) : undefined

describe('geo architecture boundaries', () => {
  it('reuses the scientific dataset and existing target-grid contracts', () => {
    expectTypeOf<GeoRasterDataset['scientificDataset']>().toEqualTypeOf<ScientificDataset>()
    expectTypeOf<GeoRasterDescriptor['shape']>().toEqualTypeOf<readonly number[]>()
    expectTypeOf<GeoSpatialReference['coordinateSystemType']>().toMatchTypeOf<string>()
    expectTypeOf<GeoTargetGrid['crs']>().toEqualTypeOf<GeoSpatialReference>()
  })

  it('keeps scientific independent from geo', () => {
    const reverseImports = globSync('src/scientific/**/*.ts', { cwd: repositoryRoot }).flatMap(
      (relativePath) => {
        const path = resolve(repositoryRoot, relativePath)
        return importedSpecifiers(path).flatMap((specifier) => {
          const imported = resolvedImport(path, specifier)
          return imported !== undefined && relative(sourceRoot, imported).startsWith('geo/')
            ? [`${relativePath}: ${specifier}`]
            : []
        })
      },
    )

    expect(reverseImports).toEqual([])
  })

  it('limits geo imports of scientific code to documented public primitives', () => {
    const allowed = new Set([
      'scientific/dataset.ts',
      'scientific/numeric-tile.ts',
      'scientific/reader.ts',
      'scientific/readers/tiff.ts',
      'scientific/readers/tiff-bridge.ts',
      'scientific/readers/netcdf4-bridge.ts',
      'scientific/readers/bag-bridge.ts',
      'scientific/readers/envi.ts',
      // Terrain adapters use the shared strided array dataset for bounded row reads.
      'scientific/readers/interchange-shared.ts',
      'scientific/readers/jpeg.ts',
      'scientific/readers/png.ts',
      'scientific/node.ts',
    ])
    const scientificImports = globSync('src/geo/**/*.ts', { cwd: repositoryRoot }).flatMap(
      (relativePath) => {
        const path = resolve(repositoryRoot, relativePath)
        return importedSpecifiers(path).flatMap((specifier) => {
          const imported = resolvedImport(path, specifier)
          if (imported === undefined || !relative(sourceRoot, imported).startsWith('scientific/')) {
            return []
          }
          return [relative(sourceRoot, imported)]
        })
      },
    )

    expect(scientificImports.length).toBeGreaterThan(0)
    expect(scientificImports.filter((path) => !allowed.has(path))).toEqual([])
  })

  it('keeps format readers below docs-site and application code', () => {
    const disallowedRoots = [
      resolve(repositoryRoot, 'docs-astro'),
      resolve(repositoryRoot, 'examples'),
      resolve(sourceRoot, 'analysis'),
      resolve(sourceRoot, 'application'),
      resolve(sourceRoot, 'extensions'),
    ]
    const invalidImports = globSync(['src/scientific/readers/**/*.ts', 'src/geo/readers/**/*.ts'], {
      cwd: repositoryRoot,
    }).flatMap((relativePath) => {
      const path = resolve(repositoryRoot, relativePath)
      return importedSpecifiers(path).flatMap((specifier) => {
        const imported = resolvedImport(path, specifier)
        return imported !== undefined && disallowedRoots.some((root) => imported.startsWith(root))
          ? [`${relativePath}: ${specifier}`]
          : []
      })
    })

    expect(invalidImports).toEqual([])
  })

  it('keeps browser-only APIs out of environment-neutral geo entries', () => {
    const neutralEntries = globSync('src/geo/**/*.ts', { cwd: repositoryRoot }).filter(
      (path) =>
        !path.includes('/browser/') && !path.endsWith('/node.ts') && !path.endsWith('-node.ts'),
    )
    for (const relativePath of neutralEntries) {
      const source = readFileSync(resolve(repositoryRoot, relativePath), 'utf8')
      expect(source, relativePath).not.toMatch(/from\s+['"].*browser(?:\.ts)?['"]/u)
      expect(source, relativePath).not.toMatch(/\b(?:Document|File|FileList|HTMLElement|Window)\b/u)
    }
  })

  it('exports only the intended runtime reader registry and no parser internals', () => {
    expect(Object.keys(geoApi)).toEqual(
      expect.arrayContaining([
        'calculateGeoWorldBounds',
        'createGeoDiagnostic',
        'createGeoGridGeometry',
        'defaultGeoValidationLimits',
        'geoRasterSchemaVersion',
        'geoViewPlaneCount',
        'geoWorldBoundsToPixelRegion',
        'invertGeoAffine',
        'normalizeGeoGridGeometry',
        'normalizeGeoPixelRegion',
        'normalizeGeoRasterDescriptor',
        'normalizeGeoSpatialReference',
        'resolveGeoValidationLimits',
        'validateGeoRasterDescriptor',
        'adaptScientificDatasetToGeo',
        'adaptScientificDocumentDatasetToGeo',
        'geoSpatialReferenceToScientific',
        'normalizeGeoTargetGrid',
        'readReprojectedGeoRegion',
        'createRasterBandMathPlan',
      ]),
    )
    expect(Object.keys(geoApi).some((name) => /(?:parser|tiff|zarr|codec)/iu.test(name))).toBe(
      false,
    )
    expect(Object.keys(geoReaderApi)).toEqual([])
    expect(Object.keys(allGeoReaders)).toEqual(['geoReaders'])
    expect(allGeoReaders.geoReaders).toEqual([
      geoTiffReaderApi.geoTiffReader,
      geoZarrReaderApi.geoZarrReader,
      worldFileReaderApi.worldFileReader,
      geoEnviReaderApi.geoEnviReader,
      asciiGridReaderApi.esriAsciiGridReader,
      hgtReaderApi.srtmHgtReader,
      geoNetCdfReaderApi.geoNetCdfReader,
      geoNetCdf4Reader,
      surferReader,
      grassAsciiReader,
      gxfReader,
      isgReader,
      levellerReader,
      terragenReader,
      jdemReader,
      bynReader,
      gtxReader,
      ntv2Reader,
      rmfReader,
      hfaReader,
      bagReader,
      nitfReader,
      pcidskReader,
      bsbReader,
      ehdrReader,
      ersReader,
      lanReader,
      pcrasterReader,
      lcpReader,
      nwtGrcReader,
      nwtGrdReader,
      irisReader,
      usgsDemReader,
      dtedReader,
      sentinel2Reader,
      landsatReader,
    ])
    expect(Object.keys(geoTiffReaderApi).sort()).toEqual([
      'createGeoTiffReader',
      'geoTiffReader',
      'geoTiffReaderDescriptor',
      'readModisVegetation',
    ])
    expect(Object.keys(geoZarrReaderApi).sort()).toEqual([
      'createGeoZarrReader',
      'geoZarrReader',
      'geoZarrReaderDescriptor',
      'openGeoZarrHttp',
      'openGeoZarrObjectStore',
    ])
    expect(Object.keys(geoNetCdfReaderApi).sort()).toEqual([
      'cfGridMappings',
      'createGeoNetCdfReader',
      'geoNetCdfReader',
      'geoNetCdfReaderDescriptor',
    ])

    for (const relativePath of ['src/geo/index.ts', 'src/geo/readers/index.ts']) {
      const source = readFileSync(resolve(repositoryRoot, relativePath), 'utf8')
      expect(source, relativePath).not.toMatch(/(?:formats|geotiff|parser|codecs)\//u)
    }
  })

  it('keeps GeoZarr convention parsing on its explicit public subpath', () => {
    expect(Object.keys(geoZarrConventionApi).sort()).toEqual([
      'GeoZarrConventionError',
      'defaultGeoZarrConventionLimits',
      'extractGeoZarrConventionNode',
      'geoZarrConventionRegistry',
      'geoZarrMultiscalesConvention',
      'geoZarrProjConvention',
      'geoZarrSpatialConvention',
      'parseGeoZarrConventionMetadata',
      'resolveGeoZarrConventionLimits',
    ])
    expect(Object.keys(geoApi).some((name) => /zarr/iu.test(name))).toBe(false)
  })
})
