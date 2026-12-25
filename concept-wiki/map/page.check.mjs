// Runs the page's script over a stand-in document: node --test map/*.check.mjs
// It shows what the page asks for and says, not how it looks.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const beside = name => readFile(new URL(name, import.meta.url), 'utf8')
const shared = (await beside('./text.mjs')).replace(/^export /gm, '')
const script = /<script[^>]*>([\s\S]*?)<\/script>/.exec((await beside('./index.html')).replace('/* __SHARED__ */', () => shared))[1]
const KEY = 'k'.repeat(43)
const LINK = `#key=${KEY}`

let focused
function element(tag) {
  const classes = new Set()
  const el = {
    tag, kids: [], on: {}, attrs: {}, style: {}, hidden: false, value: '', className: '', scrollTop: 0, scrollHeight: 1000, clientHeight: 400,
    classList: { add: n => classes.add(n), remove: n => classes.delete(n), toggle: (n, on) => (on ? classes.add(n) : classes.delete(n)) },
    append: (...more) => el.kids.push(...more),
    replaceChildren: (...kids) => { el.kids = kids },
    setAttribute: (name, value) => { el.attrs[name] = String(value) },
    addEventListener: (name, fn) => { el.on[name] = fn },
    focus: () => { focused = el }, setPointerCapture() {}, matches: () => false,
    contains: one => one === el,
    close: () => { el.isOpen = false }, showModal: () => { el.isOpen = true },
    getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 0, height: 0, width: 0 }),
    set textContent(text) { el.kids = text ? [String(text)] : [] },
    get textContent() { return el.kids.map(one => one.textContent ?? one).join('') },
    all: wanted => el.kids.flatMap(one => (one.kids ? [...(one.tag === wanted ? [one] : []), ...one.all(wanted)] : [])),
  }
  return el
}

const node = (id, more) => ({
  id, title: id, aliases: [], parent: '', related: [], summary: `about ${id}`, quote: '', open: [], isUnclear: false,
  visited: 0, questions: 0, lastQuestion: '', due: null, ...more,
})
const FIRST = 'first-place-0001'
const SECOND = 'second-place-002'
const graph = (more = {}) => ({ run: 'run-1', place: FIRST, project: 'first', nodes: [node('mutex'), node('sem', { aliases: ['Semaphore'], parent: 'mutex' })], ...more })

const listed = (more = {}) => ({ place: FIRST, name: 'first', where: '', isOnline: true, isHidden: false, canHide: true, seen: 5, counts: { concepts: 2, due: 0, unclear: 0 }, ...more })

/** The page, opened at `hash` in a browser that holds `key`. */
async function open({ hash = `#${FIRST}`, key = '' } = {}) {
  const ids = new Proxy({}, { get: (made, id) => (made[id] ??= element(id)) })
  // What the markup has hidden.
  for (const id of ['top', 'list', 'chat', 'gate', 'card', 'offline', 'more']) ids[id].hidden = true
  const listeners = {}
  const timers = new Map()
  let timer = 0
  const store = new Map(key ? [['concepts-key', key]] : [])
  const history = { entries: [hash], replaceState: (_, __, path) => { assert.equal(path, '/'); history.entries[history.entries.length - 1] = '' } }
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
  const document = { title: '', body: element('body'), getElementById: id => (/^(open|hide)-/.test(id) ? rowPart(id) : ids[id]), get activeElement() { return focused }, createElement: element, createElementNS: (_, tag) => element(tag) }
  // Made by the page itself, so not in the markup.
  const rowPart = id => ids.projects.all('button').find(one => one.id === id) ?? null
  const calls = []
  const p = { ids, store, history, location, document, calls, key: KEY, data: graph(), other: graph({ run: 'run-2', place: SECOND, project: 'second' }), list: [listed()], chat: { version: 'v1', turns: [], state: '', reason: '', partial: '' }, answers: {}, isGone: false }
  const fetch = async (path, { method, headers, body }) => {
    calls.push({ path, method, headers, body: body && JSON.parse(body) })
    if (p.isGone) throw new TypeError('no server')
    const reply = (status, value) => ({ status, ok: status < 300, text: async () => (typeof value === 'string' ? value : JSON.stringify(value)), json: async () => structuredClone(value) })
    if (headers['x-concepts-token'] !== p.key) return reply(401, 'not signed in')
    if (path === '/projects') return reply(200, { projects: p.list })
    const [, route, place] = /^(\/\w+)\?place=([^&]*)/.exec(path)
    const data = [p.data, p.other].find(one => one.place === place)
    if (!data) return reply(404, 'not listed')
    if (route === '/data') return reply(200, data)
    if (route === '/chat') return reply(200, { run: data.run, ...p.chat, ...(path.endsWith(`have=${p.chat.version}`) && { turns: null }) })
    if (route === '/hide') return reply(204, '')
    if (!data.run) return reply(409, 'offline')
    if (headers['x-concepts-run'] !== data.run) return reply(412, 'Another session answers here now.')
    return reply(...(p.answers[route] ?? [202, '']))
  }
  const names = {
    document, location, history, fetch, innerWidth: 800, innerHeight: 600, requestAnimationFrame: () => {},
    localStorage: { getItem: name => store.get(name) ?? null, setItem: (name, value) => store.set(name, value), removeItem: name => store.delete(name) },
    addEventListener: (name, fn) => { listeners[name] = fn },
    setTimeout: (fn, ms) => { timers.set(++timer, { fn, ms }); return timer },
    clearTimeout: id => timers.delete(id),
    setInterval: fn => { p.look = async () => { fn(); await sleep(5) } },
  }
  new Function(...Object.keys(names), script)(...Object.values(names))
  p.settle = () => sleep(5)
  /** Lets the chat's next look come round. */
  p.poll = async () => {
    const [id, { fn, ms }] = [...timers].at(-1)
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
  assert.equal(p.ids.live.textContent, 'It is a lock, see ')
  p.chat = { version: 'v3', turns: [...p.chat.turns, turn('assistant', 'See [[Semaphore]] and [[Nope]].')], state: 'saved', reason: '', partial: '' }
  await p.poll()
  assert.equal(p.ids.live.textContent, '')
  assert.deepEqual(p.ids.turns.all('button').map(one => [one.textContent, one.className]), [['Semaphore', 'term'], ['Nope', 'term is-new']])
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
  assert.equal(p.ids.new.isOpen, false)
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
  const [term] = p.ids.turns.all('button')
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
  assert.equal(p.ids.new.isOpen, true)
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
  assert.equal(focused, p.ids.projects.kids[0].kids[0])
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
  assert.equal(focused, p.ids.home)
  assert.equal(p.ids.status.textContent, '● Online')
  p.pointer('down', 1, 10, 10, p.ids.nodes.kids[0])
  p.pointer('up', 1, 10, 10, p.ids.nodes.kids[0])
  await p.settle()
  assert.equal(p.ids.title.textContent, 'mutex')
  await p.back()
  assert.deepEqual([p.location.hash, p.ids.chat.hidden, p.ids.list.hidden], [`#${FIRST}`, true, true])
  await p.back()
  assert.deepEqual([p.location.hash, p.ids.list.hidden, p.ids.nodes.kids.length, p.document.title], ['', false, 0, 'Concept map'])
  assert.equal(focused, p.ids.projects.kids[0].kids[0])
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
  assert.deepEqual(p.ids.turns.all('button').map(one => one.textContent), ['Semaphore'])
  p.ids.ask.on.submit({ preventDefault() {} })
  await p.settle()
  assert.equal(p.sent('/ask').length, 0)
  p.data = graph({ run: 'run-3' })
  await p.look()
  assert.deepEqual([p.ids.question.disabled, p.ids.question.value, p.ids.offline.hidden, p.ids.send.disabled], [false, 'half a quest', true, false])
  assert.deepEqual(p.ids.turns.all('button').map(one => one.textContent), ['Semaphore', 'Nope'])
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
  assert.deepEqual([q.location.hash, q.ids.new.isOpen, q.ids.makeTitle.value], [`#${FIRST}`, true, 'Half a ti'])
  q.data = {}
  q.list = []
  await q.look()
  await q.look()
  assert.equal(q.location.hash, `#${FIRST}`)
  assert.equal(await q.poll(), 1500)
  assert.deepEqual([q.location.hash, q.ids.list.hidden, q.ids.top.hidden, q.ids.new.isOpen], ['', false, true, false])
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
  assert.equal(focused, p.ids.listTitle)
  await press(p.ids.more)
  assert.equal(p.ids.more.attrs['aria-expanded'], 'true')
  assert.match(p.rows()[0].at(-1), /hidden$/)
  await press(p.ids.projects.kids[0].kids[1])
  assert.deepEqual(p.sent('/hide')[1].body, { isHidden: false })
})
