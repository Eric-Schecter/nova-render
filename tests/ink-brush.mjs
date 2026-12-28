import assert from 'node:assert/strict'
import test from 'node:test'
import { painting } from '../web/examples/ink/botany.js'
import { makeBrush, stepRate, stride, width, height } from '../web/examples/ink/brush.js'

test('blank paper has no deposits or animation frames', () => {
  assert.deepEqual(painting('paper'), { vertices: new Float32Array(), stops: new Uint32Array() })
})

test('a tapered stroke starts at the nib, tracks arc length and ends at the tip', () => {
  const brush = makeBrush()
  brush.view(2, 5, 7)
  brush.stroke(
    [
      [0, 0, 2],
      [10, 0, 3],
      [20, 0, 1],
      [30, 0, 0],
    ],
    [1, 1, 1],
    1,
  )
  const { vertices, stops } = brush.finish()
  const row = (i) => vertices.subarray(i * stride, (i + 1) * stride)
  assert.equal(stride, 12) // Three float32x4 attributes on the mark pipeline.
  const first = row(0),
    last = row(stops.at(-1) - 1)
  assert.deepEqual([first[0], first[1], first[3], first[5]], [5, 7, -4, 0])
  assert.equal(row(1)[3], 4)
  assert.deepEqual([last[0], last[1], last[3], last[5]], [65, 7, 0, 60])
  for (let i = 0; i < stops.at(-1); i += 6) {
    assert.deepEqual(row(i + 2), row(i + 3))
    assert.deepEqual(row(i + 1), row(i + 4))
    assert.ok(row(i + 2)[5] > row(i)[5])
    if (i + 6 < stops.at(-1)) {
      assert.deepEqual(row(i + 2), row(i + 6))
      assert.deepEqual(row(i + 5), row(i + 7))
    }
  }
})

test('a wash is one-sided and section retiming deposits each segment exactly once', () => {
  const brush = makeBrush()
  const points = [
    [0, 0, 0, 5],
    [3, 4, 0, 5],
    [3, 16, 0, 5],
  ]
  const wash = () => brush.strip(points, [1, 0.5, 0.25], 2, -1, 0.75, 2)
  brush.section(6 / stepRate, wash)
  brush.section(1 / stepRate, wash)
  const { vertices, stops } = brush.finish()
  // Segment midpoints land at ticks 1.5, 4.5, 6.25 and 6.75.
  assert.deepEqual([...stops], [0, 6, 6, 6, 12, 12, 24])
  assert.deepEqual([...vertices.slice(3, 6)], [0, 0, 0])
  assert.deepEqual([...vertices.slice(stride + 3, stride + 6)], [5, 1, 0])
  assert.deepEqual([...vertices.slice(8, 12)], [2, 1, 0.5, 0.75])
  assert.equal(vertices[11 * stride + 5], 17)
  assert.equal(vertices[12 * stride + 5], 0)
})

for (const name of ['mountains', 'bamboo', 'orchid', 'scroll']) {
  test(`${name} replays identically and schedules complete, visible ribbons`, () => {
    const { vertices, stops } = painting(name)
    const replay = painting(name)
    assert.ok(vertices instanceof Float32Array && stops instanceof Uint32Array)
    assert.ok(Buffer.from(vertices.buffer).equals(Buffer.from(replay.vertices.buffer)))
    assert.deepEqual(stops, replay.stops)
    assert.ok(vertices.every(Number.isFinite))
    const count = vertices.length / stride
    assert.ok(stops.length > 1 && stops[0] < count)
    let start = 0
    for (const end of stops) {
      assert.ok(end >= start && end <= count && (end - start) % 6 === 0)
      start = end
    }
    assert.equal(start, count)
    // Strokes may extend beyond the paper, but the seal alone must not pass.
    let left = width,
      right = 0
    for (let i = 0; i < vertices.length; i += stride) {
      const x = vertices[i] + vertices[i + 2],
        y = vertices[i + 1] + vertices[i + 3]
      if (x < 0 || x > width || y < 0 || y > height || vertices[i + 8] <= 0) continue
      left = Math.min(left, x)
      right = Math.max(right, x)
    }
    assert.ok(right - left > width / 4)
  })
}
