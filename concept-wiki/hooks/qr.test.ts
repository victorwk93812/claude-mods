import { expect, test } from 'claude-code/testing'

import { checksOf, drawn, formatOf, linesOf, qrOf, versionOf } from './qr'

// A reader written from the standard's description, apart from the maker: it shares
// no table and no arithmetic with it.

// Data codewords in each block, and check codewords to a block, at level L by version
// (ISO/IEC 18004, table 9).
const TABLE: [number[], number][] = [
  [[], 0], [[19], 7], [[34], 10], [[55], 15], [[80], 20], [[108], 26], [[68, 68], 18], [[78, 78], 20], [[97, 97], 24], [[116, 116], 30], [[68, 68, 69, 69], 18],
]
const CENTRES = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]]

/** Multiplies in the field bit by bit. */
function multiplied(a: number, b: number): number {
  let product = 0
  for (let bit = 7; bit >= 0; bit--) {
    product <<= 1
    if (product & 256) product ^= 285
    if ((b >> bit) & 1) product ^= a
  }
  return product
}

function read(code: number[][]): { version: number; mask: number; text: string } {
  const size = code.length
  const version = (size - 17) / 4
  // The format, once round the corner and once at the edges.
  const near = [...[0, 1, 2, 3, 4, 5, 7, 8].map(c => code[8]![c]), ...[7, 5, 4, 3, 2, 1, 0].map(r => code[r]![8])].join('')
  const edges = [...[1, 2, 3, 4, 5, 6, 7].map(r => code[size - r]![8]), ...[8, 7, 6, 5, 4, 3, 2, 1].map(c => code[8]![size - c])].join('')
  expect(near).toBe(edges)
  const format = [...near].map((bit, i) => Number(bit) ^ Number('101010000010010'[i]))
  // Level L.
  expect(format.slice(0, 2)).toEqual([0, 1])
  const mask = format[2]! * 4 + format[3]! * 2 + format[4]!
  expect(code[size - 8]![8]).toBe(1)

  const centres = CENTRES[version]!
  const isFixed = (r: number, c: number) =>
    r === 6 || c === 6 || (r < 9 && (c < 9 || c >= size - 8)) || (r >= size - 8 && c < 9) ||
    (version >= 7 && ((r < 6 && c >= size - 11) || (c < 6 && r >= size - 11))) ||
    centres.some(y => centres.some(x =>
      Math.abs(r - y) < 3 && Math.abs(c - x) < 3 && !(y < 9 && x < 9) && !(y < 9 && x > size - 9) && !(y > size - 9 && x < 9)))
  const isFlipped = (i: number, j: number): boolean => {
    const product = i * j
    if (mask === 0) return !((i + j) & 1)
    if (mask === 1) return !(i & 1)
    if (mask === 2) return j % 3 === 0
    if (mask === 3) return (i + j) % 3 === 0
    if (mask === 4) return !(((i >> 1) + Math.trunc(j / 3)) & 1)
    if (mask === 5) return product % 6 === 0
    if (mask === 6) return !(((product & 1) + (product % 3)) & 1)
    return !((((i + j) & 1) + (product % 3)) & 1)
  }

  let bits = ''
  let isUp = true
  for (let c = size - 1; c > 0; c -= c === 8 ? 3 : 2) {
    for (let n = 0; n < size; n++) {
      const r = isUp ? size - 1 - n : n
      for (const x of [c, c - 1]) if (!isFixed(r, x)) bits += code[r]![x]! ^ (isFlipped(r, x) ? 1 : 0)
    }
    isUp = !isUp
  }
  const words = (bits.match(/.{8}/g) ?? []).map(byte => parseInt(byte, 2))
  const [sizes, checks] = TABLE[version]!
  expect(words.length).toBe(sizes.reduce((sum, one) => sum + one + checks, 0))
  const blocks: number[][] = sizes.map(() => [])
  let at = 0
  for (let i = 0; i < Math.max(...sizes); i++) sizes.forEach((one, b) => { if (i < one) blocks[b]!.push(words[at++]!) })
  for (let i = 0; i < checks; i++) for (const block of blocks) block.push(words[at++]!)

  // Whole, a block is zero at each of the powers its checks were made for.
  for (const block of blocks) {
    for (let i = 0, x = 1; i < checks; i++, x = multiplied(x, 2)) {
      expect(block.reduce((sum, word) => multiplied(sum, x) ^ word, 0)).toBe(0)
    }
  }
  const data = blocks.flatMap((block, i) => block.slice(0, sizes[i])).map(word => word.toString(2).padStart(8, '0')).join('')
  expect(data.slice(0, 4)).toBe('0100')
  const from = version < 10 ? 12 : 20
  const length = parseInt(data.slice(4, from), 2)
  const text = Array.from({ length }, (_, i) => String.fromCharCode(parseInt(data.slice(from + i * 8, from + i * 8 + 8), 2))).join('')
  return { version, mask, text }
}

const KEY = 'aB3_'.repeat(11).slice(0, 43)

test('the checks are those of published examples', () => {
  // The worked example for HELLO WORLD at 1-M, https://www.thonky.com/qr-code-tutorial/error-correction-coding
  expect(checksOf([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17], 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23])
  // ZXing's EncoderTestCase, testGenerateECBytes: the last has a zero where it leads.
  expect(checksOf([67, 70, 22, 38, 54, 70, 86, 102, 118, 134, 150, 166, 182, 198, 214], 18)).toEqual([175, 80, 155, 64, 178, 45, 214, 233, 65, 209, 12, 155, 117, 31, 140, 214, 27, 187])
  expect(checksOf([32, 49, 205, 69, 42, 20, 0, 236, 17], 17)).toEqual([0, 3, 130, 179, 194, 0, 55, 211, 110, 79, 98, 72, 170, 96, 211, 137, 213])
})

test('the format and the version are written as in the tables of the standard', () => {
  // ISO/IEC 18004, annexes C and D, as listed at https://www.thonky.com/qr-code-tutorial/format-version-tables
  const bits = (value: number, count: number) => value.toString(2).padStart(count, '0')
  expect([0, 1, 2, 3, 4, 5, 6, 7].map(mask => bits(formatOf(1, mask), 15))).toEqual([
    '111011111000100', '111001011110011', '111110110101010', '111100010011101', '110011000101111', '110001100011000', '110110001000001', '110100101110110',
  ])
  expect([0, 1, 2, 3, 4, 5, 6, 7].map(mask => bits(formatOf(0, mask), 15))).toEqual([
    '101010000010010', '101000100100101', '101111001111100', '101101101001011', '100010111111001', '100000011001110', '100111110010111', '100101010100000',
  ])
  expect([7, 8, 9, 10].map(version => bits(versionOf(version), 18))).toEqual([
    '000111110010010100', '001000010110111100', '001001101010011001', '001010010011010011',
  ])
})

test('a whole code is drawn as a published one', () => {
  // ZXing's MatrixUtilTestCase, testBuildMatrix, after http://www.swetake.com/qr/qr7.html: 1-H with mask 3.
  const words = [32, 65, 205, 69, 41, 220, 46, 128, 236, 42, 159, 74, 221, 244, 169, 239, 150, 138, 70, 237, 85, 224, 96, 74, 219, 61]
  expect(drawn(1, 2, 3, words).map(row => row.join(''))).toEqual([
    '111111100110001111111', '100000100000001000001', '101110100001001011101', '101110100110001011101', '101110101100101011101', '100000100011101000001', '111111101010101111111',
    '000000001101100000000', '001100111001111010000', '101010000011100101110', '111101101011100111010', '101011011100111001010', '001001110000001011111',
    '000000001101000001011', '111111101111000010110', '100000100001011100000', '101110100100110010011', '101110101101000001110', '101110101111000011100', '100000100000000010100', '111111100011111010010',
  ])
})

test('what is written is read again, at both ends of every version', () => {
  const longest = [17, 32, 53, 78, 106, 134, 154, 192, 230, 271]
  longest.forEach((most, i) => {
    for (const length of [(longest[i - 1] ?? 0) + 1, most]) {
      const text = `https://machine.example.ts.net:8747/#key=${KEY}${'0123456789~!$&()*+,;=:@/?'.repeat(9)}`.slice(0, length)
      const got = read(qrOf(text)!)
      expect([got.version, got.text]).toEqual([i + 1, text])
    }
  })
  expect(qrOf('x'.repeat(272))).toBeUndefined()
})

test('a code with any of the masks can be read', () => {
  // By hand: bytes, 14 of them, the text and the end, and what fills it up.
  const text = 'any mask at all'.slice(0, 14)
  const bits = `0100${'00001110'}${[...text].map(c => c.charCodeAt(0).toString(2).padStart(8, '0')).join('')}0000`
  const words = [...bits.match(/.{8}/g)!.map(byte => parseInt(byte, 2)), 236, 17, 236]
  for (let mask = 0; mask < 8; mask++) {
    const got = read(drawn(1, 1, mask, [...words, ...checksOf(words, 7)]))
    expect(got).toEqual({ version: 1, mask, text })
  }
})

test('in the pane two rows go to a line, with four light ones all round', () => {
  const code = qrOf(`https://machine.example.ts.net:8747/#key=${KEY}`)!
  expect(code.length).toBe(37)
  const lines = linesOf(code)
  expect(lines).toHaveLength(23)
  for (const line of lines) expect(line).toHaveLength(45)
  expect(lines[0]!.trim() + lines[1]!.trim() + lines[21]!.trim() + lines[22]!.trim()).toBe('')
  expect(lines[2]).toMatch(/^ {4}█▀▀▀▀▀█ .* █▀▀▀▀▀█ {4}$/)
  // Taken apart again it is the code.
  const rows = lines.flatMap(line => [[...line].map(c => ('▀█'.includes(c) ? 1 : 0)), [...line].map(c => ('▄█'.includes(c) ? 1 : 0))])
  expect(rows.slice(4, 41).map(row => row.slice(4, 41))).toEqual(code)
})
