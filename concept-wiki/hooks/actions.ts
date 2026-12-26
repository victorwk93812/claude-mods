import type { Deleted, Doc, Grade, MapInfo, Turn, Ui } from '../types'
import { PANE } from './host'
import type { Host } from './host'
import * as ask from './ask'
import { DAY, dueNodes, findNode, newNode, nodeOf, passageOf, plainTerms, schedule, slug } from './graph'
import { changeGraph, clearNote, deleteNode, folder, loadGraph, patchNode, readTurns, restoreNode, saveNote } from './store'
import { hasLinks, inChat, nameIn, notSeen, phoneAddress, trustedInChat } from './ways'
import type { Pass } from './ways'

const stops = new Map<string, AbortController>()

const why = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200)

// A crash of Node ends in its version, below the error's own line, its stack and its fields.
const ERROR_LINE = /^[\w.]*(?: \[)?\w*(?:Error|Exception)\b/
const NO_REASON = /^(?:Node\.js v|\(Use `node )/
/** The line that says what went wrong, of all that a script of Node's wrote; '' when none does. */
function reasonIn(written: string): string {
  const lines = written.split('\n').map(line => line.trimEnd()).filter(line => line && !NO_REASON.test(line))
  return (lines.findLast(line => ERROR_LINE.test(line)) ?? lines.at(-1) ?? '').trim().slice(0, 200)
}

/** Runs work of its own, clear of the hook that asked for it. */
export function later(io: Host, work: () => Promise<unknown>): void {
  io.clock.after(0, () => {
    void work().catch(error => io.ui.toast(`Concepts: ${why(error)}`))
  })
}

export const go = (io: Host, change: (now: Ui) => Partial<Ui>) =>
  io.state.ui.set(now => ({ ...now, ...change(now) }))

/** Folds a part of the map's view out or in. What comes out is brought into sight. */
export async function fold(io: Host, part: string): Promise<void> {
  const isOpen = (await io.state.ui.get()).opened.includes(part)
  await go(io, ({ opened }) => ({ opened: isOpen ? opened.filter(one => one !== part) : [...opened, part] }))
  if (!isOpen) void io.ui.scroll({ to: { key: `out-${part}` }, in: PANE }).catch(() => undefined)
}

export const openPane = (io: Host) => io.ui.open({ id: PANE, title: 'Concepts', columns: 64, focus: true })

const turn = (role: Turn['role'], text: string, kind: Turn['kind'] = 'chat'): Turn => ({
  role, kind, text, at: new Date().toISOString(),
})

export async function openNode(io: Host, id: string, isBack = false): Promise<void> {
  if (!nodeOf(await io.state.graph.get(), id)) return
  const value = await patchNode(io, id, node => ({ ...node, visited: Date.now() }))
  // Another session may have deleted it.
  if (!nodeOf(value, id)) return void (await go(io, () => ({ view: 'graph', nodeId: null, stack: [] })))
  await io.state.chat.set(() => ({ id, turns: [] }))
  const turns = await readTurns(io, id)
  await io.state.chat.set(now => (now.id === id ? { id, turns } : now))
  await go(io, now => ({
    view: 'chat',
    nodeId: id,
    removing: null,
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

type Added = { id: string; title: string; question: string }

/** Finds the concept a title names, making it when it is new, and says what to ask there. */
async function addConcept(io: Host, want: Opening): Promise<Added> {
  const session = await io.session.id()
  const now = Date.now()
  let id = ''
  let isNew = false
  let isFirst = false
  // Judged inside the write, so two sessions naming one concept make one node.
  const value = await changeGraph(io, held => {
    const known = findNode(held, want.title)
    isNew = !known
    isFirst = Object.keys(held.nodes).length === 0
    if (known) {
      id = known.id
      return held
    }
    const node = newNode(want.title, { ...want, session }, now)
    if (!nodeOf(held, node.parent)) node.parent = null
    id = node.id
    return { ...held, nodes: { ...held.nodes, [id]: node } }
  })
  const made = nodeOf(value, id)
  if (isNew && made) {
    await clearNote(io, made)
    await saveNote(io, id)
  }
  // As at the start of a session, had there been a concept then.
  if (isFirst && io.isMapAuto) later(io, () => startMap(io, true))
  const title = made?.title ?? want.title
  const question = want.question?.trim() || (isNew ? `Explain ${title}${want.quote ? ', as it comes up in that passage' : ''}.` : '')
  const quote = question && !isNew && want.quote ? `${want.quote.split('\n').map(l => `> ${l}`).join('\n')}\n\n` : ''
  return { id, title, question: quote + question }
}

/** Opens the concept a title names in the pane, making it first when it is new. */
export async function openConcept(io: Host, want: Opening): Promise<string> {
  const { id, title, question } = await addConcept(io, want)
  await openNode(io, id)
  if (question) later(io, () => send(io, id, question))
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

type OnText = (text: string) => void

const GONE = 'This concept was deleted.'
function gone(io: Host, onText?: OnText): string {
  if (!onText) io.ui.toast(GONE)
  return GONE
}

/**
 * Asks in a concept's chat, and says why when no answer was saved. A question
 * from the browser map gives `onText`, which hears the reply as it is written;
 * the terminal then neither scrolls nor shows a toast.
 */
export async function send(io: Host, id: string, question: string, onText?: OnText): Promise<string> {
  if (Object.hasOwn(await io.state.live.get(), id)) {
    const busy = 'Still answering the last question here.'
    if (!onText) io.ui.toast(busy)
    return busy
  }
  await setLive(io, id, { text: '', kind: 'chat' })
  try {
    const value = await patchNode(io, id, node => ({
      ...node,
      questions: node.questions + 1,
      lastQuestion: question.replace(/^>.*\n?/gm, '').trim().slice(0, 200),
    }))
    const turns = await saveNote(io, id, [turn('user', question)], nodeOf(value, id)?.created)
    if (!turns.length) return gone(io, onText)
    return await reply(io, id, turns, onText)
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

async function reply(io: Host, id: string, turns: readonly Turn[], onText?: OnText): Promise<string> {
  const node = nodeOf(await io.state.graph.get(), id)
  if (!node) return gone(io, onText)
  if (!onText) void io.ui.scroll({ to: 'end', in: PANE }).catch(() => undefined)
  const stop = new AbortController()
  stops.set(id, stop)
  const got = await ask
    .answer(io, node, turns, async text => {
      onText?.(text)
      await setLive(io, id, { text, kind: 'chat' })
    }, stop.signal)
    .finally(() => stops.delete(id))
  if (!got.text) {
    if (!onText && got.reason !== 'stopped') io.ui.toast(`No answer for ${node.title}: ${got.reason}`)
    return got.reason || 'no reply'
  }
  const text = got.reason === 'stopped' ? `${got.text}\n\n*(stopped here)*` : got.text
  const after = await saveNote(io, id, [turn('assistant', text)], node.created)
  if (!after.length) return got.reason === 'stopped' ? GONE : gone(io, onText)
  later(io, () => refresh(io, id, after, node.created))
  return ''
}

export const stop = (id: string) => stops.get(id)?.abort()

async function refresh(io: Host, id: string, turns: readonly Turn[], created: number): Promise<void> {
  const node = nodeOf(await io.state.graph.get(), id)
  if (node?.created !== created) return
  const got = await ask.recap(io, node, turns)
  await patchNode(io, id, (now, value) => {
    const review = now.review ?? { level: 0, due: Date.now() + DAY }
    if (!got) return { ...now, review }
    const aliases = got.aliases.filter(a => slug(a) !== '' && slug(a) !== now.id)
    return {
      ...now,
      review,
      summary: got.summary,
      open: got.open,
      aliases: [...new Set([...now.aliases, ...aliases])].slice(0, 8),
      // One of them may have been deleted while this was written.
      related: [...new Set([...now.related, ...got.related])].filter(one => nodeOf(value, one)).slice(-8),
    }
  }, created)
  await saveNote(io, id, [], created)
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
    ], node.created)
    if (turns.length) later(io, () => refresh(io, id, turns, node.created))
  } finally {
    // Deleted meanwhile, its name may be another's, with an answer of its own.
    if ((await io.state.live.get())[id]?.kind === 'dig') await setLive(io, id, null)
  }
}

const STOP_MS = 3000
/** Ends the answer that is being written, and waits until what there is of it is saved. */
async function stopAnswer(io: Host, id: string): Promise<void> {
  // Asked again, as it may not have begun when it is stopped the first time.
  for (let waited = 0; waited < STOP_MS && (await io.state.live.get())[id]?.kind === 'chat'; waited += 50) {
    stop(id)
    await io.clock.sleep(50)
  }
}

/** Moves a concept to the trash. Undefined when it was gone already. */
async function removeConcept(io: Host, id: string): Promise<Deleted | undefined> {
  await stopAnswer(io, id)
  const deleted = await deleteNode(io, id)
  // Reading the code can't be stopped. What comes of it is dropped.
  await setLive(io, id, null)
  const { now } = await io.state.review.get()
  const isReviewed = now?.id === id
  if (isReviewed) await io.state.review.set(() => ({ now: null }))
  await io.state.chat.set(held => (held.id === id ? { id: '', turns: [] } : held))
  const { view, reviewed } = await io.state.ui.get()
  await go(io, held => ({
    stack: held.stack.filter(one => one !== id),
    removing: held.removing === id ? null : held.removing,
    ...(deleted && { deleted }),
    ...(held.nodeId === id && { nodeId: null, ...(held.view === 'chat' && { view: 'graph' as const, stack: [] }) }),
  }))
  if (isReviewed && view === 'review') later(io, () => startReview(io, reviewed))
  return deleted
}

/** Asks once whether to delete the concept, or with null no longer does. */
export async function askRemoval(io: Host, id: string | null): Promise<void> {
  await go(io, () => ({ removing: id }))
  if (id) point(io, 'keep')
}

/** Deletes a concept from the pane, which then offers to undo it. */
export async function remove(io: Host, id: string): Promise<void> {
  if (await removeConcept(io, id)) point(io, 'undo')
}

/** Puts a concept back. Says why when it can't. */
async function restoreConcept(io: Host, id: string, stamp: number): Promise<string> {
  const failed = await restoreNode(io, id, stamp)
  if (!failed) await go(io, ({ deleted }) => ({ deleted: deleted?.id === id && deleted.stamp === stamp ? null : deleted }))
  return failed
}

export async function undo(io: Host): Promise<void> {
  const { deleted } = await io.state.ui.get()
  if (!deleted) return
  const failed = await restoreConcept(io, deleted.id, deleted.stamp)
  if (failed) io.ui.toast(failed)
  else await openNode(io, deleted.id)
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

/** Puts the keys on what comes next, if the pane has them: nothing is taken from the prompt. */
const point = (io: Host, key: string) => void io.ui.focus({ requestId: PANE, key }).catch(() => undefined)

/** Goes on with the review that is open, if its concept is still due, else starts one. */
export async function openReview(io: Host): Promise<void> {
  const { now } = await io.state.review.get()
  const isDue = dueNodes(await io.state.graph.get(), Date.now()).some(node => node.id === now?.id)
  await (isDue ? go(io, () => ({ view: 'review' })) : startReview(io))
}

export async function startReview(io: Host, reviewed = 0): Promise<void> {
  const node = dueNodes(await io.state.graph.get(), Date.now())[0]
  await go(io, () => ({ view: 'review', reviewed }))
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
  point(io, 'recall')
}

export async function answerReview(io: Host, given: string): Promise<void> {
  const { now } = await io.state.review.get()
  const node = nodeOf(await io.state.graph.get(), now?.id)
  if (!now || !node || now.isBusy || !given.trim()) return
  await io.state.review.set(() => ({ now: { ...now, answer: given, isBusy: true } }))
  const got = await ask.gradeAnswer(io, node, await readTurns(io, node.id), now.question, given)
  await io.state.review.set(held => ({
    now: held.now?.id !== now.id ? held.now : {
      ...now,
      answer: given,
      isBusy: false,
      grade: got?.grade ?? null,
      feedback: got?.feedback || 'I could not grade that one. Pick how it went.',
    },
  }))
  void io.ui.scroll({ to: 'end', in: PANE }).catch(() => undefined)
  if (got) point(io, `grade-${got.grade}`)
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
  await startReview(io, (await io.state.ui.get()).reviewed + 1)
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

export const NO_MAP: MapInfo = {
  state: 'off', machine: '', local: '', tailnet: '', tailscale: 'unknown', serve: '',
  remote: '', far: 'unknown', seen: 0, ssh: '', config: '', sshNote: '',
  relay: '', relayUse: 'never', isRelayMine: false, relayServe: '',
  key: '', note: '', service: 'off', error: '',
}
// The same as the state holds, for a hook that waits on a change: what one hook
// reads of the state is all from one moment.
let mapNow = NO_MAP
const waiters = new Set<() => void>()
const isSettled = () => mapNow.state === 'up' || mapNow.state === 'waiting' || mapNow.error !== ''

const MAX_QUESTION = 16 * 1024
const MAX_BUSY = 3
// The reply comes in pieces about 90 ms apart, and each is passed on.
const TEXT_MS = 80
const BAD_PORT = 'The Map port setting has to be a whole number from 1024 to 65535.'

/** The port a setting names, or 0. */
export function portOf(value: unknown): number {
  const port = Number(value ?? 4747)
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 0
}

type Tell = (value: unknown) => Promise<unknown>
// How to speak to the map's server, while one runs.
let server: Tell | undefined
let isMapUp = false
// /concepts map, run while the server was still being started.
let isClaimDue = false
let busy = 0
async function setMap(io: Host, value: Partial<MapInfo>): Promise<void> {
  const now = { ...NO_MAP, ...value }
  const isElsewhere = phoneAddress(now) !== phoneAddress(mapNow)
  mapNow = now
  // The code was asked for one address, and doesn't come back by itself for another.
  if (isElsewhere) await go(io, ({ view }) => (view === 'code' ? { view: 'map' } : {}))
  await io.state.map.set(() => now)
  if (!isSettled()) return
  for (const wake of waiters) wake()
  waiters.clear()
}

/** The map as it stands once it is served, or can't be, or after 5 seconds. */
async function settledMap(io: Host): Promise<MapInfo> {
  const settled = new Promise<void>(resolve => { waiters.add(resolve) })
  const isLate = new Promise<void>(resolve => { io.clock.after(5000, resolve) })
  if (!isSettled()) await Promise.race([settled, isLate])
  return mapNow
}

/** Shows the map in the pane, looked for anew, and gives how it stands. */
export async function showMap(io: Host): Promise<MapInfo> {
  await go(io, () => ({ view: 'map' }))
  if (isMapUp && server) {
    // Asked again even when this session is on the page: it is put first in its project,
    // and a route is looked for anew.
    await setMap(io, { state: 'starting' })
    await server({ claim: true }).catch(() => undefined)
  } else if (isMapUp) isClaimDue = true
  else await startMap(io)
  return settledMap(io)
}

/** Why there is no address to give; '' when there is one. */
function whyNoMap(now: MapInfo): string {
  if (now.error) return `The map isn't running: ${now.error}`
  if (now.state === 'waiting') return `This project isn't on the map's page: ${now.note}`
  return now.state === 'up' ? '' : 'The map is starting. Run /concepts map again in a moment.'
}

const CODE_MS = 2000
// Who waits for a code that signs one browser in, the first to ask first.
const codeWaiters = new Set<(code: string) => void>()
/** Has the hub make a code for the chat, which is kept nowhere here. */
async function passFor(io: Host, isPerson: boolean): Promise<Pass> {
  if (!isPerson) return { without: 'stranger' }
  const code = await new Promise<string | undefined>(resolve => {
    codeWaiters.add(resolve)
    io.clock.after(CODE_MS, () => {
      codeWaiters.delete(resolve)
      resolve(undefined)
    })
    void server?.({ once: true }).catch(() => undefined)
  })
  return code ? { code } : { without: code === '' ? 'old' : 'silent' }
}

/** Answers /concepts map in the chat. Only the person gets links that sign a browser in. */
export async function tellMap(io: Host, isPerson: boolean): Promise<string> {
  const now = await showMap(io)
  const isOverSsh = await io.isOverSsh()
  if (whyNoMap(now)) return whyNoMap(now)
  return inChat(now, isOverSsh, hasLinks(now, isOverSsh) ? await passFor(io, isPerson) : undefined)
}

/** Goes to the map as it is, or starts it when there is none to see. */
export const openMap = (io: Host): Promise<unknown> =>
  mapNow.state === 'up' ? go(io, () => ({ view: 'map' })) : showMap(io)

// The address the person said is their own computer's, for as long as this session lasts.
let trusted = ''
/** The person says that this address, as they see it, is their own computer's: it may have the key. */
export async function trustRelay(io: Host, address: string): Promise<void> {
  if (!address || mapNow.relay !== address) return
  trusted = address
  await setMap(io, { ...mapNow, isRelayMine: true })
}

/** The same from the chat, where the person types the name that they were shown. */
export async function trustNamed(io: Host, name: string, isPerson: boolean): Promise<string> {
  if (!isPerson) return 'Only you can say that a computer is yours: run this command yourself.'
  const now = await showMap(io)
  if (whyNoMap(now)) return whyNoMap(now)
  const { relay } = now
  if (!relay || nameIn(relay) !== nameIn(name)) return notSeen(now)
  await trustRelay(io, relay)
  return trustedInChat(now, relay, await passFor(io, isPerson))
}

/** Signs every browser out, in every session, and shows the new link in the pane. */
export async function resetMap(io: Host): Promise<string> {
  const made = await io.process.run(['node', `${io.root}/map/reset.mjs`])
  if (made.exitCode !== 0) return `No new key was made: ${reasonIn(made.stderr)}`
  const next = whyNoMap(await showMap(io)) || 'For a new link, run /concepts map.'
  return `Every browser is signed out, and no link from before works any more.\n${next}`
}

/** What a person runs to keep the page up with no session open. Nothing is run here. */
export function serviceHelp(io: Host): string {
  if (!io.mapPort) return BAD_PORT
  const path = `${io.root}/map/service.mjs`
  const shown = /^[\w./@+-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`
  return `To keep the map's page up while no session is open, run this in a shell on the machine that runs Claude Code. Run it again after an update of this mod.\n\nnode ${shown} install --port ${io.mapPort}\n\nWith uninstall in place of install, it is undone.`
}

/** Starts the map's server. One that `isWaiting` leaves a session of version 0.3.0 the address. */
export async function startMap(io: Host, isWaiting = false): Promise<void> {
  if (isMapUp) return
  if (!io.mapPort) {
    await setMap(io, { error: BAD_PORT })
    if (isWaiting) io.ui.toast(`Concepts: ${BAD_PORT}`)
    return
  }
  isMapUp = true
  await setMap(io, { state: 'starting' })
  later(io, async () => {
    let error = ''
    let written = ''
    try {
      const argv = ['node', `${io.root}/map/server.mjs`, await folder(io), String(io.mapPort), ...(isWaiting ? ['--wait'] : [])]
      const { token } = await io.process.open({ argv })
      const tell: Tell = value => io.process.send({ token, text: `${JSON.stringify(value)}\n` })
      server = tell
      if (isClaimDue) await tell({ claim: true })
      isClaimDue = false
      let rest = ''
      for (;;) {
        const piece = await io.process.read({ token })
        if ('exit' in piece) break
        const text = 'text' in piece ? piece.text : ''
        if (piece.stream === 'stderr') {
          written = (written + text).slice(-20_000)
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
      isMapUp = isClaimDue = false
      server = undefined
      await setMap(io, { error: error || reasonIn(written) || 'it stopped' })
    }
  })
}

const fieldsOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
const str = (value: unknown): string => (typeof value === 'string' ? value : '')
/** The word that `value` is, of those known, or else the first. */
const oneOf = <const T extends readonly [string, ...string[]]>(known: T, value: unknown): T[number] => known.find(one => one === value) ?? known[0]

/** Acts on one line from the map's server, none of it taken on trust. */
async function hear(io: Host, line: string, tell: Tell): Promise<void> {
  const said = fieldsOf(JSON.parse(line))
  if ('once' in said) {
    const [first] = codeWaiters
    if (first) codeWaiters.delete(first)
    first?.(/^[0-9a-f]{32,128}$/.test(str(said.once)) ? str(said.once) : '')
  }
  if (said.address === null) await setMap(io, { state: 'waiting', note: str(said.note) })
  const at = fieldsOf(said.address)
  if (str(at.local)) {
    const relay = str(at.relay)
    await setMap(io, {
      state: 'up', machine: str(at.machine) || 'this machine', local: str(at.local),
      tailnet: str(at.tailnet), tailscale: oneOf(['unknown', 'on', 'none', 'public', 'off'], at.tailscale), serve: str(at.serve),
      remote: str(at.remote), far: oneOf(['unknown', 'now', 'before', 'never'], at.far), seen: Number(at.seen) || 0,
      ssh: str(at.ssh), config: str(at.config), sshNote: str(at.sshNote),
      relay, relayUse: oneOf(['never', 'now', 'before'], at.relayUse), relayServe: str(at.relayServe),
      isRelayMine: relay !== '' && (at.isRelayMine === true || relay === trusted),
      key: str(at.key), note: str(at.note), service: oneOf(['off', 'on', 'other'], at.service),
    })
  }
  if (str(said.open) && nodeOf(await loadGraph(io), str(said.open))) await openNode(io, str(said.open))
  // Not awaited: the map goes on while the answer is written.
  if (said.ask) {
    const { id, question } = fieldsOf(said.ask)
    later(io, () => answerMap(io, str(id), str(question).trim(), tell))
  }
  if (said.make) later(io, () => makeForMap(io, fieldsOf(said.make), tell))
  if (str(said.stop)) stop(str(said.stop))
  if (said.unclear) await markForMap(io, fieldsOf(said.unclear))
  if (said.remove) later(io, () => removeForMap(io, fieldsOf(said.remove), tell))
  if (said.restore) later(io, () => restoreForMap(io, fieldsOf(said.restore), tell))
}

/** Deletes a concept as the map asks, and says how to undo that. */
async function removeForMap(io: Host, { job, id }: Record<string, unknown>, tell: Tell): Promise<void> {
  const deleted = await removeConcept(io, str(id)).catch(why)
  const how = typeof deleted === 'object' ? { id: deleted.id, stamp: deleted.stamp } : { reason: deleted ?? 'It was deleted already.' }
  await tell({ made: { job, ...how } }).catch(() => undefined)
}

async function restoreForMap(io: Host, { job, id, stamp }: Record<string, unknown>, tell: Tell): Promise<void> {
  const reason = await restoreConcept(io, str(id), Number(stamp)).catch(why)
  await tell({ made: { job, ...(reason ? { reason } : { id }) } }).catch(() => undefined)
}

/** Marks a concept as still unclear or not, as the map says: asked twice, it stays so. */
async function markForMap(io: Host, { id, isUnclear }: Record<string, unknown>): Promise<void> {
  const node = nodeOf(await loadGraph(io), str(id))
  if (node && typeof isUnclear === 'boolean' && node.isUnclear !== isUnclear) await toggleUnclear(io, node.id)
}

/** Answers a question from the map, reporting how it goes and the reply so far. */
async function answerMap(io: Host, id: string, question: string, tell: Tell): Promise<void> {
  if (!question || question.length > MAX_QUESTION || !nodeOf(await loadGraph(io), id)) return
  const report = (state: string, more = {}) => tell({ id, state, ...more }).catch(() => undefined)
  if (busy >= MAX_BUSY) {
    await report('failed', { reason: `${MAX_BUSY} answers are being written already.` })
    return
  }
  busy++
  try {
    await report('answering')
    let last = 0
    let sending: Promise<unknown> | undefined
    const failed = await send(io, id, question, text => {
      // Only ever the newest: what comes while one is on its way is skipped.
      if (sending || Date.now() - last < TEXT_MS) return
      last = Date.now()
      sending = report('answering', { text }).then(() => { sending = undefined })
    }).catch(why)
    await sending
    await report(failed ? 'failed' : 'saved', { reason: failed })
  } finally {
    busy--
  }
}

/** Makes or finds the concept the map asks for, and asks there what there is to ask. */
async function makeForMap(io: Host, wanted: Record<string, unknown>, tell: Tell): Promise<void> {
  const job = str(wanted.job)
  const title = str(wanted.title).replace(/\s+/g, ' ').trim()
  const question = str(wanted.question).trim()
  const refuse = (reason: string) => tell({ made: { job, reason } }).catch(() => undefined)
  if (!job) return
  if (!slug(title) || title.length > 80 || question.length > MAX_QUESTION) return void (await refuse('That title or question cannot be used.'))
  if (busy >= MAX_BUSY) return void (await refuse(`${MAX_BUSY} answers are being written already.`))
  try {
    const parent = nodeOf(await loadGraph(io), str(wanted.parent))?.id ?? null
    // From a [[Term]] in the parent's chat: the passage it stands in, as openTerm has it.
    const passage = parent ? passageOf((await readTurns(io, parent)).map(t => t.text), title) : ''
    const added = await addConcept(io, { title, parent, question, quote: str(wanted.quote).trim().slice(0, 4000) || passage })
    await tell({ made: { job, id: added.id, isAsking: added.question !== '' } })
    if (added.question) await answerMap(io, added.id, added.question, tell)
  } catch (error) {
    await refuse(why(error))
  }
}
