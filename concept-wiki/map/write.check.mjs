// Checks how an answer is let out on the page: node --test map/*.check.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { documentOf, htmlOf } from './check/dom.mjs'
import { paced, patch, sizeOf, writer } from './page/write.mjs'
import { renderBlocks } from './text.mjs'

const doc = documentOf()
const render = text => renderBlocks(text, doc, term => ({ press() {}, isNew: term !== 'Arc' }), () => undefined)
const drawn = text => render(text).map(one => htmlOf(one.el, true)).join('')

const ANSWER = [
  'A **mutex** is a lock around a value. One thread at a time may hold it, see [[Arc]] and [[Poisoning]].', '',
  '## In use', '', '```rust', "fn take<'a>(q: &'a Mutex<Vec<u8>>) -> Option<u8> {", '    // Lets go at the end.', '    q.lock().unwrap().pop()', '}', '```', '',
  '| Type | Waits |', '| --- | --: |', '| `Mutex<T>` | yes |', '| `AtomicU64` | no |', '',
  '1. **Short** work', '   - inside', '2. *No* two locks in two orders', '', '> It guards data.', '', `And so on, ${'word '.repeat(120).trim()}.`,
].join('\n')

/** Writes with a clock of its own: a frame every 16 ms, and what fades does so in time. */
function desk({ isStill = false, cost = 0 } = {}) {
  const body = doc.createElement('div')
  let clock = 0
  let frames = []
  let fading = []
  const d = { body, isDone: false, animated: [], changes: 0 }
  doc.createElement('i').constructor.prototype.animate = function (_, { duration }) {
    const motion = { ends: clock + duration }
    d.animated.push(this)
    fading.push(motion)
    return motion
  }
  d.writer = writer({
    body, render, isStill: () => isStill, now: () => clock, onDone: () => { d.isDone = true },
    frame: work => frames.push(work),
    change: work => {
      work()
      d.changes++
      clock += cost
    },
  })
  d.frame = () => {
    clock += 16
    for (const motion of fading) if (motion.ends <= clock) motion.onfinish?.()
    fading = fading.filter(motion => motion.ends > clock)
    for (const work of frames.splice(0)) work(clock)
  }
  d.run = ms => { for (let t = 0; t < ms; t += 16) d.frame() }
  d.now = () => clock
  return d
}

/** Has an answer come in as `sizes` of pieces, `gap` ms apart, and looks at every frame. */
function stream(d, { size = 28, gap = 90, look = () => undefined, text = ANSWER } = {}) {
  for (let at = size; ; at += size) {
    const isLast = at >= text.length
    d.writer.take(text.slice(0, at), isLast)
    for (let t = 0; t < gap; t += 16) {
      d.frame()
      look(text.slice(0, at))
    }
    if (isLast) break
  }
  for (let i = 0; i < 200 && !d.isDone; i++) {
    d.frame()
    look(text)
  }
}

test('an answer is let out evenly, never half a mark of it, and ends as it would be drawn anew', () => {
  const d = desk()
  const sizes = []
  stream(d, { look: () => {
    const text = d.body.textContent
    // Code and a table's bars are none.
    assert.ok(!/\*\*|\[\[|`|^#|\| ?-/m.test(text), text.slice(-60))
    sizes.push(sizeOf(d.body))
  } })
  assert.equal(d.isDone, true)
  const steps = sizes.map((size, i) => size - (sizes[i - 1] ?? 0))
  assert.ok(steps.every(step => step >= 0), 'nothing that was there goes away')
  const quiet = steps.map((_, i) => steps.slice(i, i + 25)).filter(some => some.length === 25 && some.every(step => !step))
  assert.equal(quiet.length, 0, 'never still for 400 ms')
  const uneven = steps.filter(step => step > 24).length
  assert.ok(uneven <= 4, `${uneven} frames with much at once: ${steps.filter(step => step > 24)}`)
  d.run(1000)
  assert.equal(htmlOf(d.body, true), `<div>${drawn(ANSWER)}</div>`)
  assert.equal(d.body.all('span').filter(one => one.className === 'fresh').length, 0)
})

test('it stays less than a second behind, however fast it comes, and ends soon after the last word', () => {
  for (const [size, gap] of [[8, 90], [28, 90], [120, 90], [200, 500], [400, 1000]]) {
    const d = desk()
    const arrived = []
    let most = 0
    let ended = 0
    stream(d, { size, gap, look: text => {
      arrived.push({ at: d.now(), size: sizeOf(documentWith(text)) })
      const shown = sizeOf(d.body)
      // How long ago what is shown by now was there.
      const since = arrived.find(one => one.size > shown)
      if (since) most = Math.max(most, d.now() - since.at)
      if (text === ANSWER) ended ||= d.now()
    } })
    assert.ok(most < 1100, `${size} every ${gap} ms: ${most} ms behind`)
    assert.ok(d.now() - ended < 1200, `${size} every ${gap} ms: over ${d.now() - ended} ms after the end`)
  }
})
const documentWith = text => {
  const el = doc.createElement('div')
  el.append(...render(text).map(one => one.el))
  return el
}

test('a finished block is never touched again', () => {
  const d = desk()
  const held = new Map()
  stream(d, { look: () => {
    const { kids } = d.body
    for (const [i, kid] of kids.entries()) {
      if (held.has(i)) assert.equal(held.get(i).kid, kid, `block ${i} is another`)
      // Two blocks later all of it is there, and has faded in.
      if (i < kids.length - 2 && !held.has(i) && !kid.all('span').some(one => one.className === 'fresh')) held.set(i, { kid, parts: [...kid.childNodes], html: htmlOf(kid, true) })
    }
    for (const { kid, parts, html } of held.values()) {
      assert.equal(htmlOf(kid, true), html)
      assert.ok(parts.every((part, i) => kid.childNodes[i] === part))
    }
  } })
  assert.ok(held.size >= 5, `${held.size}`)
})

test('what is new fades in, and what was there does not', () => {
  const d = desk()
  d.writer.take('one two three four five six seven eight nine ten.')
  d.run(200)
  const before = d.body.textContent
  assert.ok(before && before.length < 45, before)
  d.animated.length = 0
  d.run(100)
  const news = d.animated.map(one => one.textContent).join('')
  assert.ok(news && d.body.textContent === before + news, `${before}|${news}`)
})

test('a text that is no continuation takes the place of the last, and an old one is there at once', () => {
  const d = desk()
  stream(d, { text: 'First this.\n\nThen that.\n\nAnd more.' })
  const e = desk()
  e.writer.take('First this.\n\nThen th')
  e.run(1500)
  e.writer.take('Something else.', true)
  e.run(1500)
  assert.equal(htmlOf(e.body, true), '<div><p>Something else.</p></div>')
  // Come upon in the middle: what is there already is no news.
  const f = desk()
  f.writer.take(ANSWER.slice(0, 900))
  f.frame()
  assert.ok(sizeOf(f.body) > 550, `${sizeOf(f.body)}`)
})

test('with less motion, or the page out of sight, the text is there at once', () => {
  const d = desk({ isStill: true })
  d.writer.take(ANSWER.slice(0, 60))
  assert.match(d.body.textContent, /^A mutex is a lock around a value\. One thread/)
  assert.equal(d.animated.length, 0)
  d.writer.take(ANSWER, true)
  assert.equal(d.isDone, true)
  assert.equal(htmlOf(d.body, true), `<div>${drawn(ANSWER)}</div>`)
})

test('where drawing is slow it is done less often, and still keeps up', () => {
  const [d, slow] = [desk(), desk({ cost: 30 })]
  for (const one of [d, slow]) {
    stream(one)
    assert.equal(one.isDone, true)
    one.run(1000)
    assert.equal(one.body.textContent, documentWith(ANSWER).textContent)
  }
  assert.ok(slow.changes < d.changes / 2, `${slow.changes} of ${d.changes}`)
})

test('the pace changes by and by', () => {
  let rate = 36
  const rates = Array.from({ length: 30 }, () => (rate = paced(rate, 600, .016)))
  assert.ok(rates.every((one, i) => one > (rates[i - 1] ?? 36) && one - (rates[i - 1] ?? 36) < 80))
  assert.ok(rates.at(-1) > 550)
  assert.ok(paced(100, 0, 10) >= 36)
})

test('a saved turn is changed no more than it has to be', () => {
  const body = doc.createElement('div')
  const put = text => patch(body, render(text).map(one => one.el))
  put('one [[Arc]]\n\n- a\n- b')
  const [p, list] = body.kids
  const [text, term] = p.kids
  put('one [[Arc]]\n\n- a\n- b\n- c')
  assert.deepEqual([body.kids[0] === p, body.kids[1] === list, p.kids[0] === text, p.kids[1] === term, list.kids.length], [true, true, true, true, 3])
  put('two')
  assert.equal(htmlOf(body, true), '<div><p>two</p></div>')
})
