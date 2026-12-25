import { expect, mock, test } from 'claude-code/testing'
import type { On, RenderElement } from 'claude-code'

import { newNode } from './graph'
import { columnsOf } from './room'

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
const RECAP = { summary: 'Slowing a producer down.', aliases: ['Flow control'], related: [], open: ['try_send'] }

type World = {
  files: Map<string, string>
  asked: string[]
  sent: string[]
  said: string[]
  detected: unknown
  picks: string | Error
  selection: string
  prompts: string[]
  onWrite?: (path: string) => void
}

// Stands for the engine: a project in memory, and a model with fixed answers.
function world(on: On, files: Record<string, string> = {}, env: Record<string, string> = { FORCE_HYPERLINK: '1' }) {
  const w: World = {
    files: new Map(Object.entries(files)),
    asked: [], sent: [], said: [], prompts: [],
    detected: { isConcept: true, title: 'Backpressure', existingId: '', parentId: '' },
    picks: 'Open',
    selection: '',
  }
  const versions = new Map<string, number>()
  const bump = (path: string) => versions.set(path, (versions.get(path) ?? 1) + 1)
  const version = (path: string) => (w.files.has(path) ? (versions.get(path) ?? 1) : 0)
  const clock = mock.clock(on)
  mock.env(on, env)
  on('session.surface', () => ({ value: 'terminal' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/p' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'opus' }))
  on('session.send', (_, e) => {
    w.sent.push(`${e.to}\n${e.text}`)
    return { isDelivered: true }
  })
  on('command.register', () => ({ value: { command: 'concepts' } }))
  on('ui.toast', (_, e) => {
    w.said.push(String(e.text))
    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.scroll', () => ({}))
  on('ui.selection', () => ({ value: w.selection ? { text: w.selection } : undefined }))
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const { questions } = e as unknown as { questions: { question: string }[] }
    const question = questions[0]!.question
    w.asked.push(question)
    if (w.picks instanceof Error) return { deny: 'dismissed' }
    return { result: { questions, answers: { [question]: w.picks } } } as never
  })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('fs.exists', (_, e) => ({
    value: w.files.has(e.path) || [...w.files.keys()].some(p => p.startsWith(`${e.path}/`)),
  }))
  on('fs.stat', (_, e) => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false, version: version(e.path) } }))
  on('fs.read', (_, e) => ({ value: w.files.get(e.path) ?? '' }))
  on('fs.copy', (_, e) => {
    w.files.set(e.to, w.files.get(e.from) ?? '')
    return { value: undefined }
  })
  on('fs.list', (_, e) => ({
    value: [...w.files.keys()]
      .filter(p => p.startsWith(`${e.path}/`))
      .map(p => ({ name: p.slice(e.path!.length + 1), kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false })),
  }))
  on('fs.write', (_, e) => {
    w.onWrite?.(e.path)
    if (e.ifVersion !== undefined && e.ifVersion !== version(e.path)) {
      return { value: { isSet: false, version: version(e.path) } }
    }
    w.files.set(e.path, e.text)
    bump(e.path)
    return { value: { isSet: true, version: version(e.path) } }
  })
  const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  on('model.complete', (_, e) => {
    w.prompts.push(e.prompt)
    const text = e.prompt.includes('isConcept')
      ? JSON.stringify(w.detected)
      : e.prompt.includes('Update the wiki card')
        ? JSON.stringify(RECAP)
        : 'It slows the producer. See [[Bounded channel]].'
    return { value: { isAnswered: true, text, usage } }
  })
  const graph = () => JSON.parse(w.files.get(`${DIR}/graph.json`) ?? '{"nodes":{}}').nodes as Record<string, any>
  const settle = async () => {
    for (let i = 0; i < 12; i++) await clock.advance(1)
  }
  return { w, clock, graph, settle, bump }
}

const typed = (text: string) => ({ text, wait: false, origin: { kind: 'composer' as const } })
const start = { cwd: '/p', surface: 'terminal' as const, isInteractive: true }

test('Open moves the question to one new concept and answers it there', async ($, on) => {
  const { w, graph, settle } = world(on)
  await $.session.start(start)
  const result = await $.prompt.submit(typed('> the sender waits\nwhat is this?'))
  await settle()

  expect(result.drop).toContain('Backpressure')
  expect(Object.keys(graph())).toEqual(['backpressure'])
  expect(graph().backpressure).toMatchObject({ parent: null, quote: 'the sender waits', summary: RECAP.summary, questions: 1 })
  expect(w.files.get(`${DIR}/.gitignore`)).toBe('*\n')
  const note = w.files.get(`${DIR}/nodes/backpressure.md`)!
  expect(note).toContain('what is this?')
  expect(note).toContain('[[Bounded channel]]')
})

test('a clicked term opens a child, and Back returns', async ($, on) => {
  const { graph, settle } = world(on)
  await $.session.start(start)
  await $.prompt.submit(typed('what is backpressure?'))
  await settle()
  const ui = await $.ui.mount(PANE)
  const link = (await ui.find({ type: 'Markdown', key: 'turn-1' }))!.text.match(/\((https:[^)]+)\)/)![1]!
  await ui.press({ key: 'turn-1', link: { href: link } } as never)
  await settle()

  expect(graph()['bounded-channel']).toMatchObject({ parent: 'backpressure', title: 'Bounded channel' })
  expect(await ui.find({ type: 'Button', key: 'up-backpressure' })).toMatchObject({ text: 'Backpressure' })
  await ui.press({ key: 'back' })
  await settle()
  expect(await ui.find({ type: 'Input', key: 'ask' })).toMatchObject({ props: { placeholder: 'Ask about Backpressure' } })
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Button', key: 'open-bounded-channel' })).toBeDefined()
  await ui.unmount()
})

test('where links show as addresses, terms are buttons', async ($, on) => {
  const { graph, settle } = world(on, {}, { TERM_PROGRAM: 'herdr' })
  await $.session.start(start)
  await $.prompt.submit(typed('what is backpressure?'))
  await settle()
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Markdown' }))!.text).toBe('It slows the producer. See Bounded channel↗.')
  await ui.press({ key: 'turn-1-Bounded channel' })
  await settle()
  expect(graph()['bounded-channel']).toMatchObject({ parent: 'backpressure' })
  await ui.unmount()
})

test('a prompt goes through as typed unless Open is picked', async ($, on) => {
  const { w, graph } = world(on)
  await $.session.start(start)
  const text = 'what is backpressure?'

  w.picks = 'Keep here'
  expect((await $.prompt.submit(typed(text))).text).toBe(text)
  w.picks = new Error('dismissed')
  expect((await $.prompt.submit(typed(text))).text).toBe(text)
  w.picks = 'Open'
  w.detected = 'not json {'
  expect((await $.prompt.submit(typed(text))).text).toBe(text)
  w.detected = { isConcept: false, title: 'x', existingId: '', parentId: '' }
  expect((await $.prompt.submit(typed(text))).text).toBe(text)
  expect(w.asked).toHaveLength(2)

  w.prompts = []
  expect((await $.prompt.submit(typed('run the tests'))).text).toBe('run the tests')
  expect(w.prompts).toHaveLength(0)
  expect(graph()).toEqual({})
})

test('a prompt from the web or phone goes through as typed', async ($, on) => {
  const { w, graph, settle } = world(on)
  await $.session.start(start)
  const text = '> the sender waits\nwhat is this?'
  const result = await $.prompt.submit({ ...typed(text), origin: { kind: 'bridge' } })
  await settle()

  expect(result.drop).toBeUndefined()
  expect(result.text).toBe(text)
  expect(w.prompts).toHaveLength(0)
  expect(w.asked).toHaveLength(0)
  expect(graph()).toEqual({})
})

test('Stop suggesting sends the prompt and asks no more', async ($, on) => {
  const { w } = world(on)
  await $.session.start(start)
  w.picks = 'Stop suggesting'
  expect((await $.prompt.submit(typed('what is backpressure?'))).text).toBe('what is backpressure?')
  await $.prompt.submit(typed('what is a semaphore?'))
  expect(w.asked).toHaveLength(1)
})

test('another name for a known concept reopens it, across sessions', async ($, on) => {
  const { w, graph, settle } = world(on)
  await $.session.start(start)
  await $.prompt.submit(typed('what is backpressure?'))
  await settle()
  w.detected = { isConcept: true, title: 'Flow Control', existingId: '', parentId: '' }
  await $.prompt.submit(typed('what is flow control?'))
  await settle()
  expect(Object.keys(graph())).toEqual(['backpressure'])
  expect(graph().backpressure.questions).toBe(2)

  await $.session.start(start)
  await $.command.run({ command: 'concepts', args: 'backpressure', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as never)
  await settle()
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'what is flow control?' })).toBeDefined()
  await ui.unmount()
})

test('a write from another session is kept', async ($, on) => {
  const { w, clock, graph, settle, bump } = world(on)
  await $.session.start(start)
  let isDone = false
  w.onWrite = path => {
    if (isDone || !path.endsWith('graph.json')) return
    isDone = true
    w.files.set(path, JSON.stringify({ version: 1, nodes: { other: { id: 'other', title: 'Other' } } }))
    bump(path)
  }
  const submitted = $.prompt.submit(typed('what is backpressure?'))
  for (let i = 0; i < 10; i++) await clock.advance(60)
  await submitted
  await settle()
  expect(Object.keys(graph()).sort()).toEqual(['backpressure', 'other'])
})

test('a broken index is set aside and rebuilt from the notes', async ($, on) => {
  const note = '---\nid: "mutex"\ntitle: "Mutex"\nsummary: "A lock."\n---\n\n# Mutex\n'
  const { w, clock, graph } = world(on, { [`${DIR}/graph.json`]: '{"nodes": {', [`${DIR}/nodes/mutex.md`]: note })
  const started = $.session.start(start)
  for (let i = 0; i < 8; i++) await clock.advance(60)
  await started
  const ran = $.command.run({ command: 'concepts', args: 'semaphore', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as never)
  for (let i = 0; i < 20; i++) await clock.advance(60)
  await ran
  expect([...w.files.keys()].some(p => p.includes('graph.broken-'))).toBe(true)
  expect(Object.keys(graph()).sort()).toEqual(['mutex', 'semaphore'])
})

test('a draft goes to the chosen session only when Send is pressed', { options: { notesSession: 'My notes' } }, async ($, on) => {
  const { w, settle } = world(on)
  await $.session.start(start)
  await $.prompt.submit(typed('what is backpressure?'))
  await settle()
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'docs' })
  await settle()
  expect(w.sent).toHaveLength(0)
  await ui.press({ key: 'send' })
  await settle()
  expect(w.sent).toHaveLength(1)
  expect(w.sent[0]).toContain('My notes\nConcept draft for the vault')
  expect(w.sent[0]).not.toContain('[[')
  await ui.unmount()
})

test('every view draws', async ($, on) => {
  const { settle } = world(on)
  await $.session.start(start)
  const ui = await $.ui.mount(PANE)
  for (const [key, shown] of [['review', 'Nothing to review'], ['brief', 'A talk-through']] as const) {
    await ui.press({ key })
    await settle()
    expect(await ui.find({ type: 'Text', text: shown })).toBeDefined()
    await ui.press({ key: 'graph' })
  }
  expect(await ui.find({ type: 'Text', text: 'No concepts yet' })).toBeDefined()
  await ui.unmount()
})

test('with no session chosen, a draft can only be saved', async ($, on) => {
  const { w, settle } = world(on)
  await $.session.start(start)
  await $.prompt.submit(typed('what is backpressure?'))
  await settle()
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'docs' })
  await settle()
  expect(await ui.find({ type: 'Button', key: 'send' })).toBeUndefined()
  await ui.press({ key: 'save' })
  await settle()
  expect(w.sent).toHaveLength(0)
  expect(w.files.has('/p/.agent-summaries/concept-backpressure.md')).toBe(true)
  await ui.unmount()
})

const DAY = 86_400_000
const paneOf = (bodyColumns: number, bodyRows = 40) => ({
  ...PANE,
  props: { ...PANE.props, bodyColumns, scroll: { offset: 0, bodyRows } },
})
const indexOf = (...nodes: ReturnType<typeof newNode>[]) => ({
  [`${DIR}/graph.json`]: JSON.stringify({ version: 1, nodes: Object.fromEntries(nodes.map(n => [n.id, n])) }),
})
const propsOf = (one: RenderElement) => ('props' in one ? one.props ?? {} : {}) as Record<string, any>
const childrenOf = (one: RenderElement): (RenderElement | string)[] =>
  'children' in one && Array.isArray(one.children) ? (one.children as (RenderElement | string)[]) : []
// A Button of one string holds it as its label.
const textOf = (one: RenderElement | string): string =>
  typeof one === 'string' ? one : childrenOf(one).map(textOf).join('') || String(propsOf(one).label ?? '')
const all = (one: RenderElement | string): RenderElement[] =>
  typeof one === 'string' ? [] : [one, ...childrenOf(one).flatMap(all)]

// A small project: each sign once, a deep branch, and titles two columns a letter.
function sample() {
  const now = Date.now()
  const base = { summary: 'What it is.', visited: now - 3 * DAY }
  const later = { level: 1, due: now + 2 * DAY }
  return [
    { ...newNode('Tensor network', {}, 1), ...base, review: later, visited: now },
    { ...newNode('Contraction order', { parent: 'tensor-network' }, 2), ...base, review: { level: 0, due: now - DAY } },
    { ...newNode('矩陣乘積態與它的許多用途以及一些更長的說明文字', { parent: 'contraction-order' }, 3), ...base, isUnclear: true },
    { ...newNode('Slicing', { parent: 'contraction-order' }, 4), ...base, open: ['When to stop'], review: { level: 0, due: now - DAY } },
  ]
}

test('at any width the list keeps its lines, signs and last column inside the pane', async ($, on) => {
  world(on, indexOf(...sample()))
  await $.session.start(start)
  for (const columns of [36, 40, 60, 100]) {
    const ui = await $.ui.mount(paneOf(columns))
    const rows = all(await ui.drawn()).filter(one => one.type === 'Box' && String(propsOf(one).key).startsWith('row-'))
    expect(rows.map(row => textOf(row).replace(/^(.*?)(due|unclear|now|3d)$/, (_, __, end) => `${textOf(row).slice(0, 7)}|${end}`))).toEqual([
      '✓ ▾Tens|now', '● └─▾Co|due', '?   ├──|unclear', '?   └──|due',
    ])
    for (const row of rows) {
      const parts = childrenOf(row)
      const card = all(parts.at(-1)!).find(one => propsOf(one).width)!
      const before = parts.slice(0, -1).reduce((sum, part) => sum + columnsOf(textOf(part)), 0)
      // One column of the title's button is its mark, and one is the scrollbar's.
      expect(before + 1 + propsOf(card).width + 1).toBe(columns)
    }
    await ui.unmount()
  }
})

test('the header names the views, marks the open one and fits', async ($, on) => {
  const { settle } = world(on, indexOf(...sample()))
  await $.session.start(start)
  for (const columns of [36, 60, 100]) {
    const ui = await $.ui.mount(paneOf(columns))
    for (const [key, heavy] of [['graph', 8], ['brief', 5]] as const) {
      await ui.press({ key })
      await settle()
      const drawn = all(await ui.drawn())
      expect(['graph', 'map', 'review', 'brief'].map(k => textOf(drawn.find(one => one.type === 'Button' && propsOf(one).key === k)!)))
        .toEqual(['Concepts', 'Map', 'Review 2', 'Brief'])
      const line = textOf(drawn.find(one => one.type === 'Text' && textOf(one).includes('━'))!)
      expect(columnsOf(line)).toBe(columns)
      expect(line.match(/━+/)![0]).toHaveLength(heavy)
    }
    await ui.press({ key: 'graph' })
    // The facts it has no room for are left out whole.
    expect((await ui.find({ type: 'Text', text: '2 unclear' })) !== undefined).toBe(columns > 40)
    await ui.unmount()
  }
})

test('a low pane gives its rows to the list, a tall one shows the details in full', async ($, on) => {
  world(on, indexOf(...sample()))
  await $.session.start(start)
  const low = await $.ui.mount(paneOf(36, 8))
  expect(await low.find({ type: 'Text', text: 'What it is.' })).toBeUndefined()
  expect(await low.find({ type: 'Button', key: 'open-slicing' })).toBeDefined()
  // What there is to press stays out of the part that scrolls.
  await low.press({ key: 'brief' })
  const scrolled = all(await low.drawn()).find(one => propsOf(one).overflowY === 'scroll')!
  expect(textOf(scrolled)).not.toContain('Write the brief')
  expect(await low.find({ type: 'Button', key: 'write' })).toBeDefined()
  await low.press({ key: 'graph' })
  await low.unmount()
  const tall = await $.ui.mount(paneOf(60))
  expect(await tall.find({ type: 'Text', text: 'When to stop' })).toBeDefined()
  await tall.press({ key: 'continue' })
  expect(await tall.find({ type: 'Input', key: 'ask' })).toMatchObject({ props: { placeholder: 'Ask about Tensor network' } })
  await tall.unmount()
})

test('300 concepts with full details still draw', async ($, on) => {
  const now = Date.now()
  const ids = Array.from({ length: 300 }, (_, i) => `concept-${i}`)
  const nodes = ids.map((id, i) => ({
    ...newNode(`Concept ${i}`, { parent: i % 10 ? ids[i - 1]! : null }, i),
    summary: 'A sentence of some length that says what this is. '.repeat(12),
    open: ['The first open point', 'The second one', 'And a third'].map(point => point.padEnd(110, ' and more')),
    related: ids.slice(0, 8),
    lastQuestion: 'Why is this so?'.padEnd(190, ' And this?'),
    visited: now - i * DAY,
    review: { level: 2, due: now - DAY },
  }))
  world(on, indexOf(...nodes))
  await $.session.start(start)
  const ui = await $.ui.mount(paneOf(120, 60))
  const keys = (await ui.findAll({ type: 'Button' })).map(one => String(one.key))
  expect(keys.filter(key => key.startsWith('open-'))).toHaveLength(200)
  expect(await ui.find({ type: 'Text', text: '100 more are not shown' })).toBeDefined()
  // Past 100,000 letters the engine leaves the rest of a drawing out.
  expect(textOf(await ui.drawn()).length < 80_000).toBe(true)
  expect(await ui.find({ type: 'Button', key: 'continue' })).toBeDefined()
  await ui.unmount()
})

test('a review counts its way through what is due, and ends', async ($, on) => {
  const { graph, settle } = world(on, indexOf(...sample()))
  await $.session.start(start)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'review' })
  await settle()
  expect(await ui.find({ type: 'Text', text: '1 of 2' })).toBeDefined()
  await ui.input({ key: 'recall', text: 'from memory' })
  await settle()
  // Coming back finds the same question, and asks no new one.
  await ui.press({ key: 'graph' })
  await ui.press({ key: 'review' })
  await settle()
  expect(await ui.find({ type: 'Text', text: 'from memory' })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'grade-got' }))!.text).toContain('Got it · 3d')
  await ui.press({ key: 'grade-got' })
  await settle()
  expect(await ui.find({ type: 'Text', text: '2 of 2' })).toBeDefined()
  await ui.press({ key: 'forgot' })
  await settle()
  expect(await ui.find({ type: 'Text', text: '2 concepts reviewed' })).toBeDefined()
  expect(Object.values(graph()).filter(n => n.review?.due > Date.now())).toHaveLength(3)
  await ui.unmount()
})
