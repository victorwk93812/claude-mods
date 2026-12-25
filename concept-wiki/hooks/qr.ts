// Draws a QR code, after ISO/IEC 18004: plain bytes, versions 1 to 10, and level L, as
// a screen has no stains. That is room for 271 characters, and a sign-in link has about 90.

/** How a code writes level L. */
const LEVEL = 1
/** Light modules a reader needs on every side. */
const BORDER = 4

// By version: the check codewords in each block, and the number of blocks.
const CHECKS = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18]
const BLOCKS = [1, 1, 1, 1, 1, 2, 2, 2, 2, 4]

type Grid = number[][]

const sizeOf = (version: number) => 17 + 4 * version
const bitsOf = (value: number, count: number) => Array.from({ length: count }, (_, i) => (value >> (count - 1 - i)) & 1)

// Powers of 2 in the field of 256 that the checks are worked out in, and their logarithms.
const POWER: number[] = []
const LOG: number[] = []
for (let i = 0, x = 1; i < 255; i++) {
  POWER[i] = x
  LOG[x] = i
  x = (x << 1) ^ (x > 127 ? 0x11d : 0)
}
const times = (a: number, b: number) => (a && b ? POWER[(LOG[a]! + LOG[b]!) % 255]! : 0)

/** The Reed-Solomon check codewords for a block of data. */
export function checksOf(data: readonly number[], count: number): number[] {
  let divisor = [1]
  for (let i = 0; i < count; i++) {
    const next = [...divisor, 0]
    divisor.forEach((value, j) => { next[j + 1]! ^= times(value, POWER[i]!) })
    divisor = next
  }
  const rest = [...data, ...Array<number>(count).fill(0)]
  data.forEach((_, i) => {
    const lead = rest[i]!
    divisor.forEach((value, j) => { rest[i + j]! ^= times(value, lead) })
  })
  return rest.slice(data.length)
}

/** `value` with `count` check bits after it. */
function checked(value: number, count: number, divisor: number): number {
  let rest = value << count
  for (let top = 31 - Math.clz32(rest); top >= count; top = 31 - Math.clz32(rest)) rest ^= divisor << (top - count)
  return (value << count) | rest
}
export const formatOf = (level: number, mask: number) => checked((level << 3) | mask, 10, 0x537) ^ 0x5412
export const versionOf = (version: number) => checked(version, 12, 0x1f25)

/** What every code of a version has in the same place: 1 is dark, 0 light, and -1 is left for the data. */
function frameOf(version: number): Grid {
  const size = sizeOf(version)
  const grid: Grid = Array.from({ length: size }, () => Array<number>(size).fill(-1))
  const put = (row: number, column: number, value: number) => {
    if (row >= 0 && row < size && column >= 0 && column < size) grid[row]![column] = value
  }
  /** Squares inside each other, dark where the distance from the centre is in `dark`. */
  const square = (row: number, column: number, reach: number, dark: number[]) => {
    for (let y = -reach; y <= reach; y++) {
      for (let x = -reach; x <= reach; x++) put(row + y, column + x, dark.includes(Math.max(Math.abs(y), Math.abs(x))) ? 1 : 0)
    }
  }
  for (let i = 0; i < size; i++) {
    put(6, i, i % 2 ? 0 : 1)
    put(i, 6, i % 2 ? 0 : 1)
  }
  for (const [row, column] of [[3, 3], [3, size - 4], [size - 4, 3]] as const) square(row, column, 4, [0, 1, 3])
  const last = size - 7
  const centres = version === 1 ? [] : version < 7 ? [6, last] : [6, (6 + last) / 2, last]
  for (const row of centres) {
    for (const column of centres) {
      const isAtFinder = (row === 6 && (column === 6 || column === last)) || (row === last && column === 6)
      if (!isAtFinder) square(row, column, 2, [0, 2])
    }
  }
  if (version >= 7) {
    bitsOf(versionOf(version), 18).reverse().forEach((bit, i) => {
      put(Math.floor(i / 3), size - 11 + (i % 3), bit)
      put(size - 11 + (i % 3), Math.floor(i / 3), bit)
    })
  }
  putFormat(grid, 0)
  return grid
}

/** Writes the level and the mask down, in both places. */
function putFormat(grid: Grid, format: number): void {
  const size = grid.length
  bitsOf(format, 15).forEach((bit, i) => {
    // Round the corner of the first finder, past the timing lines, and along the other two.
    if (i < 8) grid[8]![i < 6 ? i : i + 1] = bit
    else grid[i === 8 ? 7 : 14 - i]![8] = bit
    if (i < 7) grid[size - 1 - i]![8] = bit
    else grid[8]![size - 15 + i] = bit
  })
  grid[size - 8]![8] = 1
}

const MASKS: ((row: number, column: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  r => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
]

/** The whole code for codewords in their final order. */
export function drawn(version: number, level: number, mask: number, codewords: readonly number[]): Grid {
  const grid = frameOf(version)
  const bits = codewords.flatMap(word => bitsOf(word, 8))
  const size = grid.length
  let at = 0
  // In pairs of columns from the right, up and down by turns, passing over the timing line.
  for (let pair = 0, right = size - 1; right > 0; right -= 2, pair++) {
    if (right === 6) right--
    for (let step = 0; step < size; step++) {
      const row = pair % 2 ? step : size - 1 - step
      for (const column of [right, right - 1]) {
        if (grid[row]![column] === -1) grid[row]![column] = (bits[at++] ?? 0) ^ (MASKS[mask]!(row, column) ? 1 : 0)
      }
    }
  }
  putFormat(grid, formatOf(level, mask))
  return grid
}

/** How hard a code is to read, by the standard's four rules: the mask with the least is used. */
function penaltyOf(grid: Grid): number {
  const rows = grid.map(row => row.join(''))
  const columns = grid.map((_, i) => grid.map(row => row[i]).join(''))
  let penalty = 0
  for (const line of [...rows, ...columns]) {
    for (const run of line.match(/0{5,}|1{5,}/g) ?? []) penalty += run.length - 2
    penalty += 40 * (`0000${line}0000`.match(/(?=00001011101|10111010000)/g) ?? []).length
  }
  for (let r = 1; r < grid.length; r++) {
    for (let c = 1; c < grid.length; c++) {
      const one = grid[r]![c]
      if (one === grid[r - 1]![c] && one === grid[r]![c - 1] && one === grid[r - 1]![c - 1]) penalty += 3
    }
  }
  const dark = rows.join('').replaceAll('0', '').length / grid.length ** 2
  return penalty + 10 * Math.floor(Math.abs(dark * 100 - 50) / 5)
}

/** Data in blocks with their checks, then a codeword from each block by turns. */
function interleaved(data: readonly number[], version: number): number[] {
  const count = BLOCKS[version - 1]!
  const short = Math.floor(data.length / count)
  // The last ones have one more when it doesn't come out even.
  const shorts = count - (data.length % count)
  const blocks = Array.from({ length: count }, (_, i) => {
    const from = i * short + Math.max(0, i - shorts)
    return data.slice(from, from + short + (i < shorts ? 0 : 1))
  })
  const checks = blocks.map(block => checksOf(block, CHECKS[version - 1]!))
  const byTurns = (all: number[][]) =>
    Array.from({ length: Math.max(...all.map(one => one.length)) }, (_, i) => all.flatMap(one => one.slice(i, i + 1))).flat()
  return [...byTurns(blocks), ...byTurns(checks)]
}

/** The code for ASCII text, by row, 1 where it is dark; undefined when there is no room for it. */
export function qrOf(text: string): Grid | undefined {
  for (let version = 1; version <= CHECKS.length; version++) {
    const countBits = version < 10 ? 8 : 16
    const free = frameOf(version).flat().filter(value => value === -1).length
    const size = Math.floor(free / 8) - CHECKS[version - 1]! * BLOCKS[version - 1]!
    if (4 + countBits + text.length * 8 > size * 8) continue
    const bits = [...bitsOf(4, 4), ...bitsOf(text.length, countBits), ...[...text].flatMap(c => bitsOf(c.charCodeAt(0), 8)), 0, 0, 0, 0].slice(0, size * 8)
    const data = Array.from({ length: Math.ceil(bits.length / 8) }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).join('').padEnd(8, '0'), 2))
    for (let i = 0; data.length < size; i++) data.push(i % 2 ? 17 : 236)
    const codewords = interleaved(data, version)
    const all = MASKS.map((_, mask) => drawn(version, LEVEL, mask, codewords))
    const penalties = all.map(penaltyOf)
    return all[penalties.indexOf(Math.min(...penalties))]
  }
  return undefined
}

/** A code as lines of text with its border, two rows in each: for dark ink on a light ground. */
export function linesOf(code: Grid): string[] {
  const width = code.length + 2 * BORDER
  const at = (row: number, column: number) => code[row - BORDER]?.[column - BORDER] === 1
  return Array.from({ length: Math.ceil(width / 2) }, (_, i) =>
    Array.from({ length: width }, (_, column) => ' ▀▄█'[(at(2 * i, column) ? 1 : 0) + (at(2 * i + 1, column) ? 2 : 0)]).join(''))
}
