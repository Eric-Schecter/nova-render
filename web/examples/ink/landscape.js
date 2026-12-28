// Broad broken washes, then the finer "wrinkle" strokes and pines.
const slate = [1.22, 1, 0.87]
const soot = [1.05, 1, 0.96]
const pine = [1.14, 0.97, 1]
const cinnabar = [0.17, 1.24, 1.56]

export function mountains(brush, solo) {
  const { random: rand, stroke, strip, section } = brush
  if (solo) brush.view(1.22, -388, -34)
  function ridge(keys, foot, strength, rough, trees = 0) {
    const samples = []
    function split(x0, y0, x1, y1, amp) {
      if (x1 - x0 < 3) {
        samples.push([x0, y0])
        return
      }
      const mid = 0.38 + 0.24 * rand()
      const x = x0 + (x1 - x0) * mid
      const y = y0 + (y1 - y0) * mid + (rand() - 0.5) * amp
      split(x0, y0, x, y, amp * 0.64)
      split(x, y, x1, y1, amp * 0.64)
    }
    for (let i = 1; i < keys.length; i++) {
      const [x, y] = keys[i - 1],
        [x1, y1] = keys[i]
      split(x, y, x1, y1, rough * Math.sqrt(x1 - x))
    }
    // Leave pale mist around the orchid sprays and taper at the end of a wash.
    function weight(x, y) {
      const end = Math.max(0, Math.min(1, (x - keys[0][0]) / 86, (keys.at(-1)[0] - x) / 86))
      const mist = solo ? 0 : 0.89 * Math.exp(-(((x - 1210) / 351) ** 4 + ((y - 490) / 150) ** 2))
      return end * (1 - mist)
    }
    strip(
      samples.map(([x, y]) => [
        x,
        y,
        0,
        Math.max(30, foot - y),
        (0.9 + 0.1 * Math.sin(x * 0.03)) * weight(x, y),
      ]),
      slate,
      strength,
      -1,
      0.89,
      0.8,
    )
    for (let i = 2; i < samples.length - 2; i += Math.ceil(4 * rand()) + 1) {
      const [x, y] = samples[i]
      const r = rand(),
        l = (foot - y) * (0.12 + 0.62 * rand())
      const w = 2 + rand() ** 3 * 25
      if (l < 10) continue
      const left = samples[i - 2][1] > y
      const value = strength * weight(x, y)
      const v = -l * (0.13 + 0.37 * r)
      stroke(
        [
          [x, y, 0.22],
          [x + v * 0.64, y + l * 0.27, w],
          [x + v * 0.52, y + l * 0.59, w * 0.48],
          [x + v, y + l, 0.2],
        ],
        slate,
        value * (left ? 0.73 : 0.16) * r,
        0.44 + r * 0.44,
        0.58,
        0.007,
      )
      if (rand() < trees) {
        const h = 2 + 16 * rand() ** 2
        stroke(
          [
            [x, y + 3, 0.7],
            [x, y - h * 0.4, 1],
            [x + 0.5, y - h * 0.75, 0.6],
            [x, y - h, 0],
          ],
          pine,
          value * 1.2,
          0.4,
          0.18,
          0.002,
        )
        for (let j = 0; j < 5; j++) {
          const t = j / 5,
            b = y - h * (1 - t),
            length = h * (0.08 + 0.24 * t)
          stroke(
            [
              [x - length, b + 2, 0.1],
              [x - length * 0.35, b, 1.1 + t],
              [x + length * 0.2, b - 0.6, 1.3 + t],
              [x + length, b + 1, 0.1],
            ],
            pine,
            value * 0.96,
            0.45,
            0.39,
            0.002,
          )
        }
      }
    }
  }
  section(solo ? 3 : 1.25, () => {
    const disk = []
    for (let i = 0; i <= 100; i++) {
      const t = (Math.PI * i) / 100
      disk.push([890 - 62 * Math.cos(t), 194, 0, 62 * Math.sin(t), 0.91 + 0.055 * Math.sin(t * 3)])
    }
    strip(disk, cinnabar, 0.55, 0.015, 0.83, 0.59)
    ridge(
      [
        [110, 465],
        [300, 295],
        [470, 382],
        [583, 329],
        [643, 367],
        [741, 296],
        [822, 360],
        [966, 269],
        [1117, 327],
        [1391, 204],
        [1630, 312],
      ],
      530,
      0.138,
      4,
    )
  })
  section(solo ? 3 : 1.35, () => {
    ridge(
      [
        [460, 513],
        [635, 437],
        [705, 480],
        [823, 392],
        [890, 415],
        [973, 331],
        [1007, 350],
        [1116, 201],
        [1141, 234],
        [1186, 191],
        [1220, 200],
        [1261, 296],
        [1324, 256],
        [1380, 381],
        [1560, 290],
        [1660, 338],
      ],
      570,
      0.3,
      5.5,
    )
    ridge(
      [
        [885, 495],
        [1063, 422],
        [1178, 457],
        [1233, 405],
        [1271, 415],
        [1322, 371],
        [1337, 398],
        [1402, 286],
        [1424, 299],
        [1505, 157],
        [1558, 219],
        [1611, 116],
      ],
      592,
      0.39,
      6,
      0.09,
    )
  })
  section(solo ? 3 : 1.5, () => {
    ridge(
      [
        [-30, 345],
        [119, 382],
        [196, 291],
        [290, 426],
        [463, 464],
        [509, 431],
        [610, 512],
        [698, 528],
        [768, 574],
        [811, 615],
      ],
      634,
      0.41,
      4.6,
      0.38,
    )
    ridge(
      [
        [865, 611],
        [945, 573],
        [982, 554],
        [1045, 546],
        [1088, 507],
        [1146, 518],
        [1208, 459],
        [1270, 496],
        [1362, 413],
        [1580, 510],
        [1630, 448],
      ],
      639,
      0.54,
      3.4,
      0.62,
    )
    for (let i = 0; i < 72; i++) {
      const x = 272 + rand() * 1050,
        y = 596 + rand() ** 2 * 202,
        l = rand() ** 3 * 174 + 8
      stroke(
        [
          [x, y, 0],
          [x + l * 0.27, y - 2, 1 + rand() * 2],
          [x + l * 0.77, y + 1, 1],
          [x + l, y, 0],
        ],
        slate,
        0.032 + rand() * 0.22,
        0.65,
        0.39,
        0.01,
      )
    }
  })
  section(solo ? 2 : 1.05, () => {
    // A skiff, a standing boatman and the broken reflection.
    const x = 793,
      y = 664
    stroke(
      [
        [x - 65, y - 10, 0.1],
        [x - 52, y + 5, 9],
        [x + 36, y + 7, 6],
        [x + 63, y - 6, 0.2],
      ],
      soot,
      1.84,
      0.42,
      0.31,
    )
    stroke(
      [
        [x - 45, y - 6, 0],
        [x - 26, y - 3, 1.9],
        [x + 20, y - 3, 1],
        [x + 56, y - 6, 0.15],
      ],
      soot,
      1.6,
      0.2,
      0.21,
    )
    stroke(
      [
        [x - 23, y - 2, 5],
        [x - 14, y - 28, 9],
        [x + 9, y - 27, 13],
        [x + 21, y - 3, 2],
      ],
      soot,
      1,
      0.46,
      0.42,
    )
    stroke(
      [
        [x + 29, y - 4, 3],
        [x + 30, y - 12, 6],
        [x + 28, y - 23, 3],
        [x + 32, y - 28, 1.1],
      ],
      soot,
      2,
      0.3,
      0.27,
    )
    stroke(
      [
        [x + 21, y - 26, 0.1],
        [x + 32, y - 31, 3],
        [x + 30, y - 29, 4],
        [x + 39, y - 25, 0],
      ],
      soot,
      2.1,
      0.26,
      0.27,
    )
    stroke(
      [
        [x + 21, y - 44, 0],
        [x + 40, y - 19, 1.2],
        [x + 51, y - 9, 0.91],
        [x + 71, y + 9, 0.1],
      ],
      soot,
      2,
      0.3,
      0.25,
    )
    for (let i = 0; i < 23; i++) {
      const u = x + rand() * 80 - 54,
        v = y + 7 + rand() ** 1.6 * 22
      stroke(
        [
          [u, v, 0],
          [u + 5, v - 1, 1.6],
          [u + 19, v, 0.75],
          [u + rand() * 40 + 15, v, 0.1],
        ],
        slate,
        0.35,
        0.68,
        0.3,
        0.01,
      )
    }
    for (const [bx, by, l] of [
      [720, 253, 17],
      [746, 267, 9],
      [681, 237, 11],
      [788, 251, 6],
      [697, 273, 7],
    ]) {
      for (const k of [1, -1])
        stroke(
          [
            [bx, by, 1.2],
            [bx + k * l * 0.24, by - l * 0.25, 2.35],
            [bx + k * l * 0.54, by - l * (0.6 + 0.32 * k), 1.6],
            [bx + k * l, by - l * (0.23 + 0.3 * k), 0],
          ],
          soot,
          1.36,
          0.34,
          0.23,
          0.052,
        )
    }
  })
}
