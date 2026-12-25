import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = {
  plugin: 'concept-wiki',
  component: 'Pane',
  requestId: 'concepts',
  surface: 'terminal',
  props: {
    title: 'Concepts',
    isFocused: true,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const
const DIR = '/p/.concepts'
const start = { cwd: '/p', surface: 'terminal' as const, isInteractive: true }
const run = (args: string) =>
  ({ command: 'concepts', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } }) as never

// Stands for the engine and for the map's server: `print` is a line from it,
// `told` the lines the mod wrote to it.
function world(on: On, graph: Record<string, object> | null = { mutex: { id: 'mutex', title: 'Mutex', aliases: ['Lock'] } }) {
  const files = new Map<string, string>()
  if (graph) files.set(`${DIR}/graph.json`, JSON.stringify({ version: 1, nodes: graph }))
  const w = { files, argv: [] as string[], ran: [] as string[][], told: [] as Record<string, unknown>[], toasts: [] as string[], scrolls: 0, isBroken: false, answer: 'A lock.', hold: undefined as Promise<void> | undefined }
  const queue: unknown[] = []
  let wake = () => {}
  const clock = mock.clock(on)
  mock.env(on, { FORCE_HYPERLINK: '1' })
  on('session.surface', () => ({ value: 'terminal' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/p' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'opus' }))
  on('command.register', () => ({ value: { command: 'concepts' } }))
  on('ui.toast', (_, e) => {
    w.toasts.push(String(e.text))
    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.scroll', () => {
    w.scrolls++
    return {}
  })
  on('fs.exists', (_, e) => ({ value: files.has(e.path) || [...files.keys()].some(p => p.startsWith(`${e.path}/`)) }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false, version: 1 } }))
  on('fs.read', (_, e) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: { isSet: true, version: 1 } }
  })
  const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  on('model.complete', async () => {
    await w.hold
    return w.answer
      ? { value: { isAnswered: true, text: w.answer, usage } }
      : { value: { isAnswered: false, reason: 'over the limit', usage } } as never
  })
  on('process.run', (_, e) => {
    w.ran.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('process.open', (_, e) => {
    w.argv = [...e.argv]
    if (w.isBroken) throw new Error('no node here')
    return { value: { pid: 1 } }
  })
  on('process.read', async () => {
    while (!queue.length) await new Promise<void>(resolve => { wake = resolve })
    return { value: queue.shift() as { stream: 'stdout'; text: string } }
  })
  on('process.send', (_, e) => {
    w.told.push(JSON.parse(e.text))
    return { value: undefined }
  })
  const settle = async () => {
    for (let i = 0; i < 12; i++) await clock.advance(1)
  }
  const push = async (piece: unknown) => {
    queue.push(piece)
    wake()
    await settle()
  }
  const print = (line: unknown) =>
    push({ stream: 'stdout', text: `${typeof line === 'string' ? line : JSON.stringify(line)}\n` })
  const nodes = () => JSON.parse(files.get(`${DIR}/graph.json`)!).nodes as Record<string, any>
  const note = (id: string) => files.get(`${DIR}/nodes/${id}.md`) ?? ''
  return { w, settle, push, print, nodes, note }
}

const KEY = 'k'.repeat(43)
const LOCAL = 'http://127.0.0.1:4747/'
const SHARED = 'https://machine.example.ts.net:8747/'
const up = (more = {}) => ({ address: { local: LOCAL, tailnet: '', remote: LOCAL, ssh: 'ssh -L x', sshNote: '', key: KEY, note: '', ...more } })
const saved = (told: Record<string, unknown>[]) => told.filter(one => one.state === 'saved').map(one => one.id)

test('the reply gives the plain address, and the pane alone the key', async ($, on) => {
  const { w, settle, print } = world(on)
  await $.session.start(start)
  const ran = $.command.run(run('map'))
  await settle()
  expect(w.argv.slice(2)).toEqual([DIR, '4747'])
  await print(up({ tailnet: SHARED }))
  const { text } = await ran
  expect(text).toContain(SHARED)
  expect(text).not.toContain(KEY)
  expect(text).not.toContain('key=')

  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: `${SHARED}#key=${KEY}` })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'copy-link' })).toBeDefined()
  // The way over SSH is there too, with the link that works at its far end.
  expect(await ui.find({ type: 'Text', text: 'ssh -L x' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'copy-ssh' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: `${LOCAL}#key=${KEY}` })).toBeDefined()
  // With no route, the address here and the way to it from elsewhere.
  await print(up())
  expect(await ui.find({ type: 'Text', text: `${LOCAL}#key=${KEY}` })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'copy-ssh' })).toBeDefined()
  const there = { type: 'Text', text: `${LOCAL}#key=${KEY}` } as const
  await print(up({ note: 'Port 4747 is taken.', local: 'http://127.0.0.1:5000/' }))
  expect(await ui.find({ type: 'Text', text: 'Port 4747 is taken.' })).toBeDefined()
  // SSH still leads to the lasting address, so that has a link of its own.
  expect(await ui.find({ type: 'Text', text: `http://127.0.0.1:5000/#key=${KEY}` })).toBeDefined()
  expect(await ui.find(there)).toBeDefined()
  await print(up({ sshNote: 'SSH has no socket here.' }))
  expect(await ui.find({ type: 'Text', text: 'SSH has no socket here.' })).toBeDefined()
  await ui.unmount()
})

test('a session that is on no page says why, and tries again when asked', async ($, on) => {
  const { w, settle, print } = world(on)
  await $.session.start(start)
  const first = $.command.run(run('map'))
  await settle()
  await print(up())
  await first
  await print({ address: null, note: 'Another version is there.' })
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'Another version is there.' })).toBeDefined()
  await ui.press({ key: 'claim' })
  await settle()
  expect(w.told).toEqual([{ claim: true }])
  await print(up())
  expect(await ui.find({ type: 'Text', text: LOCAL })).toBeDefined()
  await ui.unmount()
})

test('a map that is refused is told in the reply, at once', async ($, on) => {
  const { settle, print } = world(on)
  await $.session.start(start)
  const ran = $.command.run(run('map'))
  await settle()
  await print({ address: null, note: 'Another version is there.' })
  expect((await ran).text).toContain('Another version is there.')
})

test('the pane says whether the service runs, and when to install it again', async ($, on) => {
  const { settle, print } = world(on)
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  const ui = await $.ui.mount(PANE)
  const says = async (part: RegExp) => expect(await ui.find({ type: 'Text', text: part })).toBeDefined()
  await print(up())
  await says(/how to keep it up/)
  await print(up({ service: 'on' }))
  await says(/service is running, so/)
  await print(up({ service: 'other' }))
  await says(/another version than this session/)
  await ui.unmount()
})

test('the command for the service is shown and not run', { options: { mapPort: 4750 } }, async ($, on) => {
  const { w, settle } = world(on)
  await $.session.start(start)
  const { text } = await $.command.run(run('map service'))
  await settle()
  expect(text).toMatch(/^node \S+\/map\/service\.mjs install --port 4750$/m)
  expect(w.ran).toEqual([])
  expect(w.argv).toEqual([])
})

test('a reset makes the key in a process of its own, and shows the new link', async ($, on) => {
  const { w, settle, print } = world(on)
  await $.session.start(start)
  const ran = $.command.run(run('map reset'))
  await settle()
  expect(w.ran.map(argv => argv[1]!.split('/').at(-1))).toEqual(['reset.mjs'])
  await print(up())
  const { text } = await ran
  expect(text).toContain('signed out')
  expect(text).not.toContain(KEY)
})

test('the reply says how SSH gets there, and nothing of the key', async ($, on) => {
  const { settle, print } = world(on)
  await $.session.start(start)
  const ran = $.command.run(run('map'))
  await settle()
  await print(up({ local: 'http://127.0.0.1:5000/', ssh: 'ssh -L 4747:/a.sock machine', sshNote: 'Mind the port.' }))
  const { text } = await ran
  for (const part of ['http://127.0.0.1:5000/', 'ssh -L 4747:/a.sock machine', `there: ${LOCAL}`, 'Mind the port.']) expect(text).toContain(part)
  expect(text).not.toContain(KEY)
})

for (const mapPort of [80, 70_000, 47.5]) {
  test(`port ${mapPort} is refused in words`, { options: { mapPort } }, async ($, on) => {
    const { w } = world(on)
    await $.session.start(start)
    expect((await $.command.run(run('map'))).text).toContain('Map port')
    expect(w.argv).toEqual([])
  })
}

test('the map starts with the session only when that is set', async ($, on) => {
  const { w, settle } = world(on)
  await $.session.start(start)
  await settle()
  expect(w.argv).toEqual([])
})

const WITH = { options: { mapWithSession: true, mapPort: 4750 } }

test('set to, it starts with a session, waits for the port and leaves the view', WITH, async ($, on) => {
  const { w, settle } = world(on)
  await $.session.start(start)
  await settle()
  expect(w.argv.slice(2)).toEqual([DIR, '4750', '--wait'])
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Button', key: 'open-mutex' })).toBeDefined()
  await ui.unmount()
})

test('asked for while it is starting, it still claims the address', WITH, async ($, on) => {
  const { w, settle, print } = world(on)
  await $.session.start(start)
  const ran = $.command.run(run('map'))
  await settle()
  expect(w.told).toEqual([{ claim: true }])
  await print(up())
  expect((await ran).text).toContain(LOCAL)
})

test('it does not start where there are no concepts', WITH, async ($, on) => {
  const { w, settle } = world(on, null)
  await $.session.start(start)
  await settle()
  expect(w.argv).toEqual([])
})

test('the first concept made in the terminal puts the project online, and later ones start nothing', WITH, async ($, on) => {
  const { w, settle, push, nodes } = world(on, null)
  await $.session.start(start)
  await $.command.run(run('Mutex'))
  await settle()
  expect(Object.keys(nodes())).toEqual(['mutex'])
  expect(w.argv.slice(2)).toEqual([DIR, '4750', '--wait'])
  // One that has failed is not started again by the next concept.
  await push({ exit: { code: 1, signal: null } })
  w.argv = []
  await $.command.run(run('Semaphore'))
  await settle()
  expect(Object.keys(nodes())).toEqual(['mutex', 'semaphore'])
  expect(w.argv).toEqual([])
})

test('with the setting off the first concept starts nothing', async ($, on) => {
  const { w, settle, nodes } = world(on, null)
  await $.session.start(start)
  await $.command.run(run('Mutex'))
  await settle()
  expect(Object.keys(nodes())).toEqual(['mutex'])
  expect(w.argv).toEqual([])
})

test('with the setting on but nobody at the terminal, the first concept starts nothing', WITH, async ($, on) => {
  const { w, settle, nodes } = world(on, null)
  await $.session.start({ cwd: '/p', surface: null, isInteractive: false })
  await $.command.run(run('Mutex'))
  await settle()
  expect(Object.keys(nodes())).toEqual(['mutex'])
  expect(w.argv).toEqual([])
})

test('a map that cannot start leaves the first concept and its answer alone', WITH, async ($, on) => {
  const { w, settle, nodes, note } = world(on, null)
  w.isBroken = true
  await $.session.start(start)
  expect((await $.command.run(run('Mutex'))).text).toContain('Mutex')
  await settle()
  expect(w.argv).toHaveLength(5)
  expect(Object.keys(nodes())).toEqual(['mutex'])
  expect(note('mutex')).toContain('A lock.')
})

test('it does not start with nobody at the terminal', WITH, async ($, on) => {
  const { w, settle } = world(on)
  await $.session.start({ cwd: '/p', surface: null, isInteractive: false })
  await settle()
  expect(w.argv).toEqual([])
})

test('a question from the map is answered in its concept, and the terminal stays put', async ($, on) => {
  const { w, settle, print, note } = world(on)
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  await print({ ask: { id: 'mutex', question: 'why lock?' } })

  expect(note('mutex')).toContain('why lock?')
  expect(note('mutex')).toContain('A lock.')
  expect(w.told[0]).toEqual({ id: 'mutex', state: 'answering' })
  // The reply as far as it was written, before word that it is saved.
  expect(w.told.at(-2)).toEqual({ id: 'mutex', state: 'answering', text: 'A lock.' })
  expect(w.told.at(-1)).toEqual({ id: 'mutex', state: 'saved', reason: '' })
  expect(w.scrolls).toBe(0)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: LOCAL })).toBeDefined()
  await ui.unmount()
})

test('a failed answer is reported to the map', async ($, on) => {
  const { w, settle, print } = world(on)
  w.answer = ''
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  await print({ ask: { id: 'mutex', question: 'why lock?' } })
  expect(w.told.at(-1)).toMatchObject({ id: 'mutex', state: 'failed' })
  expect(w.told.at(-1)!.reason).not.toBe('')
  expect(w.toasts).toEqual([])
})

test('a concept that is answering in the terminal takes no question from the map', async ($, on) => {
  const { w, settle, print, note } = world(on)
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  await print({ ask: { id: 'mutex', question: 'first?' } })
  await print({ open: 'mutex' })
  let go = () => {}
  w.hold = new Promise(resolve => { go = resolve })
  const ui = await $.ui.mount(PANE)
  // Not awaited: it settles once the answer is there.
  const typed = ui.input({ key: 'ask', text: 'from here?' })
  await settle()
  await print({ ask: { id: 'mutex', question: 'from the map?' } })
  expect(w.told.at(-1)).toMatchObject({ state: 'failed', reason: 'Still answering the last question here.' })
  go()
  await settle()
  await typed
  expect(note('mutex')).toContain('from here?')
  expect(note('mutex')).not.toContain('from the map?')
  await print({ ask: { id: 'mutex', question: 'and now?' } })
  expect(w.told.at(-1)).toMatchObject({ state: 'saved' })
  await ui.unmount()
})

test('the map makes a concept by title, and asks there', async ($, on) => {
  const { w, settle, print, nodes, note } = world(on)
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  await print({ make: { job: 'j1', title: ' Read  lock ', quote: 'many readers', question: 'when?', parent: '' } })
  expect(nodes()['read-lock']).toMatchObject({ title: 'Read lock', quote: 'many readers', parent: null, questions: 1 })
  expect(note('read-lock')).toContain('when?')
  expect(w.told[0]).toEqual({ made: { job: 'j1', id: 'read-lock', isAsking: true } })
  expect(saved(w.told)).toEqual(['read-lock'])

  // With no question, a new one explains itself; a known one, by any name, is only found.
  await print({ make: { job: 'j2', title: 'Semaphore' } })
  expect(note('semaphore')).toContain('Explain Semaphore.')
  w.told = []
  await print({ make: { job: 'j3', title: 'lock' } })
  expect(w.told).toEqual([{ made: { job: 'j3', id: 'mutex', isAsking: false } }])
  await print({ make: { job: 'j4', title: 'lock', quote: 'held', question: 'why?' } })
  expect(note('mutex')).toContain('> held\n\nwhy?')

  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: LOCAL })).toBeDefined()
  expect(w.scrolls).toBe(0)
  await ui.unmount()
})

test('a term from a chat becomes its child, with the passage it stands in', async ($, on) => {
  const { w, settle, print, nodes } = world(on)
  w.answer = 'First.\n\nIt can [[Deadlock]] when two wait.'
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  await print({ ask: { id: 'mutex', question: 'why lock?' } })
  await print({ make: { job: 'j', title: 'Deadlock', quote: '', question: '', parent: 'mutex' } })
  expect(nodes().deadlock).toMatchObject({ parent: 'mutex', quote: 'It can Deadlock when two wait.' })
})

test('at most three answers from the map are written at once', async ($, on) => {
  const { w, settle, print, nodes } = world(on)
  let go = () => {}
  w.hold = new Promise(resolve => { go = resolve })
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  for (const title of ['A', 'B', 'C', 'D']) await print({ make: { job: title, title } })
  expect(Object.keys(nodes()).sort()).toEqual(['a', 'b', 'c', 'mutex'])
  expect(w.told.at(-1)).toMatchObject({ made: { job: 'D' } })
  expect((w.told.at(-1) as any).made.reason).toContain('already')
  await print({ ask: { id: 'mutex', question: 'why?' } })
  expect(w.told.at(-1)).toMatchObject({ id: 'mutex', state: 'failed' })
  go()
  await settle()
  expect(saved(w.told).sort()).toEqual(['a', 'b', 'c'])
  await print({ make: { job: 'D', title: 'D' } })
  expect(saved(w.told)).toContain('d')
})

test('lines that make no sense are passed over, and the map goes on', async ($, on) => {
  const { w, settle, print, push } = world(on)
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  const before = [...w.files]
  for (const line of [
    'not json {', 'null', '7', '[]', '{"address":5}', '{"address":{"local":{}}}', '{"open":{}}', '{"open":"../x"}', '{"ask":"mutex"}',
    '{"make":7}', '{"make":{"title":"No job"}}',
    { ask: { id: 'nothing', question: 'hm?' } },
    { ask: { id: '../../x', question: 'hm?' } },
    { ask: { id: 'constructor', question: 'hm?' } },
    { ask: { id: ['mutex'], question: 'hm?' } },
    { ask: { id: 'mutex', question: 5 } },
    { ask: { id: 'mutex', question: '  ' } },
    { ask: { id: 'mutex', question: 'x'.repeat(20_000) } },
  ]) await print(line)
  expect(w.told).toEqual([])
  for (const title of ['', '../..', ['x'], 'x'.repeat(81)]) await print({ make: { job: 'j', title } })
  expect(w.told).toHaveLength(4)
  for (const one of w.told as any[]) expect(one.made.reason).toBeDefined()
  expect([...w.files]).toEqual(before)
  expect(w.toasts).toEqual([])

  // A line may come in pieces.
  await push({ stream: 'stdout', text: '{"ask":{"id":"mutex",' })
  await push({ stream: 'stdout', text: '"question":"why?"}}\n' })
  expect(w.told.at(-1)).toMatchObject({ state: 'saved' })
})

test('when the server ends, the pane says why and can start it again', async ($, on) => {
  const { settle, print, push } = world(on)
  await $.session.start(start)
  void $.command.run(run('map'))
  await settle()
  await print(up())
  await push({ stream: 'stderr', text: 'no room\n' })
  await push({ exit: { code: 1, signal: null } })
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: "The map isn't running: no room" })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'again' })).toBeDefined()
  await ui.unmount()
})
