import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { linksTo, lossOf, newNode, withNode, withoutNode } from './graph'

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
const GRAPH = `${DIR}/graph.json`
const TRASH = `${DIR}/trash/`
const start = { cwd: '/p', surface: 'terminal' as const, isInteractive: true }
const run = (args: string) =>
  ({ command: 'concepts', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } }) as never
const noteOf = (id: string) => `${DIR}/nodes/${id}.md`

const DAY = 86_400_000
// Mutex is under Locks, has two under it, and Channel is related to it.
const sample = () => [
  { ...newNode('Locks', {}, 1), summary: 'Locks.', visited: 1 },
  {
    ...newNode('Mutex', { parent: 'locks', quote: 'the lock' }, 2), summary: 'One at a time.', visited: 9, questions: 3,
    related: ['channel'], aliases: ['Lock'], isUnclear: true, review: { level: 2, due: Date.now() - DAY },
  },
  { ...newNode('Poisoning', { parent: 'mutex' }, 3), visited: 2 },
  { ...newNode('Deadlock', { parent: 'mutex' }, 4), visited: 3 },
  { ...newNode('Channel', {}, 5), related: ['mutex', 'locks'], visited: 4 },
]
const MUTEX = '---\nid: "mutex"\ntitle: "Mutex"\ncreated: 2\n---\n\n# Mutex\n\nA line of my own.\n\n<!-- concept-wiki:user chat now -->\n### You\n\nwhy lock?\n\n<!-- concept-wiki:assistant chat now -->\n### Claude\n\nSee [[Deadlock]].\n'

/**
 * Stands for the engine, with the project's files in memory and the map's server as in
 * map.test.ts. `on.change` runs before each change of a file and may throw; `hold` keeps
 * answers waiting.
 */
function world(on: On, nodes = sample()) {
  const files = new Map([[GRAPH, JSON.stringify({ version: 1, nodes: Object.fromEntries(nodes.map(n => [n.id, n])) })], [noteOf('mutex'), MUTEX]])
  const versions = new Map<string, number>()
  let count = 1
  const version = (path: string) => (files.has(path) ? (versions.get(path) ?? 1) : 0)
  const w = {
    files, told: [] as any[], toasts: [] as string[], answer: 'A lock.', dug: '', isBroken: false,
    hold: undefined as Promise<void> | undefined, change: undefined as ((kind: string, path: string) => void) | undefined,
    set(path: string, text: string) {
      files.set(path, text)
      versions.set(path, ++count)
    },
  }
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
  on('ui.scroll', () => ({}))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) || [...files.keys()].some(p => p.startsWith(`${e.path}/`)) }))
  on('fs.stat', (_, e) => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false, version: version(e.path) } }))
  on('fs.read', (_, e) => {
    if (!files.has(e.path)) throw new Error('ENOENT')
    return { value: files.get(e.path)! }
  })
  on('fs.copy', (_, e) => {
    w.set(e.to, files.get(e.from) ?? '')
    return { value: undefined }
  })
  on('fs.list', (_, e) => ({
    value: [...files.keys()].filter(p => p.startsWith(`${e.path}/`))
      .map(p => ({ name: p.slice(e.path!.length + 1), kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false })),
  }))
  on('fs.write', (_, e) => {
    w.change?.('write', e.path)
    if (e.ifVersion !== undefined && e.ifVersion !== version(e.path)) return { value: { isSet: false, version: version(e.path) } }
    w.set(e.path, e.text)
    return { value: { isSet: true, version: version(e.path) } }
  })
  on('fs.remove', (_, e) => {
    w.change?.('remove', e.path)
    if (!files.has(e.path)) throw new Error('ENOENT')
    if (e.ifVersion !== undefined && e.ifVersion !== version(e.path)) return { value: { isDeleted: false, version: version(e.path) } }
    files.delete(e.path)
    return { value: { isDeleted: true, version: 0 } }
  })
  const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  on('model.complete', async (_, e) => {
    const isCard = e.prompt?.includes('Update the wiki card')
    if (!isCard) await w.hold
    const text = isCard ? JSON.stringify({ summary: 'New.', aliases: [], related: ['channel'], open: [] }) : w.answer
    return text ? { value: { isAnswered: true, text, usage } } : { value: { isAnswered: false, reason: 'aborted', usage } } as never
  })
  on('process.run', async () => {
    await w.hold
    return { value: { exitCode: 0, stdout: w.dug, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('process.open', () => ({ value: { pid: 1 } }))
  on('process.read', async () => {
    while (!queue.length) await new Promise<void>(resolve => { wake = resolve })
    return { value: queue.shift() as { stream: 'stdout'; text: string } }
  })
  on('process.send', (_, e) => {
    w.told.push(JSON.parse(e.text))
    return { value: undefined }
  })
  const settle = async (ms = 1) => {
    for (let i = 0; i < 24; i++) await clock.advance(ms)
  }
  const print = async (line: unknown) => {
    queue.push({ stream: 'stdout', text: `${JSON.stringify(line)}\n` })
    wake()
    await settle(60)
  }
  const graph = () => JSON.parse(files.get(GRAPH)!).nodes as Record<string, any>
  const trash = () => [...files.keys()].filter(path => path.startsWith(TRASH))
  /** Another session deletes it: the files change, and nobody says so here. */
  const elsewhere = (id: string) => {
    const { [id]: _, ...rest } = graph()
    w.set(GRAPH, JSON.stringify({ version: 1, nodes: rest }))
    files.delete(noteOf(id))
  }
  return { w, settle, print, graph, trash, elsewhere }
}
const hold = () => {
  let go = () => {}
  return { until: new Promise<void>(resolve => { go = resolve }), go: () => go() }
}

/** A session with the pane open on a concept. */
async function reading($: any, on: On, id = 'mutex', nodes = sample()) {
  const at = world(on, nodes)
  await $.session.start(start)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: `open-${id}` })
  await at.settle()
  const press = async (key: string, ms?: number) => {
    await ui.press({ key })
    await at.settle(ms)
  }
  const has = async (key: string, type = 'Button') => (await ui.find({ type, key })) !== undefined
  return {
    ...at, ui, press, has,
    home: async () => press((await has('graph')) ? 'graph' : 'back'),
    says: async (text: string) => (await ui.find({ type: 'Text', text })) !== undefined,
    remove: async () => {
      await press('remove')
      await press('delete', 60)
    },
  }
}

test('what a concept led to and came from is kept, but for its own links', () => {
  const nodes = sample()
  const graph = { version: 1 as const, nodes: Object.fromEntries(nodes.map(n => [n.id, n])) }
  const links = linksTo(graph, 'mutex')
  expect(links).toEqual({ children: ['poisoning', 'deadlock'], relatedBy: ['channel'] })
  const left = withoutNode(graph, 'mutex')
  expect(Object.values(left.nodes).map(n => [n.id, n.parent, n.related])).toEqual([
    ['locks', null, []], ['poisoning', 'locks', []], ['deadlock', 'locks', []], ['channel', null, ['locks']],
  ])
  const back = withNode(left, graph.nodes.mutex!, links)
  expect(back.nodes.mutex).toEqual(graph.nodes.mutex)
  expect([back.nodes.poisoning, back.nodes.deadlock]).toEqual([graph.nodes.poisoning, graph.nodes.deadlock])
  expect(back.nodes.channel!.related).toEqual(['locks', 'mutex'])
  // Without what is gone by then.
  const alone = withNode({ version: 1, nodes: { deadlock: left.nodes.deadlock! } }, graph.nodes.mutex!, links)
  expect(Object.values(alone.nodes).map(n => [n.id, n.parent, n.related])).toEqual([['deadlock', 'mutex', []], ['mutex', null, []]])
  // A loop of parents leaves none that is its own.
  const loop = { a: newNode('A', { parent: 'b' }, 1), b: newNode('B', { parent: 'a' }, 2), c: newNode('C', { parent: 'c' }, 3) }
  expect(withoutNode({ version: 1, nodes: loop }, 'a').nodes.b!.parent).toBeNull()
  expect(Object.keys(withoutNode({ version: 1, nodes: loop }, 'c').nodes)).toEqual(['a', 'b'])
  expect(lossOf(graph, graph.nodes.mutex!)).toBe('Its 3 questions and their answers go with it. The 2 concepts under it stay, under Locks.')
  expect(lossOf(graph, graph.nodes.channel!)).toBe('No question was asked in it.')
})

test('Delete asks once, moves the concept to the trash, and Undo puts all of it back', async ($, on) => {
  const m = await reading($, on)
  const before = m.graph()
  const note = m.w.files.get(noteOf('mutex'))
  await m.press('remove')
  expect([await m.says('Delete Mutex?'), await m.says('Its 3 questions'), await m.has('dig')]).toEqual([true, true, false])
  await m.press('keep')
  expect([await m.has('delete'), await m.has('remove'), m.graph()]).toEqual([false, true, before])

  await m.remove()
  expect(Object.keys(m.graph())).toEqual(['locks', 'poisoning', 'deadlock', 'channel'])
  expect([m.graph().poisoning.parent, m.graph().channel.related]).toEqual(['locks', ['locks']])
  expect(m.w.files.has(noteOf('mutex'))).toBe(false)
  expect(m.trash()).toHaveLength(1)
  // The note is there word for word, with what else it takes.
  const copy = m.w.files.get(m.trash()[0]!)!
  expect(copy).toContain('A line of my own.')
  expect(copy).toContain('links: {"children":["poisoning","deadlock"],"relatedBy":["channel"]}')
  expect([await m.has('open-locks'), await m.has('open-mutex'), await m.says('Deleted Mutex')]).toEqual([true, false, true])

  await m.press('undo')
  expect(await m.ui.find({ type: 'Input', key: 'ask' })).toMatchObject({ props: { placeholder: 'Ask about Mutex' } })
  const { visited, ...back } = m.graph().mutex
  expect({ ...back, visited: before.mutex.visited }).toEqual(before.mutex)
  expect([m.graph().poisoning.parent, m.graph().deadlock.parent, m.graph().channel.related]).toEqual(['mutex', 'mutex', ['locks', 'mutex']])
  expect(m.w.files.get(noteOf('mutex'))!.split('---\n')[2]).toBe(note!.split('---\n')[2])
  expect(m.trash()).toEqual([])
  await m.home()
  expect(await m.has('undo')).toBe(false)
  expect(m.w.toasts).toEqual([])
  await m.ui.unmount()
})

test('Back and the review do not lead to a deleted concept', async ($, on) => {
  const m = await reading($, on, 'locks', sample().map(n => ({ ...n, summary: 'What it is.', review: { level: 0, due: Date.now() - DAY } })))
  // The review is at one, and its question is there.
  await m.home()
  await m.press('review')
  const first = Object.values(m.graph()).find(n => n.title === 'Locks')!
  expect(await m.says(first.title)).toBe(true)
  await m.press('reread')
  // Through the one that goes to another.
  await m.home()
  await m.press('open-mutex')
  await m.press('up-locks')
  await m.remove()
  expect(await m.has('undo')).toBe(true)
  await m.press('open-deadlock')
  await m.press('back')
  expect(await m.has('open-deadlock')).toBe(true)
  await m.press('review')
  expect([await m.says('Locks'), await m.has('recall', 'Input')]).toEqual([false, true])
  await m.ui.unmount()
})

test('an answer that is being written is stopped first, and what there is of it goes along', async ($, on) => {
  const m = await reading($, on)
  const held = hold()
  m.w.hold = held.until
  await m.ui.input({ key: 'ask', text: 'and now?' })
  await m.settle()
  expect(await m.has('stop')).toBe(true)
  await m.press('remove')
  await m.ui.press({ key: 'delete' })
  await m.settle()
  // Nothing is deleted before it has ended.
  expect([Object.keys(m.graph()).includes('mutex'), m.trash()]).toEqual([true, []])
  held.go()
  await m.settle(60)
  expect(Object.keys(m.graph())).not.toContain('mutex')
  const copy = m.w.files.get(m.trash()[0]!)!
  for (const part of ['and now?', 'questions: 4']) expect(copy).toContain(part)
  await m.settle(60)
  expect([m.w.files.has(noteOf('mutex')), Object.keys(m.graph()).includes('mutex'), m.trash().length]).toEqual([false, false, 1])
  await m.ui.unmount()
})

test('what comes too late brings back neither the concept nor its note', async ($, on) => {
  const m = await reading($, on)
  // The code is read for minutes, and can't be stopped.
  const held = hold()
  m.w.hold = held.until
  m.w.dug = 'It is at src/lib.rs:4.'
  await m.press('dig')
  await m.remove()
  const { size } = m.w.files
  // A new one takes the name meanwhile.
  await $.command.run(run('mutex'))
  await m.settle()
  const created = m.graph().mutex.created
  held.go()
  await m.settle(60)
  expect([m.graph().mutex.created, m.w.files.size]).toEqual([created, size + 1])
  expect(m.w.files.get(noteOf('mutex'))).not.toContain('src/lib.rs')
  expect(m.w.files.get(noteOf('mutex'))).not.toContain('why lock?')
  // The deleted one stays where it is.
  await m.home()
  await m.press('undo')
  expect(m.w.toasts.at(-1)).toBe('There is a new concept called Mutex. The deleted one stays in .concepts/trash.')
  expect([m.graph().mutex.created, m.trash().length]).toEqual([created, 1])
  await m.ui.unmount()
})

test('a concept that another session deletes is not written again from here', async ($, on) => {
  const m = await reading($, on)
  const held = hold()
  m.w.hold = held.until
  await m.ui.input({ key: 'ask', text: 'and now?' })
  await m.settle()
  m.elsewhere('mutex')
  held.go()
  await m.settle(60)
  expect([m.w.files.has(noteOf('mutex')), Object.keys(m.graph()).includes('mutex')]).toEqual([false, false])
  expect(m.w.toasts).toEqual(['This concept was deleted.'])
  // The pane goes back to the list by itself.
  expect(await m.has('open-locks')).toBe(true)

  // Of one that it still shows, each press finds out.
  for (const act of [() => m.press('unclear'), () => m.ui.input({ key: 'ask', text: 'why?' }), () => m.remove()]) {
    const [id] = Object.keys(m.graph())
    await m.home()
    await m.press(`open-${id}`)
    m.elsewhere(id!)
    await act()
    await m.settle(60)
    expect([m.w.files.has(noteOf(id!)), Object.keys(m.graph()).includes(id!), await m.has('unclear')]).toEqual([false, false, false])
  }
  expect(m.trash()).toEqual([])
  await m.ui.unmount()
})

test('a turn that is saved while the concept is deleted goes to the trash with it', async ($, on) => {
  const m = await reading($, on)
  // Another session adds to the note between the copy and the removal.
  m.w.change = (kind, path) => {
    if (kind !== 'write' || path !== GRAPH) return
    m.w.change = undefined
    m.w.set(noteOf('mutex'), `${MUTEX}\n<!-- concept-wiki:user chat later -->\n### You\n\njust in time\n`)
  }
  await m.remove()
  expect(m.w.files.has(noteOf('mutex'))).toBe(false)
  expect(m.w.files.get(m.trash()[0]!)).toContain('just in time')
  await m.press('undo')
  expect(m.w.files.get(noteOf('mutex'))).toContain('just in time')
  await m.ui.unmount()
})

test('cut short at any write, deleting and undoing lose nothing', async ($, on) => {
  const m = await reading($, on)
  const isWhole = () => {
    const kept = [noteOf('mutex'), ...m.trash()].filter(path => m.w.files.get(path)?.includes('why lock?'))
    // In the index with its note, or in the trash with all it takes.
    return kept.length > 0 && (m.graph().mutex ? kept.includes(noteOf('mutex')) : kept.some(path => path.startsWith(TRASH)))
  }
  // The engine passes over what a hook throws, so each look is kept for the end.
  const looks: boolean[] = []
  let cuts = 0
  const cutAt = (nth: number) => {
    let left = nth
    m.w.change = () => {
      looks.push(isWhole())
      if (left-- > 0) return
      cuts++
      throw new Error('cut')
    }
  }
  const at = [...m.w.files]
  for (const from of ['delete', 'undo'] as const) {
    for (let nth = 0; nth < 5; nth++) {
      m.w.change = undefined
      m.w.files.clear()
      for (const [path, text] of at) m.w.set(path, text)
      await $.command.run(run(''))
      await m.settle()
      await m.press('open-mutex')
      await m.press('remove')
      if (from === 'undo') await m.press('delete', 60)
      cutAt(nth)
      await m.press(from, 60)
      expect(isWhole()).toBe(true)
    }
  }
  expect(looks).not.toContain(false)
  // Both take three changes, and each was cut.
  expect(cuts > 6).toBe(true)
  await m.ui.unmount()
})

test('nothing in the trash is written over, and a broken index is rebuilt without it', async ($, on) => {
  const m = await reading($, on)
  await m.remove()
  const [first] = m.trash()
  const text = m.w.files.get(first!)
  // Its next name is taken as well.
  const stamp = Number(/\.(\d+)\.md$/.exec(first!)![1])
  for (let i = 1; i < 60; i++) m.w.set(`${TRASH}mutex.${stamp + i}.md`, 'older')
  await $.command.run(run('mutex'))
  await m.settle()
  await m.remove()
  expect(m.w.files.get(first!)).toBe(text)
  expect([...m.w.files.values()].filter(one => one === 'older')).toHaveLength(59)
  expect(m.trash()).toHaveLength(61)

  m.w.set(noteOf('locks'), '---\nid: "locks"\ntitle: "Locks"\n---\n')
  m.w.set(GRAPH, '{"nodes": {')
  const ran = $.command.run(run('channel'))
  await m.settle(60)
  await ran
  expect(Object.keys(m.graph()).sort()).toEqual(['channel', 'locks'])
  await m.ui.unmount()
})

test('a note left behind is put in the trash when a new concept takes its name', async ($, on) => {
  const m = await reading($, on)
  // As when a session ended just before it removed the note.
  const { mutex: _, ...rest } = m.graph()
  m.w.set(GRAPH, JSON.stringify({ version: 1, nodes: rest }))
  await $.command.run(run('mutex'))
  await m.settle()
  expect(m.w.files.get(noteOf('mutex'))).not.toContain('why lock?')
  expect(m.w.files.get(m.trash()[0]!)).toContain('why lock?')
  await m.ui.unmount()
})

test('the map deletes a concept and puts it back, and names no other file', async ($, on) => {
  const m = await reading($, on)
  void $.command.run(run('map'))
  await m.settle()
  await m.print({ address: { local: 'http://127.0.0.1:4747/', machine: 'server', tailscale: 'off', far: 'never' } })
  await m.home()
  await m.press('open-mutex')
  m.w.told = []
  await m.print({ remove: { job: 'a', id: 'mutex' } })
  const { made } = m.w.told[0]!
  expect(made).toEqual({ job: 'a', id: 'mutex', stamp: made.stamp })
  expect(m.trash()).toEqual([`${TRASH}mutex.${made.stamp}.md`])
  // The pane was on it, and has the same offer.
  expect(await m.has('undo')).toBe(true)
  const files = [...m.w.files]
  m.w.told = []
  await m.print({ remove: { job: 'b', id: 'mutex' } })
  for (const id of ['../nodes/locks', '../../secret', 'constructor', '', 7, 'Mutex']) {
    await m.print({ remove: { job: 'c', id } })
    await m.print({ restore: { job: 'c', id, stamp: made.stamp } })
  }
  for (const stamp of [0, 1.5, `${made.stamp}/../x`, '', null, {}]) await m.print({ restore: { job: 'c', id: 'mutex', stamp } })
  expect(m.w.told.every(one => one.made.reason && !one.made.id)).toBe(true)
  expect(m.w.told).toHaveLength(19)
  expect([...m.w.files]).toEqual(files)

  m.w.told = []
  await m.print({ restore: { job: 'd', id: 'mutex', stamp: made.stamp } })
  expect(m.w.told).toEqual([{ made: { job: 'd', id: 'mutex' } }])
  expect([m.graph().deadlock.parent, m.trash()]).toEqual(['mutex', []])
  // The terminal stays where it is, and has nothing to undo any more.
  expect([await m.has('undo'), await m.has('open-mutex')]).toEqual([false, true])
  await m.ui.unmount()
})
