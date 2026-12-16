import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface AvifQmatrixFixture {
  readonly baseQuantizer: number
  readonly decodedYuvSha256: string
  readonly deltaQResolution: number
  readonly file: string
  readonly fileSha256: string
  readonly height: number
  readonly matrixLevels: readonly [number, number, number]
  readonly maximumYuvError: number
  readonly minimumYuvPsnr: number
  readonly quality: 30 | 50 | 65 | 80 | 90
  readonly width: number
}

export const avifQmatrixFixtureDirectory = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  'corpus',
  'files',
  'avif',
)

export const avifQmatrixFixtures: readonly AvifQmatrixFixture[] = [
  {
    quality: 30,
    file: 'sharp-qmatrix-q30-256x192.avif',
    width: 256,
    height: 192,
    baseQuantizer: 196,
    matrixLevels: [7, 7, 7],
    deltaQResolution: 3,
    maximumYuvError: 0,
    minimumYuvPsnr: 55,
    fileSha256: '4af9ced9c2425a91fb53ca46ea26ca50d84094b6bfb1beba17fe92ae9b786609',
    decodedYuvSha256: '6380c27e75dcc6cbf589ef3f9793fbb29a4e7207237ea3bfc90d0b3c1c64101c',
  },
  {
    quality: 50,
    file: 'sharp-qmatrix-q50-256x192.avif',
    width: 256,
    height: 192,
    baseQuantizer: 148,
    matrixLevels: [8, 8, 8],
    deltaQResolution: 2,
    maximumYuvError: 0,
    minimumYuvPsnr: 55,
    fileSha256: 'cc108d6f9d48edb7313d4ea3f8e6da84ca00cd1f6250b1b2273bc266d26ba1a8',
    decodedYuvSha256: '70d33a035ad624722e50c864efe954c90c69c3c2e326384b98bd167630477b80',
  },
  {
    quality: 65,
    file: 'sharp-qmatrix-q65-256x192.avif',
    width: 256,
    height: 192,
    baseQuantizer: 108,
    matrixLevels: [8, 9, 9],
    deltaQResolution: 1,
    maximumYuvError: 0,
    minimumYuvPsnr: 55,
    fileSha256: '75e47ffee05779cf6974d394279e2617a6590138c54c0751eea84c03263c3028',
    decodedYuvSha256: 'dde61e120f8e647c0e2f57926d763b03ffe4f303ee32992f38adad20b3b15a88',
  },
  {
    quality: 80,
    file: 'sharp-qmatrix-q80-256x192.avif',
    width: 256,
    height: 192,
    baseQuantizer: 60,
    matrixLevels: [9, 9, 9],
    deltaQResolution: 0,
    maximumYuvError: 0,
    minimumYuvPsnr: 55,
    fileSha256: '260a0b5ea02a2f25fbc59e1372588a7797c8d2d100600731cd7a3a130aa5d417',
    decodedYuvSha256: '5183f3c2d0a96d53ba3730f7ab7ba16969e82f2415fc1810272907c052ed5523',
  },
  {
    quality: 90,
    file: 'sharp-qmatrix-q90-256x192.avif',
    width: 256,
    height: 192,
    baseQuantizer: 32,
    matrixLevels: [10, 10, 10],
    deltaQResolution: 0,
    maximumYuvError: 0,
    minimumYuvPsnr: 55,
    fileSha256: '66e593ca0b7f107524d310b2e2b0d9442bdadabeb3fdf493096b2d14b3adbba0',
    decodedYuvSha256: '811abea030a95141c977026df0aa56e06be11e6b90ed5c48e1dbcdc61aa8b661',
  },
]
