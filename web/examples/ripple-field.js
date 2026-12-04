// Cell-centred wave equation. A solid neighbour mirrors the centre height
// (zero normal derivative). A sponge absorbs waves at the grid perimeter.
export const rippleSize = 192
const cell = 1 / 6
export function createRippleField() {
  const n = rippleSize
  let current = new Float32Array(n * n),
    previous = current.slice()
  const damping = current.slice()
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = j * n + i
      const edge = Math.min(i, j, n - 1 - i, n - 1 - j)
      damping[k] = 0.998 - 0.15 * Math.max(0, 1 - edge / 10) ** 2
      if (i >= 82 && i <= 106 && j >= 45 && j <= 48) {
        current[k] = previous[k] = -8
      }
    }
  return {
    get heights() {
      return current
    },
    drop(x, z) {
      const cx = (x + 16) / cell,
        cz = (z + 5) / cell
      if (
        cx < 1 ||
        cx >= n - 1 ||
        cz < 1 ||
        cz >= n - 1 ||
        current[Math.floor(cz) * n + Math.floor(cx)] === -8
      )
        return
      for (let j = Math.max(1, Math.floor(cz) - 6); j < Math.min(n - 1, cz + 6); j++) {
        for (let i = Math.max(1, Math.floor(cx) - 6); i < Math.min(n - 1, cx + 6); i++) {
          const k = j * n + i
          if (current[k] === -8) continue
          const r = ((i + 0.5 - cx) ** 2 + (j + 0.5 - cz) ** 2) / 5
          const h = 0.22 * (1 - r) * Math.exp(-r)
          current[k] += h
          previous[k] += h
        }
      }
    },
    step() {
      for (let j = 1; j < n - 1; j++)
        for (let i = 1; i < n - 1; i++) {
          const k = j * n + i,
            h = current[k]
          if (h === -8) continue
          const l = current[k - 1],
            r = current[k + 1],
            b = current[k - n],
            f = current[k + n]
          const lap =
            (l === -8 ? h : l) +
            (r === -8 ? h : r) +
            (b === -8 ? h : b) +
            (f === -8 ? h : f) -
            4 * h
          previous[k] = h + damping[k] * (h - previous[k]) + 0.26 * lap
        }
      ;[previous, current] = [current, previous]
    },
  }
}
