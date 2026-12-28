import { makeBrush } from './brush.js'
import { mountains } from './landscape.js'

const ink = [1.06, 1, 1.02]
const jade = [1.21, 0.92, 1.05]
const olive = [1.07, 0.95, 1.32]
const stone = [0.96, 0.99, 1.06]
const plum = [0.68, 1.23, 1.04]
const red = [0.28, 1.55, 1.98]

function bamboo({ random: rand, stroke, section, view }, solo) {
  if (solo) view(1.03, 345, 0)
  function cane(x, lean, width, value, offset) {
    const at = (y) => x - y * lean + 8 * Math.sin(y * 0.005)
    let y = 960 - offset
    if (y < 900) {
      stroke(
        [
          [at(937), 937, width],
          [at(908), 908, width * 0.88],
          [at(y + 10), y + 10, width * 0.8],
          [at(y - 4), y - 4, width],
        ],
        jade,
        value,
        0.52,
        0.46,
        0.08,
      )
    }
    while (y > -50) {
      const top = y - 179 - rand() * 89
      const ax = at(y),
        bx = at(top)
      const w = width * (1 + y / 3200)
      stroke(
        [
          [ax, y - 3, w],
          [at(y - 36), y - 39, w * 0.74],
          [at(top + 74), top + 74, w * 0.74],
          [bx, top + 3, w * 0.94],
        ],
        jade,
        value,
        0.57,
        0.54,
        0.29,
      )
      stroke(
        [
          [ax + w * 0.77, y - 4, w * 0.16],
          [at(y - 56) + w * 0.6, y - 56, 1],
          [at(top + 33) + w * 0.58, top + 33, w * 0.24],
          [bx + w * 0.76, top + 4, w * 0.05],
        ],
        ink,
        value * 0.72,
        0.36,
        0.21,
        0.07,
      )
      const knot = (i, h) => [bx + w * i, top + lean * w * i + h]
      stroke(
        [
          [...knot(-1.24, 3), 0.4],
          [...knot(-0.7, -5), w * 0.31],
          [...knot(0.74, -2), w * 0.23],
          [...knot(1.14, 3), 1],
        ],
        ink,
        value * 1.65,
        0.25,
        0.36,
        0.05,
      )
      for (const k of [-1, 1]) {
        const u = rand() * 14 + 4
        stroke(
          [
            [...knot(k * 0.84, 1), 1],
            [...knot(k * 1.08, -u * 0.41), 3],
            [...knot(k * 1.02, -u * 0.86), 1.7],
            [...knot(k * 1.25, -u), 0],
          ],
          ink,
          value * 1.53,
          0.35,
          0.31,
          0.03,
        )
      }
      y = top
    }
  }
  function leaves(x, y, angle, size, value, count = 6) {
    stroke(
      [
        [x, y, 1.4 * size],
        [x + Math.cos(angle) * 10 * size, y + Math.sin(angle) * 10 * size, 1.3 * size],
        [x + Math.cos(angle) * 19 * size, y + Math.sin(angle) * 19 * size, 0.84 * size],
        [x + Math.cos(angle) * count * 4 * size, y + Math.sin(angle) * count * 4 * size, 0.3],
      ],
      ink,
      value,
      0.32,
      0.28,
      0.02,
    )
    for (let i = 0; i < count; i++) {
      const t = angle + (i % 2 === 0 ? 1 : -1) * (0.13 + rand() * 0.2 + i * 0.16)
      const l = (69 + rand() * 104) * size
      const vx = Math.cos(t) * l,
        vy = Math.sin(t) * l,
        bend = (rand() - 0.52) * l * 0.36
      const a = x + Math.cos(angle) * i * size * 4,
        b = y + Math.sin(angle) * i * size * 4
      const w = size * (6 + rand() * 14)
      stroke(
        [
          [a, b, 0.35],
          [a + vx * 0.33, b + vy * 0.27 - bend, w * 1.42],
          [a + vx * 0.72, b + vy * 0.7 - l * 0.18, w * (0.47 + rand())],
          [a + vx, b + vy + l * 0.13, 0.05],
        ],
        rand() > 0.55 ? jade : ink,
        value * (0.58 + rand() * 0.81),
        0.28 + rand() * 0.44,
        0.32 + rand() * 0.37,
        0.14,
      )
    }
  }
  function spray(x, y, X, Y, bow, v, s) {
    const dx = X - x,
      dy = Y - y,
      sign = Math.sign(dx)
    const at = (t) => [x + dx * t, y + dy * t + bow * 4 * t * (1 - t)]
    stroke(
      [
        [x, y, s * 4.8],
        [x + dx / 3, y + dy / 3 + (bow * 4) / 3, s * 3.1],
        [x + (2 * dx) / 3, y + (2 * dy) / 3 + (bow * 4) / 3, s * 1.3],
        [X, Y, 0.3],
      ],
      ink,
      v,
      0.39,
      0.32,
      0.32,
    )
    for (const [t, k] of [
      [0.31, -1],
      [0.56, 1],
      [0.76, -1],
      [0.98, 1],
    ]) {
      const [a, b] = at(t)
      const l = s * (44 + rand() * 86)
      const p = a + sign * l * (0.37 + rand() * 0.4),
        q = b + k * l * 0.67
      stroke(
        [
          [a, b, 1.6 * s],
          [a + sign * 19 * s, b, 2 * s],
          [p - 12 * sign * s, q + 19 * s, 1.6 * s],
          [p, q, 0.18],
        ],
        ink,
        v,
        0.4,
        0.32,
        0.09,
      )
      leaves(
        p,
        q,
        Math.atan2(0.5 * k + 0.19, sign),
        s * (0.67 + rand() * 0.51),
        v,
        4 + Math.floor(rand() * 3),
      )
    }
  }
  section(solo ? 3 : 1.42, () => {
    cane(138, -0.21, 11, 0.25, 88)
    cane(262, 0.27, 14, 0.19, 28)
    spray(195, 225, 391, 125, -45, 0.33, 0.87)
    spray(151, 437, -28, 299, 36, 0.43, 0.85)
  })
  section(solo ? 4.5 : 2.16, () => {
    cane(63, -0.106, 18, 1.18, 94)
    cane(411, 0.4, 21, 1.57, 13)
    spray(102, 315, 283, 247, -35, 1.39, 0.69)
    spray(196, 538, 432, 509, -48, 1.27, 0.78)
  })
  section(solo ? 5.5 : 3.25, () => {
    spray(300, 288, 542, 141, -64, 1.86, 0.92)
    spray(342, 164, 174, 56, 24, 1.18, 0.65)
    spray(104, 782, 364, 659, -82, 1.78, 1.13)
    leaves(108, 753, 2.61, 1.42, 1.86, 7)
    leaves(326, 165, 1.88, 0.78, 1.91, 4)
    leaves(98, 301, 2.8, 0.91, 1.95, 5)
  })
}

function orchids({ random: rand, stroke, strip, section, view }, solo) {
  if (solo) view(1.31, -924, -306)
  section(solo ? 2.5 : 1.1, () => {
    // Split dry brush facets, with a pooled wet wash underneath.
    const points = [
      [845, 931],
      [917, 865],
      [964, 857],
      [990, 821],
      [1072, 787],
      [1101, 797],
      [1165, 767],
      [1276, 781],
      [1316, 816],
      [1412, 797],
      [1440, 760],
      [1496, 734],
      [1541, 741],
      [1628, 686],
    ]
    if (solo) points.push([1685, 720], [1697, 774], [1778, 805], [1809, 858], [1905, 947])
    strip(
      points.map(([x, y]) => [x, y, 0, 1006 - y]),
      stone,
      0.47,
      -1,
      0.84,
      0.4,
    )
    for (let i = 1; i < points.length; i++) {
      const [x, y] = points[i - 1],
        [u, v] = points[i]
      stroke(
        [
          [x, y, 1],
          [x + 6, y - 4, 4 + rand() * 7],
          [u - 14, v + 4, 2],
          [u, v, 0.9],
        ],
        ink,
        0.98,
        0.65,
        0.43,
        0.047,
      )
      for (let j = 0; j < 14; j++) {
        const t = rand(),
          a = x + (u - x) * t,
          b = y + (v - y) * t
        const l = 37 + rand() * 161,
          w = 2 + rand() ** 3 * 32
        stroke(
          [
            [a, b, 0.3],
            [a - 8, b + l * 0.36, w],
            [a - l * 0.25, b + l * 0.44, w * 0.66],
            [a - l * (0.28 + 0.42 * rand()), b + l, 0.3],
          ],
          stone,
          rand() * 0.63,
          0.62 + 0.32 * rand(),
          0.26,
          0.007,
        )
      }
      for (let j = 0; j < 6; j++) {
        const a = x + rand() * 45 - 16,
          b = y + rand() * 27 - 15,
          r = 1 + rand() * 5
        stroke(
          [
            [a, b, 0],
            [a + r * 0.8, b - r, 1.4 * r],
            [a + r * 1.7, b - r, 1.18 * r],
            [a + r * 2, b, 0],
          ],
          olive,
          1.39,
          0.28,
          0.49,
          0.005,
        )
      }
    }
  })
  section(solo ? 4 : 2.48, () => {
    const blades = [
      [949, 603, 1131, 526, 1241, 654, 10],
      [866, 763, 1009, 654, 1110, 577, 15],
      [1070, 570, 1102, 595, 1150, 636, 7],
      [1132, 485, 1210, 524, 1254, 682, 4],
      [1240, 381, 1206, 467, 1258, 543, 9],
      [1554, 397, 1456, 438, 1389, 567, 6],
      [1555, 530, 1502, 466, 1414, 495, 14],
      [1651, 582, 1584, 511, 1431, 573, 8],
      [1503, 605, 1438, 543, 1355, 672, 13],
      [1635, 703, 1511, 628, 1444, 645, 8],
      [1044, 853, 1078, 652, 1167, 641, 9],
      [954, 822, 1090, 734, 1125, 666, 7],
      [1212, 579, 1212, 653, 1248, 738, 12],
      [1454, 898, 1454, 636, 1306, 677, 12],
      [1161, 864, 1139, 732, 1238, 707, 11],
      [1485, 479, 1423, 500, 1323, 661, 5],
      [1377, 857, 1365, 730, 1343, 684, 8],
      [962, 664, 1070, 583, 1167, 638, 5],
    ]
    for (const [x, y, u, v, a, b, w] of blades) {
      const bx = 1272 + rand() * 67
      stroke(
        [
          [bx, 803 + rand() * 20, 1.3],
          [a, b, w * 0.71],
          [u, v, w * 1.9],
          [x, y, 0.11],
        ],
        rand() < 0.5 ? jade : olive,
        0.59 + rand() * 1.56,
        0.29 + rand() * 0.45,
        0.42,
        0.29,
      )
    }
  })
  function flower(x, y, s, angle) {
    function pt(a, b, w) {
      return [
        x + s * (a * Math.cos(angle) - b * Math.sin(angle)),
        y + s * (b * Math.cos(angle) + a * Math.sin(angle)),
        s * w,
      ]
    }
    for (const [a, b, u, v, w] of [
      [-42, -92, -37, -45, 13],
      [75, -46, 45, -49, 12],
      [-84, -23, -49, -6, 13],
      [38, 22, 17, 8, 11],
      [-21, 35, -8, 27, 8],
    ]) {
      stroke(
        [pt(0, 0, 2), pt(u * 0.4, v * 0.4, w), pt(u, v, w * 1.56), pt(a, b, 0)],
        plum,
        0.45 + rand() * 0.28,
        0.31,
        0.85,
        0.12,
      )
      stroke(
        [
          pt(0, 0, 1.8),
          pt(u * 0.38, v * 0.38, 1.4),
          pt(u * 0.8, v * 0.8, 1),
          pt(a * 0.85, b * 0.85, 0.05),
        ],
        plum,
        0.73,
        0.41,
        0.45,
        0.05,
      )
    }
    for (let i = 0; i < 7; i++) {
      const u = rand() * 20 - 10,
        v = rand() * 19 - 11
      stroke(
        [pt(u, v, 0), pt(u - 1, v - 1, 3.2), pt(u + 3, v - 3, 2.5), pt(u + 5, v - 4, 0)],
        i % 2 ? red : ink,
        2,
        0.12,
        0.28,
        0.037,
      )
    }
  }
  section(solo ? 4 : 2.16, () => {
    stroke(
      [
        [1301, 799, 2],
        [1308, 594, 5],
        [1163, 468, 3.5],
        [1000, 470, 0.51],
      ],
      jade,
      1.73,
      0.38,
      0.52,
      0.6,
    )
    stroke(
      [
        [1140, 503, 1.8],
        [1099, 465, 2],
        [1072, 444, 1],
        [1093, 414, 0.22],
      ],
      jade,
      1.56,
      0.25,
      0.44,
      0.17,
    )
    flower(1004, 470, 1.04, -0.31)
    stroke(
      [
        [1093, 414, 3],
        [1075, 414, 9],
        [1078, 400, 11],
        [1052, 380, 0],
      ],
      plum,
      1.02,
      0.19,
      0.73,
      0.16,
    )
    stroke(
      [
        [1308, 784, 2],
        [1311, 655, 4],
        [1334, 529, 2.3],
        [1361, 490, 0.5],
      ],
      olive,
      1.79,
      0.29,
      0.37,
      0.36,
    )
    flower(1360, 490, 0.94, 0.47)
    stroke(
      [
        [1326, 608, 2],
        [1342, 573, 3],
        [1351, 576, 2],
        [1367, 565, 0.2],
      ],
      ink,
      1.15,
      0.3,
      0.39,
      0.2,
    )
    stroke(
      [
        [1367, 565, 1],
        [1388, 568, 11],
        [1389, 544, 9],
        [1413, 547, 0],
      ],
      plum,
      1.15,
      0.16,
      0.5,
      0.18,
    )
    stroke(
      [
        [1270, 637, 1.8],
        [1204, 570, 2.8],
        [1166, 548, 2],
        [1137, 562, 1],
      ],
      jade,
      1.38,
      0.25,
      0.3,
      0.16,
    )
    flower(1137, 562, 0.68, -0.64)
  })
}

// A small vermilion mountain seal, drawn last.
function seal({ view, stroke }) {
  view(1, 0, 0)
  const line = (x, y, a, b, w = 2.5) =>
    stroke(
      [
        [x, y, w],
        [x + (a - x) / 3, y + (b - y) / 3, w * 1.1],
        [a - (a - x) / 3, b - (b - y) / 3, w * 0.91],
        [a, b, w],
      ],
      red,
      1.92,
      0.49,
      0.24,
      0.056,
    )
  line(1494, 65, 1535, 65)
  line(1535, 64, 1535, 114)
  line(1536, 114, 1494, 114)
  line(1494, 115, 1494, 64)
  line(1502, 75, 1502, 95)
  line(1514, 70, 1514, 95)
  line(1527, 74, 1527, 96)
  line(1501, 95, 1528, 95)
  line(1501, 104, 1529, 104, 3)
}

export function painting(name) {
  const brush = makeBrush()
  if (name === 'paper') return brush.finish()
  if (name === 'scroll' || name === 'mountains') mountains(brush, name !== 'scroll')
  if (name === 'scroll' || name === 'bamboo') bamboo(brush, name !== 'scroll')
  if (name === 'scroll' || name === 'orchid') orchids(brush, name !== 'scroll')
  seal(brush)
  return brush.finish()
}
