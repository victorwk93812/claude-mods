// Writes an answer on the page while it comes in. What has arrived is let out at a
// steady pace, and what is new fades in. Nothing that is there already is touched.
import { settled } from '../text.mjs'

const FADE_MS = 340
// Characters a second, at the least.
const SLOWEST = 36
// How far behind what has arrived the writing stays, in seconds.
const LAG = { least: .4, most: .85, last: .28 }

const isText = node => node.nodeType === 3 || node.className === 'fresh'

/** How many characters there are to read. A frame, such as the head over a piece of code, has none. */
export function sizeOf(node) {
  if (node.nodeType === 3) return node.data.length
  if (node.isFrame) return 0
  let size = 0
  for (const one of node.childNodes) size += sizeOf(one)
  return size
}

// What stays with the word before it when a line is broken.
const IN_WORD = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{M}\p{N}\uDC00-\uDFFF'’.,;:!?)]/u
const LONG_WORD = 16

/**
 * Takes away all that comes after the first `left` characters, and gives how many of
 * those are over. A word comes whole, or it would jump to the next line as it grows.
 */
export function cut(node, left) {
  if (node.nodeType === 3) {
    const { data } = node
    if (data.length <= left) return left - data.length
    let end = left
    while (end < data.length && end < left + LONG_WORD && IN_WORD.test(data[end])) end++
    node.data = data.slice(0, end)
    return 0
  }
  if (node.isFrame) return left
  for (const one of [...node.childNodes]) {
    // A table's row comes as a whole.
    if (left <= 0) one.remove()
    else if (one.nodeName === 'TR') left -= sizeOf(one)
    else left = cut(one, left)
  }
  return left
}

function fadeIn(node, onEnd) {
  const motion = node.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: 'ease-out' })
  if (motion && onEnd) motion.onfinish = onEnd
  return motion
}
/** Makes text that has faded in one with the text before it. */
function join(span) {
  if (!span.parentNode) return
  const before = span.previousSibling
  if (before?.nodeType === 3) {
    before.appendData(span.textContent)
    span.remove()
  } else span.replaceWith(...span.childNodes)
}
function addText(parent, after, text, isFading) {
  const doc = parent.ownerDocument
  if (!isFading) {
    if (after?.nodeType === 3) after.appendData(text)
    else parent.insertBefore(doc.createTextNode(text), after ? after.nextSibling : parent.firstChild)
    return
  }
  const span = doc.createElement('span')
  span.className = 'fresh'
  span.append(text)
  parent.insertBefore(span, after ? after.nextSibling : parent.firstChild)
  if (!fadeIn(span, () => join(span))) join(span)
}

/** Neighbours that are text count as one, however many pieces it came in. */
function runs(nodes) {
  const out = []
  for (const node of nodes) {
    if (!isText(node)) out.push(node)
    else if (Array.isArray(out.at(-1))) out.at(-1).push(node)
    else out.push([node])
  }
  return out
}
const textOf = run => run.map(node => node.textContent).join('')
const isSame = (a, b) =>
  !Array.isArray(a) && !Array.isArray(b) && a.nodeName === b.nodeName && a.term === b.term && a.href === b.href && a.checked === b.checked &&
  // A word of code may turn out to be of another kind when it is whole.
  (a.className === b.className || (a.nodeName === 'SPAN' && b.nodeName === 'SPAN'))

/**
 * Makes what `parent` holds, from the child `from` on, the same as `wanted`, with as
 * little change as can be: so a selection stays, and what is new alone fades in.
 */
export function patch(parent, wanted, isFading = false, from = 0) {
  const have = runs([...parent.childNodes].slice(from))
  const want = runs(wanted)
  let i = 0
  let isReplaced = false
  for (; i < have.length && i < want.length; i++) {
    const [a, b] = [have[i], want[i]]
    if (Array.isArray(a) && Array.isArray(b)) {
      const [old, text] = [textOf(a), textOf(b)]
      if (text === old) continue
      if (text.startsWith(old)) addText(parent, a.at(-1), text.slice(old.length), isFading)
      else {
        a[0].before(text)
        for (const node of a) node.remove()
        isReplaced = true
      }
    } else if (isSame(a, b)) {
      if (a.className !== b.className) a.className = b.className
      if (!a.isFrame) patch(a, [...b.childNodes], isFading)
    } else break
  }
  // What stands in the place of something that could be seen is there at once.
  isReplaced ||= i < have.length
  for (const node of have.slice(i).flat()) node.remove()
  for (const node of want.slice(i)) {
    if (Array.isArray(node)) addText(parent, parent.lastChild, textOf(node), isFading && !isReplaced)
    else {
      parent.append(node)
      if (isFading && !isReplaced) fadeIn(node)
    }
  }
}

/** The pace in characters a second, on its way from `rate` to what `wanted` asks for. */
export const paced = (rate, wanted, seconds) => rate + (Math.max(SLOWEST, wanted) - rate) * (1 - Math.exp(-seconds / .12))

/**
 * Writes into `body`. `render(text)` gives the blocks of a text as renderBlocks does,
 * `isStill()` says whether to leave out all motion, `change(work)` is what does each
 * change to the page, and `onDone` hears when the whole of it is there.
 */
export function writer({ body, render, isStill, change, onDone, frame, now }) {
  let text = ''
  let ready = ''
  let isWhole = false
  let isOver = false
  // Where in the text the block begins that is being written, and how many are done.
  let start = 0
  let done = 0
  // Of what follows `start`, the characters that are out.
  let shown = 0
  let rate = SLOWEST
  let wanted = 0
  let gap = .1
  let heard = 0
  let last = 0
  let rests = 0
  let asked = 0

  function next() {
    if (!asked) asked = frame(step)
  }

  function step() {
    asked = 0
    if (isOver) return
    const at = now()
    const seconds = Math.min(.1, (at - last) / 1000)
    const isAtOnce = isStill()
    // A long piece of code takes a while to draw: then not at every frame.
    if (!isAtOnce && at < rests) return next()
    last = at
    const parts = render(ready.slice(start))
    const places = parts.map(one => one.from)
    const sizes = parts.map(one => sizeOf(one.el))
    const total = sizes.reduce((sum, size) => sum + size, 0)
    if (wanted < 0) wanted = Math.max(0, total - shown) / (isWhole ? LAG.last : Math.max(LAG.least, Math.min(LAG.most, gap * 1.5)))
    rate = paced(rate, wanted, seconds)
    const before = Math.floor(shown)
    shown = isAtOnce ? total : Math.min(total, shown + rate * seconds)
    const isAll = shown >= total
    if (isAll || Math.floor(shown) !== before) {
      if (!isAll) {
        let left = Math.floor(shown)
        for (const [i, { el }] of parts.entries()) {
          if (left <= 0) parts.length = Math.min(parts.length, i)
          else left = cut(el, left)
        }
      }
      change(() => patch(body, parts.map(one => one.el), !isAtOnce, done))
      const base = start
      for (let i = 0; i < places.length - 1 && (isAll || shown >= sizes[i]); i++) {
        shown -= sizes[i]
        start = base + places[i + 1]
        done++
      }
      rests = at + Math.min(120, (now() - at) * 2)
    }
    if (!isAll) return next()
    if (!isWhole) return
    isOver = true
    onDone()
  }

  return {
    /** What has been written so far, from its beginning. The last time, `isLast` is true. */
    take(given, isLast = false) {
      if (isOver || (given === text && isLast === isWhole)) return
      const at = now()
      const isFirst = !text
      if (!isFirst) gap += (Math.min(1, (at - heard) / 1000) - gap) * .3
      heard = at
      const isMore = given.startsWith(text)
      text = given
      isWhole = isLast
      ready = isLast ? text : settled(text)
      if (!isMore && start) {
        start = done = 0
        shown = sizeOf(body)
      }
      // Already long when it is first seen: what is there is no news.
      if (isFirst && !isLast && text.length > 400) shown = Infinity
      wanted = -1
      if (!asked) last = Math.max(last, at - 16)
      if (isStill()) step()
      else next()
    },
    /** All of what there is, at once. */
    finish() {
      if (isOver) return
      shown = Infinity
      rests = 0
      step()
    },
    close() { isOver = true },
    text: () => text,
  }
}
