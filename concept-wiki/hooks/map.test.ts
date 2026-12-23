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
const showMap = {
  command: 'concepts', args: 'map', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 },
} as never

// Stands for the engine and for the map's server: `print` is a line from it,
// `told` the lines the mod wrote to it.
function world(on: On) {
  const files = new Map([
    [`${DIR}/graph.json`, JSON.stringify({ version: 1, nodes: { mutex: { id: 'mutex', title: 'Mutex' } } })],
  ])
  const w = { files, argv: [] as string[], told: [] as Record<string, unknown>[], toasts: [] as string[], scrolls: 0, answer: 'A lock.' }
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
  on('model.complete', () =>
    w.answer
      ? { value: { isAnswered: true, text: w.answer, usage } }
      : { value: { isAnswered: false, reason: 'over the limit', usage } } as never)
  on('process.open', (_, e) => {
    w.argv = [...e.argv]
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
  return { w, settle, push, print }
}

const URL = 'http://127.0.0.1:4747/?t=x'

test('a question from the map is answered in its concept, and the terminal stays put', async ($, on) => {
  const { w, settle, print } = world(on)
  await $.session.start(start)
  await $.command.run(showMap)
  await settle()
  await print({ url: URL, ssh: 'ssh' })
  await print({ ask: { id: 'mutex', question: 'why lock?' } })

  expect(w.files.get(`${DIR}/nodes/mutex.md`)).toContain('why lock?')
  expect(w.files.get(`${DIR}/nodes/mutex.md`)).toContain('A lock.')
  expect(w.told).toEqual([
    { id: 'mutex', state: 'answering', reason: '' },
    { id: 'mutex', state: 'saved', reason: '' },
  ])
  expect(w.scrolls).toBe(0)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: URL })).toBeDefined()
  await ui.unmount()
})

test('a failed answer is reported to the map', async ($, on) => {
  const { w, settle, print } = world(on)
  w.answer = ''
  await $.session.start(start)
  await $.command.run(showMap)
  await settle()
  await print({ ask: { id: 'mutex', question: 'why lock?' } })
  expect(w.told.at(-1)).toMatchObject({ id: 'mutex', state: 'failed' })
  expect(w.told.at(-1)!.reason).not.toBe('')
  expect(w.toasts).toEqual([])
})

test('lines that make no sense are passed over, and the map goes on', async ($, on) => {
  const { w, settle, print, push } = world(on)
  await $.session.start(start)
  await $.command.run(showMap)
  await settle()
  const before = [...w.files]
  for (const line of [
    'not json {', 'null', '7', '[]', '{"url":5}', '{"open":{}}', '{"open":"../x"}', '{"ask":"mutex"}', '{"tailnet":3}',
    { ask: { id: 'nothing', question: 'hm?' } },
    { ask: { id: '../../x', question: 'hm?' } },
    { ask: { id: 'constructor', question: 'hm?' } },
    { ask: { id: ['mutex'], question: 'hm?' } },
    { ask: { id: 'mutex', question: 5 } },
    { ask: { id: 'mutex', question: '  ' } },
    { ask: { id: 'mutex', question: 'x'.repeat(20_000) } },
  ]) await print(line)
  expect([...w.files]).toEqual(before)
  expect(w.told).toEqual([])
  expect(w.toasts).toEqual([])

  // A line may come in pieces.
  await push({ stream: 'stdout', text: '{"ask":{"id":"mutex",' })
  await push({ stream: 'stdout', text: '"question":"why?"}}\n' })
  expect(w.told.at(-1)).toMatchObject({ state: 'saved' })
})

test('the map is kept off the tailnet unless the setting is on', async ($, on) => {
  const { w, settle } = world(on)
  await $.session.start(start)
  await $.command.run(showMap)
  await settle()
  expect(w.argv.slice(2)).toEqual([DIR])
})

test('with the setting on, the pane shows the Tailscale link or why there is none', { options: { mapOnTailscale: true } }, async ($, on) => {
  const { w, settle, print, push } = world(on)
  await $.session.start(start)
  await $.command.run(showMap)
  await settle()
  expect(w.argv.slice(2)).toEqual([DIR, '--tailnet'])
  await print({ url: URL, ssh: 'ssh' })
  const ui = await $.ui.mount(PANE)
  await print({ tailnet: { url: '', note: "Tailscale isn't installed." } })
  expect(await ui.find({ type: 'Text', text: "Tailscale isn't installed." })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: URL })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'copy-tailnet' })).toBeUndefined()

  const shared = 'https://machine.example.ts.net:8747/?t=x'
  await print({ tailnet: { url: shared, note: '' } })
  expect(await ui.find({ type: 'Text', text: shared })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'copy-tailnet' })).toBeDefined()

  await push({ exit: { code: 1, signal: null } })
  expect(await ui.find({ type: 'Button', key: 'again' })).toBeDefined()
  await ui.unmount()
})
