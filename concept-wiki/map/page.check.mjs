// Runs the page's script over a stand-in document: node --test map/*.check.mjs
// It shows what the page asks for and says, not how it looks.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { documentOf } from './check/dom.mjs'
import { page } from './page.mjs'

const [, script] = /<script nonce="__NONCE__">([\s\S]*?)<\/script>/g.exec(page.slice(page.indexOf('<div id="gate"')))
const KEY = 'k'.repeat(43)
const LINK = `#key=${KEY}`
const CODE = '0123456789abcdef'.repeat(2)
const ONCE = `#once=${CODE}`

const node = (id, more) => ({
  id, title: id, aliases: [], parent: '', related: [], summary: `about ${id}`, quote: '', open: [], isUnclear: false,
  visited: 0, questions: 0, lastQuestion: '', due: null, ...more,
})
const FIRST = 'first-place-0001'
const SECOND = 'second-place-002'
const graph = (more = {}) => ({ run: 'run-1', place: FIRST, project: 'first', nodes: [node('mutex'), node('sem', { aliases: ['Semaphore'], parent: 'mutex' })], ...more })

const listed = (more = {}) => ({ place: FIRST, name: 'first', where: '', isOnline: true, isHidden: false, canHide: true, seen: 5, counts: { concepts: 2, due: 0, unclear: 0 }, ...more })

const storageOf = store => ({
  getItem: name => store.get(name) ?? null, setItem: (name, value) => store.set(name, String(value)), removeItem: name => store.delete(name),
  key: i => [...store.keys()][i] ?? null, get length() { return store.size },
})
/** A reply that comes piece by piece, as `send` gives them, until `end`. */
function streamed(signal) {
  const waiting = []
  const pieces = []
  const give = piece => (waiting.length ? waiting.shift()(piece) : pieces.push(piece))
  signal?.addEventListener('abort', () => give(new Error('aborted')))
  return {
    send: value => give({ value: new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`) }),
    end: () => give({ done: true }),
    body: { getReader: () => ({ read: async () => {
      const piece = pieces.shift() ?? (await new Promise(resolve => waiting.push(resolve)))
      if (piece instanceof Error) throw piece
      return piece
    } }) },
  }
}

/**
 * The page, opened at `hash` in a browser that holds `key`. Nothing moves in it unless
 * `isMoving`, and then a frame comes with `p.frame()`.
 */
async function open({ hash = `#${FIRST}`, key = '', isPhone = false, isMoving = false, store = new Map(), tab = new Map() } = {}) {
  const document = documentOf(page)
  const ids = new Proxy({}, { get: (_, id) => document.getElementById(id) })
  Object.assign(ids.talk, { scrollHeight: 1000, clientHeight: 400 })
  const listeners = {}
  const timers = new Map()
  let timer = 0
  let clock = 1000
  let frames = []
  if (key) store.set('concepts-key', key)
  const history = { entries: [hash], replaceState: (_, __, path) => { assert.match(path, /^(\/|#[\w-]{16})$/); history.entries[history.entries.length - 1] = path === '/' ? '' : path } }
  const location = {
    pathname: '/',
    get hash() { return history.entries.at(-1) },
    set hash(value) {
      const next = value && `#${String(value).replace(/^#/, '')}`
      if (next === location.hash) return
      history.entries.push(next)
      queueMicrotask(() => listeners.hashchange())
    },
  }
  const calls = []
  const p = { ids, store, tab, timers, history, location, document, calls, key: KEY, data: graph(), other: graph({ run: 'run-2', place: SECOND, project: 'second' }), list: [listed()], chat: { version: 'v1', turns: [], state: '', reason: '', partial: '' }, answers: {}, codes: [CODE], isGone: false, lines: null }
  const fetch = async (path, { method, headers, body, signal }) => {
    calls.push({ path, method, headers, body: body && JSON.parse(body) })
    if (p.isGone) throw new TypeError('no server')
    const reply = (status, value) => ({ status, ok: status < 300, text: async () => (typeof value === 'string' ? value : JSON.stringify(value)), json: async () => structuredClone(value) })
    if (path === '/once') {
      await p.hold
      if (p.down) return reply(p.down, 'Bad gateway')
      const at = p.codes.indexOf(headers['x-concepts-once'])
      return at < 0 ? reply(401, 'no such code') : reply(200, (p.codes.splice(at, 1), p.key))
    }
    if (headers['x-concepts-token'] !== p.key) return reply(401, 'not signed in')
    if (path === '/projects') return reply(200, { projects: p.list })
    const [, route, place] = /^(\/\w+)\?place=([^&]*)/.exec(path)
    const data = [p.data, p.other].find(one => one.place === place)
    if (!data) return reply(404, 'not listed')
    if (route === '/data') return reply(200, data)
    if (route === '/chat') return reply(200, { run: data.run, ...p.chat, ...(path.endsWith(`have=${p.chat.version}`) && { turns: null }) })
    if (route === '/hide') return reply(204, '')
    if (route === '/stream') {
      // A hub that can't, or a proxy that won't: then the page asks now and then.
      if (!p.lines) return reply(404, 'nothing here')
      const line = streamed(signal)
      p.lines.push(line)
      return { status: 200, ok: true, body: line.body }
    }
    if (!data.run) return reply(409, 'offline')
    if (headers['x-concepts-run'] !== data.run) return reply(412, 'Another session answers here now.')
    return reply(...(p.answers[route] ?? [202, '']))
  }
  const names = {
    document, location, history, fetch, innerWidth: 800, innerHeight: 600,
    requestAnimationFrame: work => isMoving && frames.push(work),
    performance: { now: () => clock },
    matchMedia: query => ({ matches: query.includes('reduced-motion') ? !isMoving : isPhone && !query.includes('dark'), addEventListener() {} }),
    getComputedStyle: () => ({ backgroundColor: 'white' }), navigator: { platform: 'Linux' },
    localStorage: storageOf(store), sessionStorage: storageOf(tab),
    addEventListener: (name, fn) => { listeners[name] = fn },
    setTimeout: (fn, ms) => { timers.set(++timer, { fn, ms }); return timer },
    clearTimeout: id => timers.delete(id),
    setInterval: fn => { p.look = async () => { fn(); await sleep(5) } },
  }
  new Function(...Object.keys(names), script)(...Object.values(names))
  p.settle = () => sleep(5)
  p.frame = (ms = 16) => {
    clock += ms
    for (const work of frames.splice(0)) work(clock)
  }
  p.terms = () => ids.turns.all('button').filter(one => one.classList.contains('term'))
  p.press = (id, key, more) => {
    const e = { key, target: ids[id], preventDefault() { e.isStopped = true }, ...more }
    ids[id].on.keydown?.(e)
    if (!e.isStopped) listeners.keydown(e)
    return e
  }
  p.type = text => {
    ids.question.value = text
    ids.question.on.input()
  }
  /** Lets the chat's next look come round. */
  p.poll = async () => {
    // Leaving out the one that watches whether an open line has gone quiet.
    const [id, { fn, ms }] = [...timers].filter(([, one]) => one.ms !== 20_000).at(-1)
    timers.delete(id)
    fn()
    await p.settle()
    return ms
  }
  p.go = async to => { location.hash = to; await p.settle() }
  p.read = (id, place = FIRST) => p.go(`${place}/${id}`)
  p.back = async () => {
    history.entries.pop()
    listeners.hashchange()
    await p.settle()
  }
  p.rows = () => ids.projects.kids.map(row => row.kids[0].kids.map(one => one.textContent))
  p.ask = async question => {
    ids.question.value = question
    ids.ask.on.submit({ preventDefault() {} })
    await p.settle()
  }
  p.sent = route => calls.filter(one => one.path.split('?')[0] === route)
  p.pointer = (name, id, x, y, target) => ids.map.on[`pointer${name}`]({ pointerId: id, clientX: x, clientY: y, target })
  await p.settle()
  return p
}
const turn = (role, text) => ({ role, kind: 'chat', text })

test('the key goes from the link to the browser, and out of the address at once', async () => {
  const p = await open({ hash: LINK })
  assert.equal(p.ids.list.hidden, false)
  assert.deepEqual(p.history.entries, [''])
  assert.equal(p.store.get('concepts-key'), KEY)
  assert.equal(p.calls[0].headers['x-concepts-token'], KEY)
  assert.ok(!p.calls.some(one => one.path.includes(KEY)))
  assert.equal(p.rows()[0][0], 'first')
  assert.equal(p.ids.gate.hidden, true)
})

const gateOf = p => ['gate', 'unsigned', 'spent'].filter(id => !p.ids[id].hidden)

test('a link that works once signs in with one request, and is out of the address at once', async () => {
  const p = await open({ hash: ONCE })
  assert.deepEqual(p.calls.map(one => [one.method, one.path]), [['POST', '/once'], ['GET', '/projects']])
  assert.deepEqual(p.calls[0].headers, { 'x-concepts-once': CODE })
  assert.deepEqual(p.history.entries, [''])
  assert.equal(p.store.get('concepts-key'), KEY)
  assert.deepEqual([p.rows()[0][0], p.ids.gate.hidden], ['first', true])
  // Opened again it is not even looked at, as this browser is signed in.
  p.codes = [CODE]
  await p.go(ONCE)
  await p.look()
  assert.deepEqual([p.sent('/once').length, p.codes.length, p.store.get('concepts-key'), p.ids.gate.hidden], [1, 1, KEY, true])
  assert.ok(!p.history.entries.includes(ONCE))
})

test('a code that no longer counts says so at the gate, and signs nobody out', async () => {
  for (const hash of [`#once=${'f'.repeat(32)}`, '#once=', '#once=0123', `${ONCE}%0A`]) {
    const p = await open({ hash })
    assert.deepEqual(gateOf(p), ['gate', 'spent'], hash)
    assert.deepEqual([p.history.entries, p.store.has('concepts-key')], [[''], false])
    // Said for as long as there is no key, and not asked again.
    const { length } = p.calls
    await p.look()
    assert.deepEqual([gateOf(p), p.calls.length], [['gate', 'spent'], length])
    await p.go(ONCE)
    assert.deepEqual([p.ids.gate.hidden, p.store.get('concepts-key')], [true, KEY])

    const q = await open({ hash, key: KEY })
    await q.look()
    assert.deepEqual([q.sent('/once').length, q.store.get('concepts-key'), q.ids.gate.hidden, q.rows()[0][0]], [0, KEY, true, 'first'])
    // Signed out later on, it is not the link's doing.
    q.key = 'n'.repeat(43)
    await q.look()
    assert.deepEqual(gateOf(q), ['gate', 'unsigned'])
  }
})

test('a browser whose key is no longer good uses the code, whatever it was showing', async () => {
  const p = await open({ hash: ONCE, key: 'o'.repeat(43) })
  assert.deepEqual(p.calls.map(one => one.path), ['/projects', '/once', '/projects'])
  assert.deepEqual([p.store.get('concepts-key'), p.ids.gate.hidden, p.rows()[0][0]], [KEY, true, 'first'])
})

test('a code is sent once however often the page looks, and kept while nobody hears it', async () => {
  let go
  const p = await open()
  p.hold = new Promise(resolve => { go = resolve })
  await p.go(ONCE)
  await p.look()
  await p.look()
  assert.equal(p.sent('/once').length, 1)
  go()
  await p.settle()
  assert.deepEqual([p.sent('/once').length, p.ids.gate.hidden, p.store.get('concepts-key')], [1, true, KEY])

  const q = await open()
  q.isGone = true
  await q.go(ONCE)
  assert.deepEqual(gateOf(q), ['gate', 'unsigned'])
  q.isGone = false
  q.down = 502
  await q.look()
  assert.deepEqual([gateOf(q), q.codes.length], [['gate', 'unsigned'], 1])
  q.down = 0
  await q.look()
  assert.deepEqual([q.ids.gate.hidden, q.store.get('concepts-key')], [true, KEY])
})

test('without a key the page asks for nothing and says how to get one', async () => {
  const p = await open()
  assert.equal(p.calls.length, 0)
  assert.equal(p.ids.gate.hidden, false)
  // The link opened in the same tab signs it in.
  await p.go(LINK)
  assert.ok(!p.history.entries.includes(LINK))
  assert.equal(p.ids.gate.hidden, true)
})

test('a key that stops working is forgotten, with all that was shown', async () => {
  const p = await open({ key: KEY })
  await p.read('mutex')
  p.key = 'n'.repeat(43)
  await p.look()
  assert.equal(p.store.has('concepts-key'), false)
  assert.equal(p.ids.gate.hidden, false)
  assert.equal(p.ids.chat.hidden, true)
  assert.equal(p.ids.nodes.kids.length, 0)
  assert.equal(p.ids.project.textContent, '')
  assert.deepEqual([p.location.hash, p.rows()], ['', []])
  // Another tab has signed in again.
  p.store.set('concepts-key', p.key)
  await p.look()
  assert.equal(p.ids.gate.hidden, true)
})

test('a question is asked, its answer shown as it is written, then as it was saved', async () => {
  const p = await open({ key: KEY })
  await p.read('mutex')
  p.chat = { version: 'v2', turns: [turn('user', 'why?')], state: 'asked', reason: '', partial: '' }
  await p.ask(' why? ')
  assert.deepEqual(p.sent('/ask').map(one => [one.path, one.body]), [[`/ask?place=${FIRST}`, { id: 'mutex', question: 'why?' }]])
  assert.equal(p.ids.question.value, '')
  assert.match(p.ids.state.textContent, /Sending/)
  p.chat = { ...p.chat, state: 'answering', partial: 'It is a **lock**, see [[Semap' }
  assert.equal(await p.poll(), 500)
  assert.equal(p.ids.turns.lastChild.querySelector('.text').textContent, 'It is a lock, see ')
  p.chat = { version: 'v3', turns: [...p.chat.turns, turn('assistant', 'See [[Semaphore]] and [[Nope]].')], state: 'saved', reason: '', partial: '' }
  await p.poll()
  assert.equal(p.ids.turns.kids.length, 2)
  assert.deepEqual(p.terms().map(one => [one.textContent, one.className]), [['Semaphore', 'term'], ['Nope', 'term is-new']])
  assert.equal(p.ids.state.textContent, '')
})

test('the reader is moved along only from the end', async () => {
  const p = await open({ key: KEY })
  await p.read('mutex')
  const { talk } = p.ids
  talk.scrollTop = 100
  p.chat = { ...p.chat, state: 'answering', partial: 'one' }
  await p.poll()
  assert.equal(talk.scrollTop, 100)
  talk.scrollTop = 590
  p.chat = { ...p.chat, partial: 'one two' }
  await p.poll()
  assert.equal(talk.scrollTop, 1000)
})

test('a failure is said, and a question that got nowhere is given back', async () => {
  const p = await open({ key: KEY })
  await p.read('mutex')
  p.chat = { ...p.chat, state: 'failed', reason: 'nobody' }
  await p.ask('lost?')
  assert.equal(p.ids.state.textContent, 'No answer: nobody')
  assert.equal(p.ids.question.value, 'lost?')
  p.answers['/ask'] = [429, 'Too many.']
  await p.ask('lost?')
  assert.equal(p.ids.state.textContent, 'Too many.')
  assert.equal(p.ids.question.value, 'lost?')
  p.isGone = true
  await p.ask('lost?')
  assert.match(p.ids.state.textContent, /Nothing answers/)
})

test('what is typed for one project never goes to another', async () => {
  const p = await open({ key: KEY })
  await p.read('mutex')
  p.ids.question.value = 'about the first'
  p.ids.add.on.click()
  p.ids.makeTitle.value = 'For the first'
  // The other project has a concept of the same name.
  await p.read('mutex', SECOND)
  assert.equal(p.ids.project.textContent, 'second')
  assert.equal(p.ids.chat.hidden, false)
  assert.equal(p.ids.question.value, '')
  assert.equal(p.ids.makeTitle.value, '')
  assert.equal(p.ids.new.open, false)
  await p.ask('about the second')
  assert.deepEqual(p.sent('/ask').map(one => [one.path, one.headers['x-concepts-run']]), [[`/ask?place=${SECOND}`, 'run-2']])

  // One that is on its way while the page moves on says nothing where it doesn't belong.
  p.answers['/ask'] = [429, 'Too many.']
  p.ids.question.value = 'late'
  p.ids.ask.on.submit({ preventDefault() {} })
  await p.read('mutex')
  p.ids.question.value = 'half a quest'
  await p.settle()
  assert.equal(p.ids.question.value, 'half a quest')
  assert.equal(p.ids.state.textContent, '')
  assert.equal(p.ids.send.disabled, false)
})

test('a question for a session that has gone is refused, and goes to no other by itself', async () => {
  const p = await open({ key: KEY })
  await p.read('mutex')
  p.data = graph({ run: 'run-9' })
  await p.ask('for the one before')
  assert.equal(p.sent('/ask').length, 1)
  assert.equal(p.sent('/ask')[0].headers['x-concepts-run'], 'run-1')
  assert.match(p.ids.state.textContent, /Another session/)
  assert.equal(p.ids.question.value, 'for the one before')
})

test('another session of the same project keeps the chat and what is typed', async () => {
  const p = await open({ key: KEY })
  await p.read('mutex')
  p.data = graph({ run: 'run-2' })
  p.ids.question.value = 'half a quest'
  await p.look()
  assert.equal(p.ids.chat.hidden, false)
  assert.equal(p.ids.question.value, 'half a quest')
  // A concept that is no longer there closes its chat.
  p.data = graph({ run: 'run-2', nodes: [node('sem')] })
  await p.look()
  assert.equal(p.ids.chat.hidden, true)
})

test('a new term, and a title, are made and then opened', async () => {
  const p = await open({ key: KEY })
  p.chat = { ...p.chat, turns: [turn('assistant', '[[Dead lock]]')] }
  await p.read('mutex')
  p.answers['/new'] = [200, { id: 'dead-lock' }]
  p.data = graph({ nodes: [...p.data.nodes, node('dead-lock')] })
  const [term] = p.terms()
  term.on.click()
  term.on.click()
  await p.settle()
  assert.deepEqual(p.sent('/new').map(one => one.body), [{ title: 'Dead lock', parent: 'mutex' }])
  assert.equal(p.location.hash, `#${FIRST}/dead-lock`)
  assert.equal(p.ids.title.textContent, 'dead-lock')

  const make = async (title, question = '') => {
    p.ids.add.on.click()
    p.ids.makeTitle.value = title
    p.ids.makeQuestion.value = question
    p.ids.make.on.submit({ preventDefault() {} })
    await p.settle()
  }
  await make('Semaphore')
  assert.equal(p.location.hash, `#${FIRST}/sem`)
  assert.equal(p.sent('/new').length, 1)
  p.answers['/new'] = [503, 'no room']
  await make('Semaphore', 'why?')
  assert.deepEqual(p.sent('/new')[1].body, { title: 'Semaphore', quote: '', question: 'why?' })
  assert.equal(p.ids.newState.textContent, 'no room')
  assert.equal(p.ids.new.open, true)
})

test('a tap opens a concept; a drag, a pinch or a cancelled touch does not', async () => {
  const p = await open({ key: KEY })
  const target = p.ids.nodes.kids[0]
  p.pointer('down', 1, 10, 10, target)
  p.pointer('move', 1, 60, 10, target)
  p.pointer('up', 1, 60, 10, target)
  p.pointer('down', 1, 10, 10, target)
  p.pointer('cancel', 1, 10, 10, target)
  p.pointer('down', 1, 10, 10, target)
  p.pointer('down', 2, 90, 10, target)
  p.pointer('up', 2, 90, 10, target)
  p.pointer('up', 1, 10, 10, target)
  await p.settle()
  assert.equal(p.location.hash, `#${FIRST}`)
  p.pointer('down', 1, 10, 10, target)
  p.pointer('move', 1, 12, 11, target)
  p.pointer('up', 1, 12, 11, target)
  await p.settle()
  assert.equal(p.location.hash, `#${FIRST}/mutex`)
})

test('two fingers zoom about the point between them, and nothing jumps', async () => {
  const p = await open({ key: KEY })
  const view = () => p.ids.world.attrs.transform.match(/-?[\d.]+/g).map(Number)
  p.pointer('down', 1, 300, 300)
  p.pointer('down', 2, 500, 300)
  p.pointer('move', 1, 300, 300)
  assert.deepEqual(view(), [400, 300, 1])
  p.pointer('move', 1, 200, 300)
  p.pointer('move', 2, 600, 300)
  const [x, y, k] = view()
  assert.ok(Math.abs(k - 2) < 1e-9 && Math.abs(x - 400) < 1e-6 && Math.abs(y - 300) < 1e-6, `${x} ${y} ${k}`)
  // One finger lifted, the other goes on from where it is.
  p.pointer('up', 2, 600, 300)
  p.pointer('move', 1, 210, 305)
  const after = view()
  assert.ok(Math.abs(after[0] - x - 10) < 1e-6 && Math.abs(after[1] - y - 5) < 1e-6)
  p.pointer('up', 1, 210, 305)
})

test("a finger leaves no hover card, and a mouse's goes when it presses", async () => {
  const p = await open({ key: KEY })
  p.ids.card.hidden = true
  const target = p.ids.nodes.kids[0]
  target.on.pointerenter({ pointerType: 'touch' })
  target.on.focus()
  assert.equal(p.ids.card.hidden, true)
  target.on.pointerenter({ pointerType: 'mouse' })
  assert.equal(p.ids.card.hidden, false)
  p.pointer('down', 1, 10, 10, target)
  assert.equal(p.ids.card.hidden, true)
})

test('the page opens on the list, and says of each project how it is', async () => {
  const p = await open({ hash: '', key: KEY })
  p.list = [
    listed({ counts: { concepts: 1, due: 1, unclear: 2 } }),
    listed({ place: SECOND, name: 'app', where: 'a/app', isOnline: false, seen: 0 }),
    listed({ place: 'x'.repeat(16), name: '<b>app</b>', where: 'b/<b>app</b>', isOnline: false, seen: 1e12, counts: null }),
  ]
  await p.look()
  assert.deepEqual([p.ids.list.hidden, p.ids.top.hidden, p.ids.none.textContent], [false, true, ''])
  const [one, two, three] = p.rows()
  assert.deepEqual(one, ['first', '● Online', '1 concept · 1 due for review · 2 still unclear'])
  assert.deepEqual(two, ['app', 'a/app', '○ Offline', '2 concepts'])
  assert.deepEqual([three[0], three[1], three[3]], ['<b>app</b>', 'b/<b>app</b>', "Its concepts can't be read just now"])
  assert.match(three[2], /^○ Offline, last seen .*2001/)
  assert.ok(p.ids.projects.all('b').length === 0)
  // Nothing is drawn anew while it reads the same, so the focus stays.
  const row = p.ids.projects.kids[0]
  p.list = p.list.map(one => (one.isOnline ? { ...one, seen: 99 } : one))
  await p.look()
  assert.equal(p.ids.projects.kids[0], row)
  row.kids[0].focus()
  p.list = p.list.map(one => ({ ...one, isOnline: false }))
  await p.look()
  assert.notEqual(p.ids.projects.kids[0], row)
  assert.equal(p.document.activeElement, p.ids.projects.kids[0].kids[0])
})

test('an empty list says how to get the first concept', async () => {
  const p = await open({ hash: '', key: KEY })
  p.list = []
  await p.look()
  assert.match(p.ids.none.textContent, /No projects yet.*\/concepts map.*New concept/)
  assert.equal(p.ids.more.hidden, true)
})

test('a project opens from the list, and the way back is ‹ Projects or the browser itself', async () => {
  const p = await open({ hash: '', key: KEY })
  p.ids.projects.kids[0].kids[0].on.click()
  await p.settle()
  assert.deepEqual([p.location.hash, p.ids.list.hidden, p.ids.top.hidden, p.document.title], [`#${FIRST}`, true, false, 'first · concepts'])
  assert.equal(p.document.activeElement, p.ids.home)
  assert.equal(p.ids.status.textContent, '● Online')
  p.pointer('down', 1, 10, 10, p.ids.nodes.kids[0])
  p.pointer('up', 1, 10, 10, p.ids.nodes.kids[0])
  await p.settle()
  assert.equal(p.ids.title.textContent, 'mutex')
  await p.back()
  assert.deepEqual([p.location.hash, p.ids.chat.hidden, p.ids.list.hidden], [`#${FIRST}`, true, true])
  await p.back()
  assert.deepEqual([p.location.hash, p.ids.list.hidden, p.ids.nodes.kids.length, p.document.title], ['', false, 0, 'Concept map'])
  assert.equal(p.document.activeElement, p.ids.projects.kids[0].kids[0])
  await p.go(FIRST)
  p.ids.home.on.click()
  await p.settle()
  assert.equal(p.ids.list.hidden, false)
})

test('a bookmark of a concept opens it; one of what is not listed leads to the list, and says so', async () => {
  const p = await open({ hash: `#${SECOND}/sem`, key: KEY })
  assert.deepEqual([p.ids.project.textContent, p.ids.title.textContent], ['second', 'sem'])
  for (const hash of ['#nowhere-to-be-ab', '#nowhere-to-be-ab/mutex']) {
    const q = await open({ hash, key: KEY })
    assert.deepEqual([q.location.hash, q.ids.list.hidden], ['', false])
    assert.match(q.ids.said.textContent, /isn't listed/)
  }
  // From before there were projects, or no address at all.
  for (const hash of ['#mutex', '#../../x', `#${FIRST}x`, `#${FIRST}?a=b`]) assert.equal((await open({ hash, key: KEY })).ids.list.hidden, false, hash)
  assert.equal((await open({ hash: `#${FIRST}/%`, key: KEY })).ids.chat.hidden, true)
})

test('a project that goes offline while it is open can be read, and nothing asked in it', async () => {
  const p = await open({ key: KEY })
  p.chat = { ...p.chat, turns: [turn('assistant', '[[Semaphore]] and [[Nope]]')] }
  await p.read('mutex')
  p.ids.question.value = 'half a quest'
  assert.deepEqual([p.ids.offline.hidden, p.ids.question.disabled, p.ids.add.disabled], [true, false, false])
  p.data = graph({ run: '' })
  // The chat, looked at more often, finds out too.
  await p.poll()
  for (const id of ['question', 'send', 'add', 'create', 'terminal']) assert.equal(p.ids[id].disabled, true, id)
  assert.equal(p.ids.offline.hidden, false)
  assert.match(p.ids.status.textContent, /○ Offline/)
  await p.look()
  assert.match(p.ids.said.textContent, /Open Claude Code in this project to ask/)
  assert.equal(p.ids.chat.hidden, false)
  assert.deepEqual(p.terms().map(one => one.textContent), ['Semaphore'])
  p.ids.ask.on.submit({ preventDefault() {} })
  await p.settle()
  assert.equal(p.sent('/ask').length, 0)
  p.data = graph({ run: 'run-3' })
  await p.look()
  assert.deepEqual([p.ids.question.disabled, p.ids.question.value, p.ids.offline.hidden, p.ids.send.disabled], [false, 'half a quest', true, false])
  assert.deepEqual(p.terms().map(one => one.textContent), ['Semaphore', 'Nope'])
})

test('an empty project can get its first concept, and one whose session ends leads back to the list', async () => {
  const p = await open({ hash: '', key: KEY })
  p.data = graph({ nodes: [] })
  p.list = [listed({ canHide: false, counts: { concepts: 0, due: 0, unclear: 0 } })]
  await p.look()
  assert.deepEqual(p.rows()[0], ['first', '● Online', 'No concepts yet'])
  assert.equal(p.ids.projects.kids[0].kids.length, 1)
  await p.go(FIRST)
  assert.match(p.ids.said.textContent, /^No concepts yet.*press New concept/)
  assert.equal(p.ids.add.disabled, false)
  p.answers['/new'] = [200, { id: 'mutex' }]
  p.ids.add.on.click()
  p.ids.makeTitle.value = 'mutex'
  p.data = graph()
  p.ids.make.on.submit({ preventDefault() {} })
  await p.settle()
  assert.deepEqual([p.location.hash, p.ids.title.textContent], [`#${FIRST}/mutex`, 'mutex'])

  const q = await open({ key: KEY })
  q.data = graph({ nodes: [] })
  await q.look()
  q.ids.add.on.click()
  // Missing for a moment only, as when another session takes over: nothing is lost.
  const { data } = q
  q.ids.makeTitle.value = 'Half a ti'
  q.data = {}
  await q.look()
  q.data = data
  await q.poll()
  assert.deepEqual([q.location.hash, q.ids.new.open, q.ids.makeTitle.value], [`#${FIRST}`, true, 'Half a ti'])
  q.data = {}
  q.list = []
  await q.look()
  await q.look()
  assert.equal(q.location.hash, `#${FIRST}`)
  assert.equal(await q.poll(), 1500)
  assert.deepEqual([q.location.hash, q.ids.list.hidden, q.ids.top.hidden, q.ids.new.open], ['', false, true, false])
  assert.match(q.ids.said.textContent, /^first is no longer listed\. Its session closed/)
})

test('a project is hidden from the list and brought back', async () => {
  const p = await open({ hash: '', key: KEY })
  const press = async button => {
    button.on.click()
    await p.settle()
  }
  const [, hide] = p.ids.projects.kids[0].kids
  assert.equal(hide.attrs['aria-label'], 'Hide first')
  hide.focus()
  p.list = [listed({ isHidden: true })]
  await press(hide)
  assert.deepEqual(p.sent('/hide').map(one => [one.path, one.body]), [[`/hide?place=${FIRST}`, { isHidden: true }]])
  assert.deepEqual([p.rows(), p.ids.none.textContent, p.ids.more.textContent], [[], 'All your projects are hidden.', 'Show 1 hidden project'])
  assert.match(p.ids.said.textContent, /not deleted/)
  assert.equal(p.document.activeElement, p.ids.listTitle)
  await press(p.ids.more)
  assert.equal(p.ids.more.attrs['aria-expanded'], 'true')
  assert.match(p.rows()[0].at(-1), /hidden$/)
  await press(p.ids.projects.kids[0].kids[1])
  assert.deepEqual(p.sent('/hide')[1].body, { isHidden: false })
})

test('an answer is heard over an open line, let out bit by bit, and is the same piece of the page when it is saved', async () => {
  const p = await open({ key: KEY, isMoving: true })
  p.lines = []
  await p.read('mutex')
  // The line is open only while an answer is being written.
  assert.equal(p.lines.length, 0)
  p.chat = { version: 'v2', turns: [turn('user', 'why?')], state: 'asked', reason: '', partial: '' }
  await p.ask('why?')
  assert.equal(p.lines.length, 1)
  assert.equal(p.sent('/stream')[0].headers['x-concepts-token'], KEY)
  assert.ok(!p.sent('/stream')[0].path.includes(KEY))
  const live = p.ids.turns.lastChild
  assert.match(live.textContent, /Sending/)
  const [line] = p.lines
  line.send({ state: 'answering', at: 0, add: '' })
  await p.settle()
  assert.match(live.textContent, /Thinking/)
  // While the line is up the page asks seldom.
  assert.equal([...p.timers].filter(([, one]) => one.ms === 500).length, 0)

  const whole = 'It is a **lock** around a value, see [[Semaphore]].\n\n```rust\nlet guard = lock.lock();\n```\n\nThat is all.'
  const body = live.querySelector('.text')
  const seen = []
  for (let at = 0; at < whole.length; at += 9) {
    line.send({ state: 'answering', at, add: whole.slice(at, at + 9) })
    await p.settle()
    for (let i = 0; i < 6; i++) {
      p.frame()
      seen.push(body.textContent)
    }
  }
  const steps = seen.map((text, i) => text.length - (seen[i - 1] ?? '').length)
  assert.ok(Math.max(...steps) < 25 && steps.filter(Boolean).length > 12, steps.join(' '))
  assert.ok(!seen.some(text => /[*`[\]]/.test(text)), seen.find(text => /[*`[\]]/.test(text)))
  const [first] = body.kids
  p.chat = { version: 'v3', turns: [turn('user', 'why?'), turn('assistant', whole)], state: 'saved', reason: '', partial: '' }
  line.send({ state: 'saved', at: 0, add: '' })
  line.end()
  await p.settle()
  for (let i = 0; i < 90; i++) p.frame()
  assert.equal(p.ids.turns.lastChild, live)
  assert.equal(body.kids[0], first)
  assert.deepEqual([p.ids.turns.kids.length, live.classList.contains('is-live')], [2, false])
  assert.match(body.textContent, /^It is a lock around a value, see Semaphore\.RustCopylet guard = lock\.lock\(\);That is all\.$/)
  assert.equal(p.sent('/stream').length, 1)
})

test('when the open line breaks, asking now and then takes over', async () => {
  const p = await open({ key: KEY })
  p.lines = []
  await p.read('mutex')
  p.chat = { version: 'v2', turns: [turn('user', 'why?')], state: 'answering', reason: '', partial: 'It is' }
  await p.ask('why?')
  for (let i = 0; i < 6; i++) {
    p.lines.at(-1).send({ state: 'answering', at: 0, add: 'It is' })
    await p.settle()
    p.lines.at(-1).end()
    await p.settle()
  }
  // Tried again, but not for ever.
  assert.equal(p.lines.length, 3)
  p.chat = { ...p.chat, partial: 'It is a lock.' }
  assert.equal(await p.poll(), 500)
  assert.equal(p.ids.turns.lastChild.querySelector('.text').textContent, 'It is a lock.')
  // Leaving the concept leaves the line.
  p.lines = []
  await p.read('sem')
  await p.go(FIRST)
  assert.equal(p.ids.chat.hidden, true)
})

test('what a session cannot do is not offered: one of 0.4.0 says nothing of it', async () => {
  const p = await open({ key: KEY })
  p.chat = { ...p.chat, state: 'answering', partial: 'It' }
  await p.read('mutex')
  assert.deepEqual([p.ids.stop.hidden, p.ids.unclear.hidden, p.ids.send.hidden, p.ids.send.disabled], [true, true, false, true])
  p.data = graph({ can: ['stop', 'unclear'] })
  p.chat = { ...p.chat, can: ['stop', 'unclear'] }
  await p.look()
  assert.deepEqual([p.ids.stop.hidden, p.ids.unclear.hidden, p.ids.send.hidden], [false, false, true])
  assert.equal(p.ids.remove.hidden, true)
  p.ids.stop.on.click()
  p.ids.unclear.on.click()
  await p.settle()
  assert.deepEqual(p.sent('/stop').map(one => [one.path, one.method, one.headers['x-concepts-run']]), [[`/stop?place=${FIRST}&id=mutex`, 'POST', 'run-1']])
  assert.deepEqual(p.sent('/unclear').map(one => [one.path, one.body]), [[`/unclear?place=${FIRST}&id=mutex`, { isUnclear: true }]])
  assert.equal(p.ids.unclear.attrs['aria-pressed'], 'true')
  p.data = graph({ run: '', nodes: [node('mutex', { isUnclear: true })] })
  p.chat = { ...p.chat, can: [], state: '' }
  await p.look()
  assert.deepEqual([p.ids.stop.hidden, p.ids.unclear.hidden], [true, true])
  assert.match(p.ids.counts.textContent, /^Still unclear/)
})

const CAN = ['stop', 'unclear', 'remove']
const without = id => graph({ can: CAN, nodes: graph().nodes.filter(one => one.id !== id) })
/** A page open on a concept that it can delete. */
async function deleting() {
  const p = await open({ key: KEY })
  p.data = graph({ can: CAN })
  p.data.nodes[0].questions = 2
  p.chat = { ...p.chat, can: CAN }
  await p.look()
  await p.read('mutex')
  p.answers['/remove'] = [200, { stamp: 1234 }]
  return p
}

test('Delete asks once, and Undo puts the concept back and opens it', async () => {
  const p = await deleting()
  assert.equal(p.ids.remove.hidden, false)
  p.ids.remove.on.click()
  assert.deepEqual([p.ids.sure.open, p.document.activeElement, p.sent('/remove').length], [true, p.ids.keepIt, 0])
  assert.equal(p.ids.sureTitle.textContent, 'Delete mutex?')
  assert.equal(p.ids.sureText.textContent, 'Its 2 questions and their answers go with it. The concept under it stays.')
  // Neither Esc nor the finder gets to the page beneath.
  p.press('keepIt', 'Escape')
  p.press('keepIt', '/')
  assert.deepEqual([p.location.hash, !!p.ids.finder.open], [`#${FIRST}/mutex`, false])
  p.ids.keepIt.on.click()
  assert.deepEqual([p.ids.sure.open, p.ids.chat.hidden], [false, false])

  p.ids.remove.on.click()
  p.ids.removeIt.on.click()
  p.ids.removeIt.on.click()
  p.data = without('mutex')
  await p.settle()
  assert.deepEqual(p.sent('/remove').map(one => [one.path, one.method, one.headers['x-concepts-run']]), [[`/remove?place=${FIRST}&id=mutex`, 'POST', 'run-1']])
  assert.deepEqual([p.ids.sure.open, p.ids.chat.hidden, p.location.hash, p.ids.removed.hidden, p.ids.removedText.textContent], [false, true, `#${FIRST}`, false, 'Deleted mutex'])
  assert.equal(p.document.activeElement, p.ids.undo)
  assert.ok(!p.history.entries.includes(`#${FIRST}/mutex`))
  await p.look()
  assert.equal(p.ids.said.textContent, '')

  // Refused, it says why, and can be tried again.
  p.answers['/restore'] = [503, 'There is a new concept called mutex.']
  p.ids.undo.on.click()
  await p.settle()
  assert.deepEqual([p.ids.removed.hidden, p.ids.removedText.textContent], [false, 'There is a new concept called mutex.'])
  p.answers['/restore'] = [204, '']
  p.data = graph({ can: CAN })
  p.ids.undo.on.click()
  await p.settle()
  assert.deepEqual(p.sent('/restore').at(-1).body, { stamp: 1234 })
  assert.deepEqual([p.ids.removed.hidden, p.location.hash, p.ids.title.textContent], [true, `#${FIRST}/mutex`, 'mutex'])
})

test('a deletion that is refused says so in its place, and one is offered to nobody else', async () => {
  const p = await deleting()
  p.answers['/remove'] = [503, 'the concept index stayed busy']
  p.ids.remove.on.click()
  p.ids.removeIt.on.click()
  await p.settle()
  assert.deepEqual([p.ids.sure.open, p.ids.sureState.textContent, p.ids.removeIt.disabled, p.ids.chat.hidden], [true, 'the concept index stayed busy', false, false])
  // Offline there is none, nor in another project what undoes the last one.
  p.ids.keepIt.on.click()
  p.answers['/remove'] = [200, { stamp: 5 }]
  p.ids.remove.on.click()
  p.ids.removeIt.on.click()
  p.data = without('mutex')
  await p.settle()
  assert.equal(p.ids.removed.hidden, false)
  await p.go(SECOND)
  assert.deepEqual([p.ids.removed.hidden, p.ids.removedText.textContent], [true, ''])
  p.data = graph({ run: '', can: [] })
  p.chat = { ...p.chat, can: [] }
  await p.read('sem')
  assert.equal(p.ids.remove.hidden, true)
})

test('a concept that is deleted elsewhere is closed, and said to be', async () => {
  const p = await deleting()
  p.ids.remove.on.click()
  p.data = without('mutex')
  await p.look()
  assert.deepEqual([p.ids.chat.hidden, p.ids.sure.open, p.location.hash, p.ids.said.textContent, p.ids.removed.hidden], [true, false, `#${FIRST}`, 'mutex was deleted.', true])
  // A bookmark of it leads to its project.
  await p.read('mutex')
  assert.deepEqual([p.ids.chat.hidden, p.ids.project.textContent], [true, 'first'])
})

test('a page whose hub is gone says so once, and goes on when it is back', async () => {
  const p = await open({ key: KEY })
  p.isGone = true
  await p.look()
  assert.deepEqual([p.ids.status.textContent, p.ids.status.classList.contains('is-online')], ['○ Not connected', false])
  assert.match(p.ids.said.textContent, /Nothing answers/)
  p.isGone = false
  await p.read('mutex')
  p.isGone = true
  await p.look()
  await p.poll()
  assert.equal(p.ids.said.textContent, '')
  assert.match(p.ids.state.textContent, /Nothing answers/)
  p.isGone = false
  await p.look()
  await p.poll()
  assert.deepEqual([p.ids.status.textContent, p.ids.said.textContent, p.ids.state.textContent], ['● Online', '', ''])
})

test('half a question waits with its concept until the tab closes, and none in another project', async () => {
  const p = await open({ key: KEY })
  await p.read('mutex')
  p.type('half a quest')
  await p.read('sem')
  assert.equal(p.ids.question.value, '')
  await p.read('mutex', SECOND)
  assert.equal(p.ids.question.value, '')
  await p.read('mutex')
  assert.equal(p.ids.question.value, 'half a quest')
  // The same tab, loaded anew.
  const again = await open({ hash: `#${FIRST}/mutex`, key: KEY, store: p.store, tab: p.tab })
  assert.equal(again.ids.question.value, 'half a quest')
  await again.ask('half a quest')
  assert.equal([...p.tab.keys()].length, 0)
  again.type('not for the next one')
  again.key = 'n'.repeat(43)
  await again.look()
  assert.deepEqual([[...again.tab], [...again.store.keys()].filter(name => /key|places|folded/.test(name))], [[], []])
  for (const id of ['title', 'summary', 'quote', 'near', 'turns', 'outline', 'project']) assert.equal(again.ids[id].textContent, '', id)
})

test('Enter sends from a keyboard, and makes a new line on a phone', async () => {
  for (const isPhone of [false, true]) {
    const p = await open({ key: KEY, isPhone })
    await p.read('mutex')
    p.type('why?')
    p.press('question', 'Enter', { shiftKey: true })
    p.press('question', 'Enter', { isComposing: true })
    await p.settle()
    assert.equal(p.sent('/ask').length, 0)
    const { isStopped } = p.press('question', 'Enter')
    await p.settle()
    assert.deepEqual([p.sent('/ask').length, !!isStopped], isPhone ? [0, false] : [1, true])
  }
})

test('a phone begins with the outline, any other with the map, and a choice is remembered', async () => {
  const nodes = [node('mutex', { visited: 2 }), node('sem', { parent: 'mutex', isUnclear: true, due: 1, title: '<i>Sem</i>' }), node('permit', { parent: 'sem' }), node('fence', { visited: 9 }), node('a', { parent: 'b' }), node('b', { parent: 'a' })]
  const p = await open({ key: KEY })
  assert.deepEqual([p.ids.ground.hidden, p.ids.outline.hidden], [false, true])
  const q = await open({ key: KEY, isPhone: true })
  q.data = graph({ nodes })
  await q.look()
  assert.deepEqual([q.ids.ground.hidden, q.ids.outline.hidden, q.ids.backTo.textContent], [true, false, 'Outline'])
  // The last opened come first, and a loop of parents is shown rather than lost.
  const titles = () => q.ids.outline.querySelectorAll('.title').map(one => one.textContent)
  assert.deepEqual(titles(), ['fence', 'mutex', '<i>Sem</i>uncleardue', 'permit', 'a', 'b'])
  assert.equal(q.ids.outline.all('i').length, 0)
  q.ids['fold-mutex'].on.click()
  assert.deepEqual(titles(), ['fence', 'mutex2 under it', 'a', 'b'])
  q.ids['row-mutex'].on.click()
  await q.settle()
  assert.equal(q.ids.title.textContent, 'mutex')
  assert.deepEqual([q.ids.outline.inert, q.ids['row-mutex'].attrs['aria-current']], [true, 'true'])
  await q.back()
  assert.equal(q.document.activeElement, q.ids['row-mutex'])
  q.ids.asMap.on.click()
  assert.deepEqual([q.ids.ground.hidden, q.ids.nodes.kids.length], [false, 6])
  const again = await open({ key: KEY, isPhone: true, store: q.store })
  assert.equal(again.ids.ground.hidden, false)
})

test('a concept that was moved is there the next time, in its own project alone', async () => {
  const p = await open({ key: KEY })
  const spot = (q, i = 0) => q.ids.nodes.kids[i].attrs.transform.match(/-?[\d.]+/g).map(Number)
  const [x, y] = spot(p)
  p.pointer('down', 1, 10, 10, p.ids.nodes.kids[0])
  p.pointer('move', 1, 110, 60, p.ids.nodes.kids[0])
  p.pointer('up', 1, 110, 60, p.ids.nodes.kids[0])
  const moved = spot(p)
  assert.ok(Math.hypot(moved[0] - x, moved[1] - y) > 60)
  const again = await open({ key: KEY, store: p.store })
  assert.deepEqual(spot(again), moved.map(Math.round))
  await again.go(SECOND)
  assert.deepEqual(spot(again), [x, y])
  // What is kept there may have been spoilt.
  p.store.set(`concepts-places-${FIRST}`, '{"mutex":["x",null],"sem":7}')
  assert.ok(spot(await open({ key: KEY, store: p.store })).every(Number.isFinite))
})

test('find leads to a concept, another project or a new concept, by keyboard alone', async () => {
  const p = await open({ key: KEY })
  p.list = [listed(), listed({ place: SECOND, name: '<b>second</b>' })]
  p.data = graph({ nodes: [node('mutex', { title: 'Mutex' }), node('sem', { title: 'Counting lock', aliases: ['Semaphore'] })] })
  await p.look()
  const search = async text => {
    if (!p.ids.finder.open) p.press('home', '/')
    await p.settle()
    p.ids.find.value = text
    p.ids.find.on.input()
    return p.ids.hits.querySelectorAll('.title').map(one => one.textContent)
  }
  assert.deepEqual(await search('sema'), ['Counting lock', 'New concept "sema"'])
  p.press('find', 'Enter')
  await p.settle()
  assert.deepEqual([p.location.hash, p.ids.finder.open], [`#${FIRST}/sem`, false])
  assert.deepEqual(await search('mutex'), ['Mutex'])
  assert.deepEqual(await search('sec'), ['<b>second</b>', 'New concept "sec"'])
  assert.equal(p.ids.hits.all('b').length, 0)
  p.press('find', 'ArrowDown')
  assert.equal(p.ids.find.attrs['aria-activedescendant'], 'hit-1')
  p.press('find', 'Enter')
  assert.deepEqual([p.ids.new.open, p.ids.makeTitle.value], [true, 'sec'])
  p.ids.cancel.on.click()
  await search('sec')
  p.press('find', 'Enter')
  await p.settle()
  assert.equal(p.location.hash, `#${SECOND}`)
  // A slash in a question is a slash.
  await p.read('mutex', SECOND)
  p.press('question', '/')
  assert.ok(!p.ids.finder.open)
})

test('a new term in an answer that is not saved yet is sent with its passage', async () => {
  const p = await open({ key: KEY })
  await p.read('mutex')
  p.chat = { ...p.chat, state: 'answering', partial: 'First.\n\nWatch out for a [[Dead lock]] here.' }
  await p.poll()
  const [term] = p.terms()
  term.on.click({ currentTarget: term })
  await p.settle()
  assert.deepEqual(p.sent('/new')[0].body, { title: 'Dead lock', parent: 'mutex', quote: 'Watch out for a Dead lock here.' })
})

test('a reader who is elsewhere is told of what is new, and led there', async () => {
  const p = await open({ key: KEY })
  await p.read('mutex')
  const { talk, latest } = p.ids
  assert.equal(latest.hidden, true)
  talk.scrollTop = 100
  p.chat = { ...p.chat, state: 'answering', partial: 'one' }
  await p.poll()
  assert.deepEqual([talk.scrollTop, latest.hidden], [100, false])
  latest.on.click()
  assert.equal(talk.scrollTop, 1000)
  talk.on.scroll()
  assert.equal(latest.hidden, true)
})

test('the theme is the system\'s until one is chosen, and is remembered', async () => {
  const p = await open({ key: KEY })
  const [button] = p.document.querySelectorAll('.theme')
  const theme = q => q.document.documentElement.dataset.theme
  assert.equal(theme(p), '')
  const seen = [1, 2, 3].map(() => {
    button.on.click()
    return [theme(p), p.store.get('concepts-theme') ?? '']
  })
  assert.deepEqual(seen, [['light', 'light'], ['dark', 'dark'], ['', '']])
  p.store.set('concepts-theme', 'dark')
  assert.equal(theme(await open({ key: KEY, store: p.store })), 'dark')
})
