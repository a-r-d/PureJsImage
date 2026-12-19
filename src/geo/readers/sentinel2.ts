import { invalidInput } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { xmlRootPrefix } from '../../xml-prefix.ts'
import type { GeoRasterReader } from './index.ts'
import { descriptor, openSentinelProduct } from './sentinel2-safe.ts'

const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    const { name, source } = context.primary
    if (name?.split('/').pop() !== 'MTD_MSIL2A.xml') return { confidence: 0 }
    const prefix = xmlRootPrefix(
      new TextDecoder().decode(await readExactly(source, 0, Math.min(source.size, 2048), context)),
    )
    return { confidence: /^<(?:[\w.-]+:)?Level-2A_User_Product[\s>]/u.test(prefix) ? 0.99 : 0 }
  },
  async open(context) {
    const product = await openSentinelProduct(context)
    if (!product) throw invalidInput('Missing Sentinel-2 product companions')
    return product
  },
}
export const sentinel2Reader = Object.freeze(reader)

export type { Sentinel2StacSceneOptions } from './sentinel2-stac.ts'
export { openSentinel2StacScene } from './sentinel2-stac.ts'
