// How much room text takes in a terminal, where Chinese, Japanese, Korean and
// emoji are two columns wide.

const WIDE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f1e6}-\u{1f1ff}\u{20000}-\u{3fffd}\ufe0f]|\p{Emoji_Presentation}/u
const NONE = /^[\p{M}\p{Cf}\p{Cc}]+$/u

const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const split = (text: string): string[] => [...letters.segment(text)].map(one => one.segment)
const widthOf = (letter: string) => (NONE.test(letter) ? 0 : WIDE.test(letter) ? 2 : 1)

export const columnsOf = (text: string): number =>
  // Plain text, which most is, needs no look at each letter.
  /^[\x20-\x7e]*$/.test(text) ? text.length : split(text).reduce((sum, one) => sum + widthOf(one), 0)

/** The text on one row of `room` columns, its end cut off when it is longer. */
export function cutTo(text: string, room: number): string {
  if (columnsOf(text) <= room) return text
  let kept = ''
  let used = 1
  for (const one of split(text)) {
    used += widthOf(one)
    if (used > room) break
    kept += one
  }
  return `${kept.trimEnd()}…`
}

/** How many rows the text takes when it wraps at `room` columns. */
export function rowsOf(text: string, room: number): number {
  let rows = 0
  for (const line of text.split('\n')) {
    rows++
    let used = 0
    for (const word of line.match(/\s+|\S+/g) ?? []) {
      const size = columnsOf(word)
      if (used + size <= room) used += size
      else if (/^\s/.test(word)) used = room
      else {
        const more = Math.ceil(size / room) - 1
        rows += more + (used ? 1 : 0)
        used = size - more * room
      }
    }
  }
  return rows
}
