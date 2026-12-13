import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fold, plot } from './curve.ts'

test('folds around the nearest transit and normalizes before zooming in', () => {
  const curve = fold([
    [1325.504, 999, 0],
    [1325.504 + 6.2679, 998, 0],
    [1325.504 - 1, 1000, 0],
    [1325.504 + 1, 1000, 0],
    [1325.504 + 2, 1000, 0],
    [1325.504, 1003, 8],
    [1325.504, Number.NaN, 0],
    [null, 999, 0],
  ])
  assert.equal(curve.usable, 5)
  assert.equal(curve.points.length, 2)
  assert.equal(curve.center, -1500)
  assert.doesNotMatch(plot(curve), /NaN|undefined/)
})
