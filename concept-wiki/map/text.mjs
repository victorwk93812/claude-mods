// Shared by server.mjs and the page, which gets this file pasted into its script.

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
    '\\*\\*(?=\\S)([^\\n]{1,2000}?\\S|\\S)\\*\\*',
    '(?<![\\p{L}\\p{N}*])\\*(?=[^\\s*])([^*\\n]{1,2000})(?<!\\s)\\*(?!\\*)',
    '(?<![\\p{L}\\p{N}_])_(?=[^\\s_])([^_\\n]{1,2000})(?<!\\s)_(?![\\p{L}\\p{N}_])',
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

/**
 * Markdown as DOM nodes. The text is untrusted: every piece of it goes in as
 * text, and the one attribute taken from it is a checked http(s) address.
 * `openTerm(title)` gives { press, isNew } for a [[Term]] that can be pressed.
 */
export function renderMarkdown(markdown, doc, openTerm) {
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
    return el
  }

  const inline = (text, depth = 0) => {
    if (depth > 4) return [text]
    const out = []
    let from = 0
    for (const hit of text.matchAll(INLINE)) {
      const [all, code, title, label, words, address, bare, bold, star, under] = hit
      if (hit.index > from) out.push(text.slice(from, hit.index))
      from = hit.index + all.length
      if (code !== undefined) out.push(make('code', [code]))
      else if (title !== undefined) out.push(term(title.trim(), label ?? title))
      else if (words !== undefined) out.push(...link(address, inline(words, depth + 1)))
      else if (bare !== undefined) out.push(...link(bare, [bare]))
      else if (bold !== undefined) out.push(make('strong', inline(bold, depth + 1)))
      else out.push(make('em', inline(star ?? under, depth + 1)))
    }
    if (from < text.length) out.push(text.slice(from))
    return out
  }

  const FENCE = /^\s*(`{3,}|~{3,})/
  const HEADING = /^(#{1,6})\s+(.*)$/
  const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
  const QUOTE = /^\s*>\s?/
  const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/
  const startsBlock = line => [FENCE, HEADING, ITEM, QUOTE, RULE].some(one => one.test(line))

  const margin = line => /^\s*/.exec(line)[0].length

  const blocks = (lines, depth = 0) => {
    const out = []
    let i = 0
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
    while (i < lines.length) {
      const line = lines[i]
      const fence = FENCE.exec(line)?.[1]
      const heading = HEADING.exec(line)
      const item = ITEM.exec(line)
      if (!line.trim()) i++
      else if (fence) {
        i++
        const code = takeWhile(one => !(one.trim().startsWith(fence) && !one.trim().replaceAll(fence[0], '')))
        i++
        out.push(make('pre', [make('code', [code.join('\n')])]))
      } else if (heading) {
        i++
        // The panel's title is the page's h2.
        out.push(make(`h${Math.min(6, heading[1].length + 2)}`, inline(heading[2])))
      } else if (RULE.test(line)) {
        i++
        out.push(make('hr'))
      } else if (QUOTE.test(line) && depth < 5) {
        out.push(make('blockquote', blocks(takeWhile(one => QUOTE.test(one)).map(one => one.replace(QUOTE, '')), depth + 1)))
      } else if (item && depth < 5) {
        const indent = item[1].length
        const isOrdered = /\d/.test(item[2])
        const items = []
        for (;;) {
          const next = i < lines.length ? ITEM.exec(lines[i]) : null
          if (!next || next[1].length > indent + 1 || next[1].length < indent || /\d/.test(next[2]) !== isOrdered) break
          i++
          const inner = takeInside(indent)
          const strip = inner.reduce((least, one) => (one.trim() ? Math.min(least, margin(one)) : least), Infinity)
          items.push(make('li', [...inline(next[3]), ...blocks(inner.map(one => one.slice(strip)), depth + 1)]))
          // A blank line between two items does not end the list.
          const ahead = nextFilled()
          if (ahead < lines.length && ITEM.test(lines[ahead])) i = ahead
        }
        const list = make(isOrdered ? 'ol' : 'ul', items)
        if (isOrdered) list.start = parseInt(item[2], 10)
        out.push(list)
      } else {
        i++
        out.push(make('p', inline([line, ...takeWhile(one => one.trim() && !startsBlock(one))].join('\n'))))
      }
    }
    return out
  }

  return blocks(markdown.replace(/\r\n?/g, '\n').split('\n'))
}
