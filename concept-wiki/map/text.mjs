// Shared by server.mjs and the page, which gets this file pasted into its script.
import { readCode, tokenNodes } from './code.mjs'

/** The same as `slug` in hooks/graph.ts, which names the notes' files. */
export const slug = text =>
  [...text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')]
    .slice(0, 48)
    .join('')
    .replace(/-+$/, '')

const INLINE = new RegExp(
  [
    '`([^`\\n]+)`',
    '\\[\\[([^[\\]\\n|]{1,80})(?:\\|([^[\\]\\n]{1,80}))?\\]\\]',
    '\\[([^[\\]\\n]{1,300})\\]\\(([^\\s()]{1,2000})\\)',
    '(https?:\\/\\/[^\\s<>"\'`()[\\]]{1,2000}[^\\s<>"\'`()[\\].,;:!?*_])',
    // Before the marks for emphasis, which mean something else in a formula.
    '\\$\\$([^$\\n]{1,1000})\\$\\$',
    '\\$(?![\\s$])([^$\\n]{0,500}[^\\s$\\\\])\\$(?!\\d)',
    '\\\\\\(([^\\n]{1,500}?)\\\\\\)',
    '\\*\\*(?=\\S)([^\\n]{1,2000}?\\S|\\S)\\*\\*(?!\\*)',
    '~~(?=\\S)([^~\\n]{1,2000})(?<!\\s)~~',
    '(?<![\\p{L}\\p{N}*])\\*(?=[^\\s*])([^*\\n]{1,2000})(?<!\\s)\\*(?!\\*)',
    '(?<![\\p{L}\\p{N}_])_(?=[^\\s_])([^_\\n]{1,2000})(?<!\\s)_(?![\\p{L}\\p{N}_])',
    '\\\\([\\\\`*_{}[\\]()#+.!|~$>-])',
  ].join('|'),
  'gu',
)

function webAddress(text) {
  try {
    const url = new URL(text)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined
  } catch {
    return undefined
  }
}

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/
const HEADING = /^(#{1,6})\s+(.*)$/
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const QUOTE = /^\s*>\s?/
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/
const MATH = /^\s*(\$\$|\\\[)/
const DIVIDER = /^\s*\|?(\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/
const TASK = /^\[([ xX])\]\s+/
const startsBlock = line => [FENCE, HEADING, ITEM, QUOTE, RULE, MATH].some(one => one.test(line))
const isFenceEnd = (line, fence) => line.trim().startsWith(fence) && !line.trim().replaceAll(fence[0], '')
const isTableAt = (lines, i) =>
  lines[i].includes('|') && lines[i + 1]?.includes('|') && lines[i + 1].includes('-') && DIVIDER.test(lines[i + 1])

/** A table row's cells. A bar in code or in a [[Term|label]] doesn't part two cells. */
function cellsOf(line) {
  const row = line.trim().replace(/^\|/, '')
  const cells = ['']
  for (const [piece] of row.matchAll(/\\\||`[^`]*`|\[\[[^\]|]{1,80}\|[^\]]{1,80}\]\]|[^\\`[|]+|[^]/g)) {
    if (piece === '|') cells.push('')
    else cells[cells.length - 1] += piece === '\\|' ? '|' : piece
  }
  if (cells.length > 1 && !cells.at(-1).trim()) cells.pop()
  return cells.map(cell => cell.trim())
}
const sideOf = mark => (/^:-+:$/.test(mark) ? 'is-middle' : /^-+:$/.test(mark) ? 'is-right' : '')

/**
 * Markdown as { from, el } for each block: where in the text it begins, and its
 * element. The text is untrusted: every piece of it goes in as text, and the one
 * attribute taken from it is a checked http(s) address.
 * `openTerm(title)` gives { press, isNew } for a [[Term]] that can be pressed, and
 * `copy(button)` is what the button over a piece of code does; without it, there is none.
 */
export function renderBlocks(markdown, doc, openTerm, copy) {
  const make = (tag, children = [], name = '') => {
    const el = doc.createElement(tag)
    if (name) el.className = name
    el.append(...children)
    return el
  }

  const link = (address, children) => {
    const href = webAddress(address)
    if (!href) return children
    const el = make('a', children)
    el.href = href
    el.target = '_blank'
    el.rel = 'noopener noreferrer'
    return [el]
  }

  const term = (title, label) => {
    const known = openTerm(title)
    if (!known) return label
    const el = make('button', [label], known.isNew ? 'term is-new' : 'term')
    el.type = 'button'
    el.addEventListener('click', known.press)
    el.term = title
    return el
  }

  const inline = (text, depth = 0) => {
    if (depth > 4) return [text]
    const out = []
    let from = 0
    for (const hit of text.matchAll(INLINE)) {
      const [all, code, title, label, words, address, bare, wide, math, paren, bold, gone, star, under, escaped] = hit
      if (hit.index > from) out.push(text.slice(from, hit.index))
      from = hit.index + all.length
      if (code !== undefined) out.push(make('code', [code]))
      else if (title !== undefined) out.push(term(title.trim(), label ?? title))
      else if (words !== undefined) out.push(...link(address, inline(words, depth + 1)))
      else if (bare !== undefined) out.push(...link(bare, [bare]))
      else if (wide ?? math ?? paren) out.push(make('span', [(wide ?? math ?? paren).trim()], 'math'))
      else if (bold !== undefined) out.push(make('strong', inline(bold, depth + 1)))
      else if (gone !== undefined) out.push(make('del', inline(gone, depth + 1)))
      else if (escaped !== undefined) out.push(escaped)
      else out.push(make('em', inline(star ?? under, depth + 1)))
    }
    if (from < text.length) out.push(text.slice(from))
    return out
  }

  const codeBlock = (code, info) => {
    const { label, tokens } = readCode(code, info)
    const head = make('div', [make('span', [label])], 'code-head')
    if (copy) {
      const button = make('button', ['Copy'], 'copy')
      button.type = 'button'
      button.addEventListener('click', () => copy(button))
      head.append(button)
    }
    // Not part of what is written: the page neither reveals it piece by piece nor redraws it.
    head.isFrame = true
    const pre = make('pre', [make('code', tokenNodes(tokens, doc))])
    // Long lines scroll, which a keyboard has to be able to do too.
    pre.tabIndex = 0
    return make('div', [head, pre], 'code')
  }

  const table = lines => {
    const [head, marks, ...rows] = lines.map(cellsOf)
    const sides = marks.map(sideOf)
    const row = (cells, tag) => make('tr', head.map((_, i) => make(tag, inline(cells[i] ?? ''), sides[i])))
    const el = make('div', [make('table', [make('thead', [row(head, 'th')]), make('tbody', rows.map(cells => row(cells, 'td')))])], 'table')
    el.tabIndex = 0
    return el
  }

  const margin = line => /^\s*/.exec(line)[0].length

  const blocks = (lines, depth = 0) => {
    const out = []
    let i = 0
    let start = 0
    const put = el => out.push({ line: start, el })
    const takeWhile = test => {
      const from = i
      while (i < lines.length && test(lines[i])) i++
      return lines.slice(from, i)
    }
    const nextFilled = () => {
      let at = i
      while (at < lines.length && !lines[at].trim()) at++
      return at
    }
    // What is indented under a list item, blank lines between included.
    const takeInside = indent => {
      const from = i
      for (let at = nextFilled(); at < lines.length && margin(lines[at]) > indent + 1; at = nextFilled()) i = at + 1
      return lines.slice(from, i)
    }
    const inner = lines => blocks(lines, depth + 1).map(one => one.el)
    while (i < lines.length) {
      const line = lines[i]
      start = i
      const [, fence, info] = FENCE.exec(line) ?? []
      const heading = HEADING.exec(line)
      const item = ITEM.exec(line)
      const math = MATH.exec(line)?.[1]
      if (!line.trim()) i++
      else if (fence) {
        i++
        const code = takeWhile(one => !isFenceEnd(one, fence))
        i++
        put(codeBlock(code.join('\n'), info))
      } else if (math && !line.trim().slice(2).replace(/(\$\$|\\\])\s*$/, '').match(/\$\$|\\\]/)) {
        const close = math === '$$' ? '$$' : '\\]'
        const [first, ...more] = [line.trim().slice(2), ...lines.slice(i + 1)]
        i++
        const inside = [first]
        if (!first.trimEnd().endsWith(close)) {
          for (const one of more) {
            if (!one.trim()) break
            i++
            inside.push(one)
            if (one.trimEnd().endsWith(close)) break
          }
        }
        const text = inside.join('\n').trimEnd()
        put(make('div', [(text.endsWith(close) ? text.slice(0, -2) : text).trim()], 'math is-block'))
      } else if (heading) {
        i++
        // The panel's title is the page's h2.
        put(make(`h${Math.min(6, heading[1].length + 2)}`, inline(heading[2])))
      } else if (RULE.test(line)) {
        i++
        put(make('hr'))
      } else if (QUOTE.test(line) && depth < 5) {
        put(make('blockquote', inner(takeWhile(one => QUOTE.test(one)).map(one => one.replace(QUOTE, '')))))
      } else if (item && depth < 5) {
        const indent = item[1].length
        const isOrdered = /\d/.test(item[2])
        const items = []
        for (;;) {
          const next = i < lines.length ? ITEM.exec(lines[i]) : null
          if (!next || RULE.test(lines[i]) || next[1].length > indent + 1 || next[1].length < indent || /\d/.test(next[2]) !== isOrdered) break
          i++
          const inside = takeInside(indent)
          const strip = inside.reduce((least, one) => (one.trim() ? Math.min(least, margin(one)) : least), Infinity)
          const task = TASK.exec(next[3])
          const el = make('li', [...inline(task ? next[3].slice(task[0].length) : next[3]), ...inner(inside.map(one => one.slice(strip)))])
          if (task) {
            const box = make('input')
            box.type = 'checkbox'
            box.disabled = true
            box.checked = task[1] !== ' '
            el.className = 'task'
            el.prepend(box)
          }
          items.push(el)
          // A blank line between two items does not end the list.
          const ahead = nextFilled()
          if (ahead < lines.length && ITEM.test(lines[ahead])) i = ahead
        }
        const list = make(isOrdered ? 'ol' : 'ul', items)
        if (isOrdered) list.start = parseInt(item[2], 10)
        put(list)
      } else if (isTableAt(lines, i)) {
        i += 2
        const rows = takeWhile(one => one.trim() && one.includes('|') && !startsBlock(one))
        put(table([...lines.slice(start, start + 2), ...rows]))
      } else {
        i++
        while (i < lines.length && lines[i].trim() && !startsBlock(lines[i]) && !isTableAt(lines, i)) i++
        put(make('p', inline(lines.slice(start, i).join('\n'))))
      }
    }
    return out
  }

  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const starts = [0]
  for (const line of lines) starts.push(starts.at(-1) + line.length + 1)
  return blocks(lines).map(({ line, el }) => ({ from: starts[line], el }))
}

/** Markdown as DOM nodes: see renderBlocks. */
export const renderMarkdown = (...given) => renderBlocks(...given).map(one => one.el)

// What is whole within a line, so that the marks in it open nothing.
const WHOLE = /`[^`\n]+`|\[\[[^[\]\n]{1,161}\]\]|\[[^[\]\n]{1,300}\]\([^\s()]{1,2000}\)|\$\$[^$\n]{1,1000}\$\$|\$(?![\s$])[^$\n]{0,500}[^\s$\\]\$(?!\d)|\\\([^\n]{1,500}?\\\)|\\[^\n(]/g
// What may still turn out to be something, at the end of a line.
const OPENING = [
  // A [[Term]], a [link](address) or a task's box.
  /!?\[(?:\[[^\]\n]{0,170}\]?|[^[\]\n]{0,80}|[^[\]\n]{0,300}\](?:\([^\s()]{0,2000})?)$/,
  /https?:\/\/[^\s<>"'`()[\]]{0,2000}$|\bh(?:tt?p?s?:?\/?)$/,
  /\\(?:\([^\n]{0,200})?$/,
  // Money is no formula.
  /\$\$?(?=[^\s\d$])[^$\n]{0,200}$/,
  /(?:\*{1,3}|~{1,2}|_{1,3}|`+|\$\$?)$/,
]
// A word that may still grow, and would then jump to the next line.
const LAST_WORD = /(?<![^\s*("“])[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{M}\p{N}'’-]{1,24}$/u
const LEAD = /^(?:\s*(?:>|[-*+](?=\s)|\d{1,9}[.)](?=\s)))*\s*/

/** What closes the marks that are open at the end of a line. */
function closing(line) {
  const open = []
  for (const { 0: mark, index } of line.matchAll(/`|\*\*|~~|\*|_/g)) {
    const [before, after] = [line[index - 1] ?? ' ', line[index + mark.length] ?? ' ']
    const at = open.lastIndexOf(mark)
    if (at >= 0 && /\S/.test(before)) open.splice(at)
    else if (/\S/.test(after) && (mark.length > 1 || !/[\p{L}\p{N}]/u.test(before))) open.push(mark)
    if (open.at(-1) === '`') break
  }
  return open.reverse().join('')
}

/**
 * The part of a reply that can be shown while it is still being written. What is only
 * half there is kept back until it is clear what it becomes: a word, a mark, a term, a link,
 * a table's row. Bold text and the like is closed, so that it shows as such at once.
 */
export function settled(markdown) {
  const text = markdown.replace(/\r\n?/g, '\n')
  const lines = text.split('\n')
  const last = lines.pop()
  let fence = ''
  for (const line of lines) {
    const bare = line.replace(LEAD, '')
    if (fence) {
      if (isFenceEnd(bare, fence)) fence = ''
    } else fence = FENCE.exec(bare)?.[1] ?? ''
  }
  const whole = () => {
    // Bars may be the head of a table, which shows itself in the line below.
    const isHead = /^\s*\|/.test(lines.at(-1) ?? '') && !/^\s*\|/.test(lines.at(-2) ?? '')
    return (isHead ? lines.slice(0, -1) : lines).join('\n')
  }
  const lead = LEAD.exec(last)[0]
  const rest = last.slice(lead.length)
  if (fence) return /^(?:`+|~+)\s*$/.test(rest) ? lines.join('\n') : text
  // The language of a piece of code is known once its line is whole.
  if (!rest || /^(?:`{1,2}$|`{3}|~{1,2}$|~{3}|\||\$\$|\\\[)/.test(rest)) return whole()
  if (/^(?:#{1,6}|\d{1,9}[.)]?|[-*_+](?:\s*[-*_])*)\s*$/.test(rest)) return whole()
  let shown = rest.replace(LAST_WORD, '')
  let marks = shown.replace(WHOLE, one => 'x'.repeat(one.length))
  // Nothing in OPENING is longer than this, nor are there so many of them in a line that means something.
  const FAR = 2600
  for (let i = 0, times = 0; i < OPENING.length && times < 40; i++) {
    const from = Math.max(0, marks.length - FAR)
    const at = marks.slice(from).search(OPENING[i])
    if (at < 0) continue
    times++
    marks = marks.slice(0, from + at)
    shown = shown.slice(0, from + at)
    // What is now at the end may be a mark as well.
    i = -1
  }
  if (!shown.trim()) return whole()
  const close = closing(marks)
  return [...lines, lead + (close ? shown.trimEnd() + close : shown)].join('\n')
}
