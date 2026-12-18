import { expect, test } from 'vitest'
import { createGeoGcpTransform, createGeoRpcTransform } from '../src/geo/index.ts'

function rpc() {
  const tag = new Array<number>(92).fill(0)
  tag.splice(0, 12, -1, -1, 100, 200, 30, 179, 500, 20, 40, 2, 4, 100)
  tag[14] = tag[32] = tag[53] = tag[72] = 1
  tag[15] = -0.2
  tag[62] = 0.3
  tag[75] = 0.1
  return tag
}
test('RPC00B uses longitude first, explicit height, center offsets and the local longitude branch', () => {
  const tag = rpc()
  const camera = createGeoRpcTransform(tag)
  tag.fill(0)
  expect(camera.groundToPixel(179, 30, 500)).toEqual([200.5, 100.5])
  const [x, y] = camera.groundToPixel(-179, 31, 600)
  expect(x).toBeCloseTo(200.5 + (40 * 0.575) / 1.1, 10)
  expect(y).toBeCloseTo(106.5, 10)
  const [lon, lat] = camera.pixelToGround(x, y, 600)
  expect(lon).toBeCloseTo(-179, 8)
  expect(lat).toBeCloseTo(31, 8)
  expect(() => camera.pixelToGround(1, 1, NaN)).toThrow()
})
test('rejects zero scales, denominator poles, singular inverses and malformed tags', () => {
  const tag = rpc()
  tag[75] = -1
  expect(() => createGeoRpcTransform(tag).groundToPixel(179, 30, 600)).toThrow(/denominator/)
  tag[53] = 0
  expect(() => createGeoRpcTransform(tag).pixelToGround(200.5, 100.5, 500)).toThrow(/Singular/)
  tag[8] = 0
  expect(() => createGeoRpcTransform(tag)).toThrow()
  expect(() => createGeoRpcTransform(rpc().slice(1))).toThrow()
  const bad = rpc()
  bad[91] = Infinity
  expect(() => createGeoRpcTransform(bad)).toThrow()
})
test.each([1, 2, 3] as const)(
  'fits independent normalized control point polynomials of order %d',
  (order) => {
    const points = Array.from({ length: 20 }, (_, i) => {
      const x = i % 5,
        y = Math.floor(i / 5)
      return {
        raster: { x, y },
        model: {
          x: 500000 + 3 * x + 2 * y + (order > 1 ? y * y : 0) + (order > 2 ? y * y * y : 0),
          y: 7000000 - 4 * y,
        },
      }
    })
    const t = createGeoGcpTransform(points, order)
    const [x, y] = t.pixelToWorld(1.25, 1.5)
    expect(x).toBeCloseTo(500006.75 + (order > 1 ? 2.25 : 0) + (order > 2 ? 3.375 : 0), 7)
    expect(t.worldToPixel(x, y)[0]).toBeCloseTo(1.25, 6)
    expect(t.maxPixelResidual).toBeLessThan(1e-6)
    expect(t.maxWorldResidual).toBeLessThan(1e-6)
  },
)
test('control points need independent information in both directions', () => {
  const p = [0, 1, 2, 3].map((x) => ({ raster: { x, y: x }, model: { x, y: x * x } }))
  expect(() => createGeoGcpTransform(p.slice(0, 2))).toThrow(/few/)
  expect(() => createGeoGcpTransform(p)).toThrow(/Rank/)
  expect(() =>
    createGeoGcpTransform(p.map(({ model, raster }) => ({ raster: model, model: raster }))),
  ).toThrow(/Rank/)
})
