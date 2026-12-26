import type { ConceptNode, Deleted, Graph, Links, Turn } from '../types'
import type { Host } from './host'
import { cleanGraph, cleanNode, dueNodes, linksTo, nodeOf, slug, strings, withNode, withoutNode } from './graph'

const EMPTY: Graph = { version: 1, nodes: {} }
const MARK = '<!-- concept-wiki:'

export const folder = async (io: Host) => `${await io.session.root()}/.concepts`
const nodePath = (dir: string, id: string) => `${dir}/nodes/${id}.md`
// Beside `nodes/`, as the index is rebuilt from all that is in there.
const trashPath = (dir: string, id: string, stamp: number) => `${dir}/trash/${id}.${stamp}.md`

const FIELDS = [
  'id', 'title', 'aliases', 'parent', 'related', 'summary', 'open', 'isUnclear', 'created',
  'visited', 'questions', 'lastQuestion', 'quote', 'session', 'review',
] as const

const HEAD = /^---\n([\s\S]*?)\n---\n/
// JSON values are valid YAML, so other Markdown tools read this header too.
const headOf = (node: ConceptNode, links?: Links): string =>
  `---\n${[
    ...FIELDS.map(key => `${key}: ${JSON.stringify(node[key])}`),
    ...(links ? [`links: ${JSON.stringify(links)}`] : []),
  ].join('\n')}\n---\n`

export function composeNode(node: ConceptNode, turns: readonly Turn[]): string {
  const quote = node.quote ? `${node.quote.split('\n').map(line => `> ${line}`).join('\n')}\n\n` : ''
  const body = turns
    .map(turn => {
      const name = turn.role === 'user' ? 'You' : turn.kind === 'dig' ? 'Claude, from the code' : 'Claude'
      const safe = turn.text.replaceAll(MARK, '<!-- concept-wiki ')
      return `${MARK}${turn.role} ${turn.kind} ${turn.at} -->\n### ${name}\n\n${safe}\n`
    })
    .join('\n')
  return `${headOf(node)}\n# ${node.title}\n\n${quote}${body}`
}

/** The same note, all of its text as it is, with these details in its header. */
const withHead = (file: string, node: ConceptNode, links?: Links): string =>
  headOf(node, links) + (file || composeNode(node, [])).replace(HEAD, '')

export function parseNode(file: string): { node: ConceptNode | undefined; turns: Turn[]; links: Links } {
  const head = HEAD.exec(file)
  const raw: Record<string, unknown> = {}
  for (const line of head?.[1]?.split('\n') ?? []) {
    const at = line.indexOf(': ')
    try {
      if (at > 0) raw[line.slice(0, at)] = JSON.parse(line.slice(at + 2))
    } catch {
      // A line edited by hand into something else: the rest still counts.
    }
  }
  const turns: Turn[] = []
  const parts = file.split(/^<!-- concept-wiki:(user|assistant) (chat|dig) (\S+) -->\n/m)
  for (let i = 1; i + 3 < parts.length; i += 4) {
    turns.push({
      role: parts[i] as Turn['role'],
      kind: parts[i + 1] as Turn['kind'],
      at: parts[i + 2]!,
      text: parts[i + 3]!.replace(/^### .*\n\n?/, '').trim(),
    })
  }
  const links = Object(raw.links) as Partial<Record<keyof Links, unknown>>
  return { node: cleanNode(raw), turns, links: { children: strings(links.children), relatedBy: strings(links.relatedBy) } }
}

async function readFile(io: Host, path: string): Promise<{ text: string; version: number | undefined }> {
  if (!(await io.fs.exists(path))) return { text: '', version: 0 }
  try {
    // The version first: a write that lands between the two makes ours a miss.
    const { version } = await io.fs.stat(path)
    return { text: await io.fs.read(path), version }
  } catch (error) {
    // Another session may have deleted it just then.
    if (await io.fs.exists(path)) throw error
    return { text: '', version: 0 }
  }
}

async function writeFile(io: Host, path: string, text: string, version: number | undefined): Promise<boolean> {
  if (version === undefined) {
    await io.fs.write(path, text)
    return true
  }
  return (await io.fs.write(path, text, { ifVersion: version })).isSet
}

/** Removes a file as it was read. False when it has changed since, or is held by a write. */
async function removeFile(io: Host, path: string, version: number | undefined): Promise<boolean> {
  if (version === 0) return !(await io.fs.exists(path))
  try {
    if (version !== undefined) return (await io.fs.remove(path, { ifVersion: version })).isDeleted
    await io.fs.remove(path)
    return true
  } catch {
    return !(await io.fs.exists(path))
  }
}

const parsed = (text: string): Graph | undefined => {
  try {
    return cleanGraph(JSON.parse(text))
  } catch {
    return undefined
  }
}

async function readGraph(io: Host, dir: string): Promise<{ value: Graph; version: number | undefined }> {
  const path = `${dir}/graph.json`
  let file = await readFile(io, path)
  if (file.version === 0) return { value: EMPTY, version: 0 }
  // Another session may be half way through a write: look again before judging.
  for (let tries = 0; tries < 3; tries++) {
    const value = parsed(file.text)
    if (value) return { value, version: file.version }
    await io.clock.sleep(60)
    file = await readFile(io, path)
  }
  const value = parsed(file.text)
  if (value) return { value, version: file.version }
  await io.fs.copy(path, `${dir}/graph.broken-${Date.now()}.json`)
  io.ui.toast('The concept index was unreadable. Kept a copy and rebuilt it from the notes.')
  return { value: await rebuild(io, dir), version: file.version }
}

async function rebuild(io: Host, dir: string): Promise<Graph> {
  const nodes: Record<string, ConceptNode> = {}
  if (!(await io.fs.exists(`${dir}/nodes`))) return EMPTY
  for (const entry of await io.fs.list(`${dir}/nodes`)) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.md')) continue
    const { node } = parseNode(await io.fs.read(`${dir}/nodes/${entry.name}`))
    if (node && `${node.id}.md` === entry.name) nodes[node.id] = node
  }
  return { version: 1, nodes }
}

async function show(io: Host, value: Graph): Promise<void> {
  await io.state.graph.set(() => value)
  const due = dueNodes(value, Date.now()).length
  io.ui.status(due ? `${due} concept${due === 1 ? '' : 's'} to review: /concepts review` : undefined)
}

export async function loadGraph(io: Host): Promise<Graph> {
  const { value } = await readGraph(io, await folder(io))
  await show(io, value)
  return value
}

// Applies `change` to the file as it stands now, so two sessions both land.
export async function changeGraph(io: Host, change: (graph: Graph) => Graph): Promise<Graph> {
  const dir = await folder(io)
  if (!(await io.fs.exists(dir))) await io.fs.write(`${dir}/.gitignore`, '*\n')
  for (let tries = 0; tries < 8; tries++) {
    const { value, version } = await readGraph(io, dir)
    const next = change(value)
    if (await writeFile(io, `${dir}/graph.json`, `${JSON.stringify(next, null, 2)}\n`, version)) {
      await show(io, next)
      return next
    }
    await io.clock.sleep(25 * (tries + 1))
  }
  throw new Error('the concept index stayed busy')
}

/** `created` tells a concept from a later one of the same name, for work that takes a while. */
const nodeAt = (value: Graph, id: string, created?: number): ConceptNode | undefined => {
  const node = nodeOf(value, id)
  return created === undefined || node?.created === created ? node : undefined
}

export const patchNode = (
  io: Host,
  id: string,
  change: (node: ConceptNode, value: Graph) => ConceptNode,
  created?: number,
): Promise<Graph> =>
  changeGraph(io, value => {
    const node = nodeAt(value, id, created)
    return node ? { ...value, nodes: { ...value.nodes, [id]: change(node, value) } } : value
  })

export async function readTurns(io: Host, id: string): Promise<Turn[]> {
  return parseNode((await readFile(io, nodePath(await folder(io), id))).text).turns
}

/**
 * Rewrites the concept's note with its present details, adding `added` turns.
 * One that was deleted, perhaps by another session, gets none: then no turns come back.
 */
export async function saveNote(io: Host, id: string, added: readonly Turn[] = [], created?: number): Promise<Turn[]> {
  const dir = await folder(io)
  const path = nodePath(dir, id)
  for (let tries = 0; tries < 8; tries++) {
    // The note before the index: when it is deleted from then on, ours is a miss.
    const file = await readFile(io, path)
    const { value } = await readGraph(io, dir)
    const node = nodeAt(value, id, created)
    if (!node) {
      await show(io, value)
      return []
    }
    const turns = [...parseNode(file.text).turns, ...added]
    if (await writeFile(io, path, composeNode(node, turns), file.version)) {
      // With no note there before, nobody could see that one was on its way.
      if (file.version === 0 && !nodeOf((await readGraph(io, dir)).value, id)) {
        await removeFile(io, path, undefined)
        return []
      }
      await io.state.chat.set(now => (now.id === id ? { id, turns } : now))
      return turns
    }
    await io.clock.sleep(25 * (tries + 1))
  }
  throw new Error('the concept note stayed busy')
}

/** Puts a note in the trash, under a name that nothing in there has. */
async function putInTrash(io: Host, dir: string, id: string, text: string): Promise<number> {
  const from = Date.now()
  for (let stamp = from; stamp < from + 100; stamp++) {
    if (await writeFile(io, trashPath(dir, id, stamp), text, 0)) return stamp
  }
  throw new Error('the trash stayed busy')
}

/** Takes away a note that a deleted concept left behind, so that a new one of its name doesn't go on from it. */
export async function clearNote(io: Host, node: ConceptNode): Promise<void> {
  const dir = await folder(io)
  const path = nodePath(dir, node.id)
  const file = await readFile(io, path)
  // Another session may have written the new one's already.
  if (!file.text || parseNode(file.text).node?.created === node.created) return
  await putInTrash(io, dir, node.id, file.text)
  await removeFile(io, path, file.version)
}

/**
 * Moves a concept to the trash: a copy goes there first, then it leaves the index, and its
 * note goes last. Cut short anywhere, everything is still in one place at least.
 */
export async function deleteNode(io: Host, id: string): Promise<Deleted | undefined> {
  const dir = await folder(io)
  const path = nodePath(dir, id)
  const { value } = await readGraph(io, dir)
  const node = nodeOf(value, id)
  if (!node) {
    await show(io, value)
    return undefined
  }
  let file = await readFile(io, path)
  let kept = withHead(file.text, node, linksTo(value, id))
  const stamp = await putInTrash(io, dir, id, kept)
  const copy = trashPath(dir, id, stamp)
  let last = { node, links: linksTo(value, id) }
  let isMine = false
  await changeGraph(io, held => {
    const now = nodeAt(held, id, node.created)
    isMine = now !== undefined
    if (!now) return held
    last = { node: now, links: linksTo(held, id) }
    return withoutNode(held, id)
  })
  if (!isMine) {
    // Another session deleted it first, and has its own copy.
    await removeFile(io, copy, undefined)
    return undefined
  }
  for (let tries = 0; tries < 8; tries++) {
    // Gone by other hands: what was read of it before is all there is.
    if (tries && file.version === 0) break
    // Something may have been added since.
    const now = withHead(file.text, last.node, last.links)
    if (now !== kept) await io.fs.write(copy, now)
    kept = now
    if (await removeFile(io, path, file.version)) break
    await io.clock.sleep(25 * (tries + 1))
    file = await readFile(io, path)
  }
  return { id, title: node.title, stamp }
}

const NOT_THERE = 'It is no longer in .concepts/trash.'

/** Puts a deleted concept back, its copy in the trash going last. Says why when it can't. */
export async function restoreNode(io: Host, id: string, stamp: number): Promise<string> {
  // They may come from the page, and name a file.
  if (!id || slug(id) !== id || !Number.isSafeInteger(stamp)) return NOT_THERE
  const dir = await folder(io)
  const path = nodePath(dir, id)
  const copy = trashPath(dir, id, stamp)
  const { text } = await readFile(io, copy)
  const { node, links } = parseNode(text)
  if (node?.id !== id) return NOT_THERE
  const taken = `There is a new concept called ${node.title}. The deleted one stays in .concepts/trash.`
  if (nodeOf((await readGraph(io, dir)).value, id)) return taken
  const left = await readFile(io, path)
  const note = withHead(text, node)
  if (left.text && left.text !== note) await putInTrash(io, dir, id, left.text)
  if (!(await writeFile(io, path, note, left.version))) return 'Its note was being written. Try again.'
  let isBack = false
  await changeGraph(io, held => {
    isBack = !nodeOf(held, id)
    return isBack ? withNode(held, node, links) : held
  })
  if (!isBack) {
    const now = await readFile(io, path)
    if (now.text === note) await removeFile(io, path, now.version)
    return taken
  }
  await removeFile(io, copy, undefined)
  return ''
}
