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

function element(tag) {
  const classes = new Set()
  const el = {
    tag, kids: [], on: {}, attrs: {}, style: {}, hidden: false, value: '', className: '', scrollTop: 0, scrollHeight: 1000, clientHeight: 400,
    classList: { add: n => classes.add(n), remove: n => classes.delete(n), toggle: (n, on) => (on ? classes.add(n) : classes.delete(n)) },
    append: (...more) => el.kids.push(...more),
    replaceChildren: (...kids) => { el.kids = kids },
    setAttribute: (name, value) => { el.attrs[name] = String(value) },
    addEventListener: (name, fn) => { el.on[name] = fn },
    focus() {}, setPointerCapture() {}, matches: () => false,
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
const graph = (more = {}) => ({ run: 'run-1', place: 'place-1', project: 'first', nodes: [node('mutex'), node('sem', { aliases: ['Semaphore'], parent: 'mutex' })], ...more })

/** The page, opened at `hash` in a browser that holds `key`. */
async function open({ hash = '', key = '' } = {}) {
  const ids = new Proxy({}, { get: (made, id) => (made[id] ??= element(id)) })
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
  const document = { title: '', body: element('body'), getElementById: id => ids[id], createElement: element, createElementNS: (_, tag) => element(tag) }
  const calls = []
  const p = { ids, store, history, location, document, calls, key: KEY, data: graph(), chat: { version: 'v1', turns: [], state: '', reason: '', partial: '' }, answers: {}, isGone: false }
  const fetch = async (path, { method, headers, body }) => {
    calls.push({ path, method, headers, body: body && JSON.parse(body) })
    if (p.isGone) throw new TypeError('no server')
    const reply = (status, value) => ({ status, ok: status < 300, text: async () => (typeof value === 'string' ? value : JSON.stringify(value)), json: async () => structuredClone(value) })
    if (headers['x-concepts-token'] !== p.key) return reply(401, 'not signed in')
    if (path === '/data') return reply(200, p.data)
    if (headers['x-concepts-run'] !== p.data.run) return reply(412, 'Another session answers here now.')
    if (path.startsWith('/chat')) return reply(200, path.endsWith(`have=${p.chat.version}`) ? { ...p.chat, turns: null } : p.chat)
    return reply(...(p.answers[path] ?? [202, '']))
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
  p.ask = async question => {
    ids.question.value = question
    ids.ask.on.submit({ preventDefault() {} })
    await p.settle()
  }
  p.sent = path => calls.filter(one => one.path === path)
  p.pointer = (name, id, x, y, target) => ids.map.on[`pointer${name}`]({ pointerId: id, clientX: x, clientY: y, target })
  await p.settle()
  return p
}
const turn = (role, text) => ({ role, kind: 'chat', text })

test('the key goes from the link to the browser, and out of the address at once', async () => {
  const p = await open({ hash: LINK })
  assert.deepEqual(p.history.entries, [''])
  assert.equal(p.store.get('concepts-key'), KEY)
  assert.equal(p.calls[0].headers['x-concepts-token'], KEY)
  assert.ok(!p.calls.some(one => one.path.includes(KEY)))
  assert.equal(p.ids.project.textContent, 'first')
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
  await p.go('mutex')
  p.key = 'n'.repeat(43)
  await p.look()
  assert.equal(p.store.has('concepts-key'), false)
  assert.equal(p.ids.gate.hidden, false)
  assert.equal(p.ids.chat.hidden, true)
  assert.equal(p.ids.nodes.kids.length, 0)
  assert.equal(p.ids.project.textContent, '')
  // Another tab has signed in again.
  p.store.set('concepts-key', p.key)
  await p.look()
  assert.equal(p.ids.gate.hidden, true)
})

test('a question is asked, its answer shown as it is written, then as it was saved', async () => {
  const p = await open({ key: KEY })
  await p.go('mutex')
  p.chat = { version: 'v2', turns: [turn('user', 'why?')], state: 'asked', reason: '', partial: '' }
  await p.ask(' why? ')
  assert.deepEqual(p.sent('/ask').map(one => one.body), [{ id: 'mutex', question: 'why?' }])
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
  await p.go('mutex')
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
  await p.go('mutex')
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
  assert.match(p.ids.state.textContent, /No session answers/)
})

test('what is typed for one project never goes to another', async () => {
  const p = await open({ key: KEY })
  await p.go('mutex')
  p.ids.question.value = 'about the first'
  p.ids.add.on.click()
  p.ids.makeTitle.value = 'For the first'
  // The other project has a concept of the same name. The page finds out by asking.
  p.data = graph({ run: 'run-2', place: 'place-2', project: 'second' })
  await p.ask('about the first')
  assert.equal(p.sent('/ask')[0].headers['x-concepts-run'], 'run-1')
  assert.equal(p.ids.chat.hidden, true)
  assert.equal(p.ids.question.value, '')
  assert.equal(p.ids.makeTitle.value, '')
  assert.equal(p.ids.new.isOpen, false)
  assert.equal(p.ids.project.textContent, 'second')
  assert.match(p.ids.said.textContent, /now shows second/)
  assert.equal(p.sent('/ask').length, 1)
})

test('another session of the same project keeps the chat and what is typed', async () => {
  const p = await open({ key: KEY })
  await p.go('mutex')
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
  await p.go('mutex')
  p.answers['/new'] = [200, { id: 'dead-lock' }]
  p.data = graph({ nodes: [...p.data.nodes, node('dead-lock')] })
  const [term] = p.ids.turns.all('button')
  term.on.click()
  term.on.click()
  await p.settle()
  assert.deepEqual(p.sent('/new').map(one => one.body), [{ title: 'Dead lock', parent: 'mutex' }])
  assert.equal(p.location.hash, '#dead-lock')
  assert.equal(p.ids.title.textContent, 'dead-lock')

  const make = async (title, question = '') => {
    p.ids.add.on.click()
    p.ids.makeTitle.value = title
    p.ids.makeQuestion.value = question
    p.ids.make.on.submit({ preventDefault() {} })
    await p.settle()
  }
  await make('Semaphore')
  assert.equal(p.location.hash, '#sem')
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
  assert.equal(p.location.hash, '')
  p.pointer('down', 1, 10, 10, target)
  p.pointer('move', 1, 12, 11, target)
  p.pointer('up', 1, 12, 11, target)
  await p.settle()
  assert.equal(p.location.hash, '#mutex')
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
