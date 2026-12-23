import type { Doc, Grade, MapInfo, Turn, Ui } from '../types'
import { PANE } from './host'
import type { Host } from './host'
import * as ask from './ask'
import { DAY, dueNodes, findNode, newNode, nodeOf, passageOf, plainTerms, schedule, slug } from './graph'
import { changeGraph, folder, loadGraph, patchNode, readTurns, saveNote } from './store'

const stops = new Map<string, AbortController>()
let isMapUp = false

const why = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200)

/** Runs work of its own, clear of the hook that asked for it. */
export function later(io: Host, work: () => Promise<unknown>): void {
  io.clock.after(0, () => {
    void work().catch(error => io.ui.toast(`Concepts: ${why(error)}`))
  })
}

export const go = (io: Host, change: (now: Ui) => Partial<Ui>) =>
  io.state.ui.set(now => ({ ...now, ...change(now) }))

export const openPane = (io: Host) => io.ui.open({ id: PANE, title: 'Concepts', columns: 64, focus: true })

const turn = (role: Turn['role'], text: string, kind: Turn['kind'] = 'chat'): Turn => ({
  role, kind, text, at: new Date().toISOString(),
})

export async function openNode(io: Host, id: string, isBack = false): Promise<void> {
  if (!nodeOf(await io.state.graph.get(), id)) return
  await patchNode(io, id, node => ({ ...node, visited: Date.now() }))
  await io.state.chat.set(() => ({ id, turns: [] }))
  const turns = await readTurns(io, id)
  await io.state.chat.set(now => (now.id === id ? { id, turns } : now))
  await go(io, now => ({
    view: 'chat',
    nodeId: id,
    stack:
      isBack || !now.nodeId || now.nodeId === id || now.view !== 'chat'
        ? now.stack
        : [...now.stack, now.nodeId].slice(-50),
  }))
}

export async function goBack(io: Host): Promise<void> {
  const { stack } = await io.state.ui.get()
  const value = await io.state.graph.get()
  const kept = stack.filter(id => nodeOf(value, id))
  const last = kept.at(-1)
  await go(io, () => (last ? { stack: kept.slice(0, -1) } : { stack: [], view: 'graph', nodeId: null }))
  if (last) await openNode(io, last, true)
}

export type Opening = { title: string; parent?: string | null; quote?: string; question?: string }

/** Opens the concept a title names, making it first when it is new. */
export async function openConcept(io: Host, want: Opening): Promise<string> {
  const session = await io.session.id()
  const now = Date.now()
  let id = ''
  let isNew = false
  // Judged inside the write, so two sessions naming one concept make one node.
  const value = await changeGraph(io, held => {
    const known = findNode(held, want.title)
    isNew = !known
    if (known) {
      id = known.id
      return held
    }
    const node = newNode(want.title, { ...want, session }, now)
    if (!nodeOf(held, node.parent)) node.parent = null
    id = node.id
    return { ...held, nodes: { ...held.nodes, [id]: node } }
  })
  if (isNew) await saveNote(io, id)
  await openNode(io, id)
  const title = nodeOf(value, id)?.title ?? want.title
  const question = want.question?.trim() || (isNew ? `Explain ${title}${want.quote ? ', as it comes up in that passage' : ''}.` : '')
  if (question) {
    const quote = !isNew && want.quote ? `${want.quote.split('\n').map(l => `> ${l}`).join('\n')}\n\n` : ''
    later(io, () => send(io, id, quote + question))
  }
  return title
}

export async function openTerm(io: Host, title: string): Promise<void> {
  const { id, turns } = await io.state.chat.get()
  const { view } = await io.state.ui.get()
  const isChat = view === 'chat'
  await openConcept(io, {
    title,
    parent: isChat ? id : null,
    quote: isChat ? passageOf(turns.map(t => t.text), title) : '',
  })
}

const setLive = (io: Host, id: string, value: { text: string; kind: Turn['kind'] } | null) =>
  io.state.live.set(now => {
    const { [id]: _, ...rest } = now
    return value ? { ...rest, [id]: value } : rest
  })

/**
 * Asks in a concept's chat, and says why when no answer was saved. A question
 * from the browser map is quiet: the terminal neither scrolls nor hears of it.
 */
export async function send(io: Host, id: string, question: string, isQuiet = false): Promise<string> {
  if (Object.hasOwn(await io.state.live.get(), id)) {
    const busy = 'Still answering the last question here.'
    if (!isQuiet) io.ui.toast(busy)
    return busy
  }
  await setLive(io, id, { text: '', kind: 'chat' })
  try {
    await patchNode(io, id, node => ({
      ...node,
      questions: node.questions + 1,
      lastQuestion: question.replace(/^>.*\n?/gm, '').trim().slice(0, 200),
    }))
    const turns = await saveNote(io, id, [turn('user', question)])
    return await reply(io, id, turns, isQuiet)
  } finally {
    await setLive(io, id, null)
  }
}

export async function retry(io: Host, id: string): Promise<void> {
  if (Object.hasOwn(await io.state.live.get(), id)) return
  await setLive(io, id, { text: '', kind: 'chat' })
  try {
    await reply(io, id, await readTurns(io, id))
  } finally {
    await setLive(io, id, null)
  }
}

async function reply(io: Host, id: string, turns: readonly Turn[], isQuiet = false): Promise<string> {
  const node = nodeOf(await io.state.graph.get(), id)
  if (!node) return 'This concept is no longer there.'
  if (!isQuiet) void io.ui.scroll({ to: 'end', in: PANE }).catch(() => undefined)
  const stop = new AbortController()
  stops.set(id, stop)
  const got = await ask
    .answer(io, node, turns, text => setLive(io, id, { text, kind: 'chat' }).then(() => undefined), stop.signal)
    .finally(() => stops.delete(id))
  if (!got.text) {
    if (!isQuiet && got.reason !== 'stopped') io.ui.toast(`No answer for ${node.title}: ${got.reason}`)
    return got.reason || 'no reply'
  }
  const text = got.reason === 'stopped' ? `${got.text}\n\n*(stopped here)*` : got.text
  const after = await saveNote(io, id, [turn('assistant', text)])
  later(io, () => refresh(io, id, after))
  return ''
}

export const stop = (id: string) => stops.get(id)?.abort()

async function refresh(io: Host, id: string, turns: readonly Turn[]): Promise<void> {
  const node = nodeOf(await io.state.graph.get(), id)
  if (!node) return
  const got = await ask.recap(io, node, turns)
  await patchNode(io, id, now => {
    const review = now.review ?? { level: 0, due: Date.now() + DAY }
    if (!got) return { ...now, review }
    const aliases = got.aliases.filter(a => slug(a) !== '' && slug(a) !== now.id)
    return {
      ...now,
      review,
      summary: got.summary,
      open: got.open,
      aliases: [...new Set([...now.aliases, ...aliases])].slice(0, 8),
      related: [...new Set([...now.related, ...got.related])].slice(-8),
    }
  })
  await saveNote(io, id)
}

export async function digInto(io: Host, id: string): Promise<void> {
  const node = nodeOf(await io.state.graph.get(), id)
  if (!node || Object.hasOwn(await io.state.live.get(), id)) return
  await setLive(io, id, { text: '', kind: 'dig' })
  void io.ui.scroll({ to: 'end', in: PANE }).catch(() => undefined)
  try {
    const question = node.lastQuestion || `Where and how does this project use ${node.title}?`
    const got = await ask.dig(io, node, question)
    if (!got.text) {
      io.ui.toast(`Couldn't read the code for ${node.title}: ${got.reason}`)
      return
    }
    const turns = await saveNote(io, id, [
      turn('user', `Dig into the code: ${question}`, 'dig'),
      turn('assistant', got.text, 'dig'),
    ])
    later(io, () => refresh(io, id, turns))
  } finally {
    await setLive(io, id, null)
  }
}

export async function toggleUnclear(io: Host, id: string): Promise<void> {
  await patchNode(io, id, node => ({ ...node, isUnclear: !node.isUnclear }))
  await saveNote(io, id)
}

export async function toMain(io: Host, id: string): Promise<void> {
  const node = nodeOf(await io.state.graph.get(), id)
  if (!node) return
  await io.prompt.fill({ text: `About ${node.title} (${node.summary || 'see my concept notes'}): `, mode: 'append' })
}

export async function startReview(io: Host): Promise<void> {
  const node = dueNodes(await io.state.graph.get(), Date.now())[0]
  await go(io, () => ({ view: 'review' }))
  if (!node) {
    await io.state.review.set(() => ({ now: null }))
    return
  }
  const base = { id: node.id, question: '', answer: '', feedback: '', grade: null }
  await io.state.review.set(() => ({ now: { ...base, isBusy: true } }))
  const question = await ask.reviewQuestion(io, node, await readTurns(io, node.id))
  await io.state.review.set(held =>
    held.now?.id === node.id ? { now: { ...base, question, isBusy: false } } : held,
  )
}

export async function answerReview(io: Host, given: string): Promise<void> {
  const { now } = await io.state.review.get()
  const node = nodeOf(await io.state.graph.get(), now?.id)
  if (!now || !node || now.isBusy || !given.trim()) return
  await io.state.review.set(() => ({ now: { ...now, answer: given, isBusy: true } }))
  const got = await ask.gradeAnswer(io, node, await readTurns(io, node.id), now.question, given)
  await io.state.review.set(() => ({
    now: {
      ...now,
      answer: given,
      isBusy: false,
      grade: got?.grade ?? null,
      feedback: got?.feedback || 'I could not grade that one. Pick how it went.',
    },
  }))
}

/** Saves how a review went, then moves to the next one. */
export async function settleReview(io: Host, grade: Grade): Promise<void> {
  const { now } = await io.state.review.get()
  if (!now) return
  await patchNode(io, now.id, node => ({
    ...node,
    review: schedule(node.review?.level ?? 0, grade, Date.now()),
    isUnclear: grade === 'missed' ? true : node.isUnclear,
  }))
  await saveNote(io, now.id)
  await startReview(io)
}

const EMPTY_DOC: Doc = { nodeId: null, text: '', isBusy: false, note: '' }

export async function showBrief(io: Host): Promise<void> {
  await go(io, () => ({ view: 'brief' }))
  const path = `${await folder(io)}/brief.md`
  const held = await io.state.brief.get()
  if (held.text || held.isBusy || !(await io.fs.exists(path))) return
  const text = await io.fs.read(path)
  await io.state.brief.set(() => ({ ...EMPTY_DOC, text }))
}

export async function makeBrief(io: Host): Promise<void> {
  if ((await io.state.brief.get()).isBusy) return
  await io.state.brief.set(() => ({ ...EMPTY_DOC, isBusy: true }))
  try {
    const got = await ask.writeBrief(io, await loadGraph(io), async text => {
      await io.state.brief.set(now => ({ ...now, text }))
    })
    if (got.text) {
      // Through the index first: that is what makes the folder and its ignore file.
      await changeGraph(io, value => value)
      await io.fs.write(`${await folder(io)}/brief.md`, `${got.text}\n`)
    }
    await io.state.brief.set(() => ({
      ...EMPTY_DOC,
      text: got.text,
      note: got.text ? 'Saved to .concepts/brief.md' : `No brief: ${got.reason}`,
    }))
  } finally {
    await io.state.brief.set(now => ({ ...now, isBusy: false }))
  }
}

export async function draftDocs(io: Host, id: string): Promise<void> {
  const node = nodeOf(await io.state.graph.get(), id)
  if (!node || (await io.state.docs.get()).isBusy) return
  const root = await io.session.root()
  const top = `Concept draft for the vault\nProject: ${root.split('/').at(-1)}\nSession: ${await io.session.id()}\nConcept: ${node.title}\n`
  await io.state.docs.set(() => ({ ...EMPTY_DOC, nodeId: id, isBusy: true }))
  await go(io, () => ({ view: 'docs' }))
  const got = await ask.writeDraft(io, node, await readTurns(io, id), async text => {
    await io.state.docs.set(now => ({ ...now, text: top + text }))
  })
  await io.state.docs.set(() => ({
    nodeId: id,
    isBusy: false,
    text: got.text ? top + plainTerms(got.text).replaceAll('$$', '$') : '',
    note: got.text ? '' : `No draft: ${got.reason}`,
  }))
}

export async function sendDocs(io: Host): Promise<void> {
  const held = await io.state.docs.get()
  if (!io.notesSession || !held.text || held.isBusy || held.note.startsWith('Sent')) return
  await io.state.docs.set(now => ({ ...now, isBusy: true }))
  const sent = await io.session
    .send({ to: io.notesSession, text: held.text })
    .catch(error => ({ isDelivered: false as const, reason: why(error) }))
  await io.state.docs.set(now => ({
    ...now,
    isBusy: false,
    note: sent.isDelivered
      ? `Sent to ${io.notesSession}.`
      : `Not sent: ${sent.reason}. You can save the draft instead.`,
  }))
}

export async function saveDocs(io: Host): Promise<void> {
  const held = await io.state.docs.get()
  if (!held.text || held.isBusy || !held.nodeId) return
  const dir = `${await io.session.root()}/.agent-summaries`
  if (!(await io.fs.exists(`${dir}/.gitignore`))) await io.fs.write(`${dir}/.gitignore`, '*\n')
  await io.fs.write(`${dir}/concept-${held.nodeId}.md`, `${held.text}\n`)
  await io.state.docs.set(now => ({ ...now, note: `Saved to .agent-summaries/concept-${held.nodeId}.md` }))
}

export const NO_MAP: MapInfo = { url: '', ssh: '', error: '', tailnet: { url: '', note: '' } }

const MAX_QUESTION = 16 * 1024

export async function showMap(io: Host): Promise<void> {
  await go(io, () => ({ view: 'map' }))
  if (isMapUp) return
  isMapUp = true
  await io.state.map.set(() => ({
    ...NO_MAP,
    tailnet: { url: '', note: io.isMapShared ? 'Starting…' : '' },
  }))
  later(io, async () => {
    let error = 'it stopped'
    try {
      const argv = ['node', `${io.root}/map/server.mjs`, await folder(io), ...(io.isMapShared ? ['--tailnet'] : [])]
      const { token } = await io.process.open({ argv })
      const tell = (value: unknown) => io.process.send({ token, text: `${JSON.stringify(value)}\n` })
      let rest = ''
      for (;;) {
        const piece = await io.process.read({ token })
        if ('exit' in piece) break
        const text = 'text' in piece ? piece.text : ''
        if (piece.stream === 'stderr') {
          error = text.trim().split('\n').at(-1) || error
          continue
        }
        const lines = (rest + text).split('\n')
        rest = lines.pop() ?? ''
        // One bad line is not worth the map.
        for (const line of lines) await hear(io, line, tell).catch(() => undefined)
      }
    } catch (failed) {
      error = why(failed)
    } finally {
      isMapUp = false
      await io.state.map.set(() => ({ ...NO_MAP, error }))
    }
  })
}

const fieldsOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
const str = (value: unknown): string => (typeof value === 'string' ? value : '')

/** Acts on one line from the map's server, none of it taken on trust. */
async function hear(io: Host, line: string, tell: (value: unknown) => Promise<unknown>): Promise<void> {
  const said = fieldsOf(JSON.parse(line))
  if (str(said.url)) {
    await io.state.map.set(now => ({ ...now, url: str(said.url), ssh: str(said.ssh), error: '' }))
  }
  if (said.tailnet) {
    const { url, note } = fieldsOf(said.tailnet)
    await io.state.map.set(now => ({ ...now, tailnet: { url: str(url), note: str(note) } }))
  }
  if (str(said.open) && nodeOf(await loadGraph(io), str(said.open))) await openNode(io, str(said.open))
  if (said.ask) {
    const { id, question } = fieldsOf(said.ask)
    // Not awaited: the map goes on while the answer is written.
    later(io, () => answerMap(io, str(id), str(question).trim(), tell))
  }
}

async function answerMap(
  io: Host,
  id: string,
  question: string,
  tell: (value: unknown) => Promise<unknown>,
): Promise<void> {
  if (!question || question.length > MAX_QUESTION || !nodeOf(await loadGraph(io), id)) return
  const report = (state: string, reason = '') => tell({ id, state, reason }).catch(() => undefined)
  await report('answering')
  const failed = await send(io, id, question, true).catch(why)
  await report(failed ? 'failed' : 'saved', failed)
}
