import { test } from 'node:test'
import assert from 'node:assert/strict'
import { summarizePasses } from '../web/src/RasterTiming.js'

test('overlapping and nested passes do not inflate frame time', () => {
  const t = summarizePasses(
    ['a', 'b', 'c', 'd'],
    [0, 10, 1, 5, 2, 14, 17, 21].map((n) => BigInt(n) * 1000000n),
  )
  assert.equal(t.gpuSpanMs, 21)
  assert.equal(t.coveredMs, 18)
  assert.equal(t.gapMs, 3)
  assert.equal(t.overlapMs, 12)
  assert.deepEqual(
    t.stages.map((s) => s.completionDeltaMs),
    [10, 0, 4, 7],
  )
})
test('out-of-order timestamps retain submission order and reject inverted pairs', () => {
  const t = summarizePasses(['a', 'b'], [5n, 12n, 1n, 9n])
  assert.equal(t.gpuSpanMs, 0.000011)
  assert.equal(t.stages[0].name, 'a')
  assert.equal(summarizePasses(['bad'], [9n, 2n]), null)
  assert.equal(summarizePasses([], []), null)
})
