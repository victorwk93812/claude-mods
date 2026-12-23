import type { ConceptNode, Graph, Turn } from '../types'
import type { Host } from './host'
import { cleanGraph, cleanNode, dueNodes, nodeOf } from './graph'

const EMPTY: Graph = { version: 1, nodes: {} }
const MARK = '<!-- concept-wiki:'

export const folder = async (io: Host) => `${await io.session.root()}/.concepts`
const nodePath = (dir: string, id: string) => `${dir}/nodes/${id}.md`

const FIELDS = [
  'id', 'title', 'aliases', 'parent', 'related', 'summary', 'open', 'isUnclear', 'created',
  'visited', 'questions', 'lastQuestion', 'quote', 'session', 'review',
] as const

export function composeNode(node: ConceptNode, turns: readonly Turn[]): string {
  // JSON values are valid YAML, so other Markdown tools read this header too.
  const head = FIELDS.map(key => `${key}: ${JSON.stringify(node[key])}`).join('\n')
  const quote = node.quote ? `${node.quote.split('\n').map(line => `> ${line}`).join('\n')}\n\n` : ''
  const body = turns
    .map(turn => {
      const name = turn.role === 'user' ? 'You' : turn.kind === 'dig' ? 'Claude, from the code' : 'Claude'
      const safe = turn.text.replaceAll(MARK, '<!-- concept-wiki ')
      return `${MARK}${turn.role} ${turn.kind} ${turn.at} -->\n### ${name}\n\n${safe}\n`
    })
    .join('\n')
  return `---\n${head}\n---\n\n# ${node.title}\n\n${quote}${body}`
}

export function parseNode(file: string): { node: ConceptNode | undefined; turns: Turn[] } {
  const head = /^---\n([\s\S]*?)\n---\n/.exec(file)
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
  return { node: cleanNode(raw), turns }
}

async function readFile(io: Host, path: string): Promise<{ text: string; version: number | undefined }> {
  if (!(await io.fs.exists(path))) return { text: '', version: 0 }
  // The version first: a write that lands between the two makes ours a miss.
  const { version } = await io.fs.stat(path)
  return { text: await io.fs.read(path), version }
}

async function writeFile(io: Host, path: string, text: string, version: number | undefined): Promise<boolean> {
  if (version === undefined) {
    await io.fs.write(path, text)
    return true
  }
  return (await io.fs.write(path, text, { ifVersion: version })).isSet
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

export const patchNode = (io: Host, id: string, change: (node: ConceptNode) => ConceptNode): Promise<Graph> =>
  changeGraph(io, value => {
    const node = nodeOf(value, id)
    return node ? { ...value, nodes: { ...value.nodes, [id]: change(node) } } : value
  })

export async function readTurns(io: Host, id: string): Promise<Turn[]> {
  return parseNode((await readFile(io, nodePath(await folder(io), id))).text).turns
}

// Rewrites the concept's note with its present details, adding `added` turns.
export async function saveNote(io: Host, id: string, added: readonly Turn[] = []): Promise<Turn[]> {
  const path = nodePath(await folder(io), id)
  for (let tries = 0; tries < 8; tries++) {
    const node = nodeOf(await io.state.graph.get(), id)
    if (!node) return []
    const file = await readFile(io, path)
    const turns = [...parseNode(file.text).turns, ...added]
    if (await writeFile(io, path, composeNode(node, turns), file.version)) {
      await io.state.chat.set(now => (now.id === id ? { id, turns } : now))
      return turns
    }
    await io.clock.sleep(25 * (tries + 1))
  }
  throw new Error('the concept note stayed busy')
}
