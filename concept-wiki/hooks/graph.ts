import type { ConceptNode, Grade, Graph, Links } from '../types'

export const DAY = 86_400_000
const INTERVALS = [1, 3, 7, 16, 35]
const LINK = 'https://concept.invalid/'

export const slug = (text: string): string =>
  [...text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')]
    .slice(0, 48)
    .join('')
    .replace(/-+$/, '')

// Ids come from files, so an inherited name ("constructor") must not resolve.
export const nodeOf = (graph: Graph, id: string | null | undefined): ConceptNode | undefined =>
  id && Object.hasOwn(graph.nodes, id) ? graph.nodes[id] : undefined

export const allNodes = (graph: Graph): ConceptNode[] => Object.values(graph.nodes)

export function findNode(graph: Graph, title: string): ConceptNode | undefined {
  const wanted = slug(title)
  if (!wanted) return undefined
  return (
    nodeOf(graph, wanted) ??
    allNodes(graph).find(n => slug(n.title) === wanted || n.aliases.some(a => slug(a) === wanted))
  )
}

export const linksTo = (graph: Graph, id: string): Links => {
  const others = allNodes(graph).filter(n => n.id !== id)
  return {
    children: others.filter(n => n.parent === id).map(n => n.id),
    relatedBy: others.filter(n => n.related.includes(id)).map(n => n.id),
  }
}

const mapNodes = (graph: Graph, change: (node: ConceptNode) => ConceptNode): Graph => ({
  ...graph,
  nodes: Object.fromEntries(allNodes(graph).map(n => [n.id, change(n)])),
})

/** The graph without a concept: what was under it goes under its parent, or stands alone. */
export function withoutNode(graph: Graph, id: string): Graph {
  const { [id]: gone, ...nodes } = graph.nodes
  const parent = nodeOf({ version: 1, nodes }, gone?.parent)?.id ?? null
  return mapNodes({ ...graph, nodes }, n => ({
    ...n,
    // In a loop of two, the one left would be its own parent.
    parent: n.parent !== id ? n.parent : parent === n.id ? null : parent,
    related: n.related.filter(one => one !== id),
  }))
}

/** The graph with a deleted concept back in it, linked to those of the others that are still there. */
export function withNode(graph: Graph, node: ConceptNode, { children, relatedBy }: Links): Graph {
  const back = {
    ...node,
    parent: nodeOf(graph, node.parent)?.id ?? null,
    related: node.related.filter(one => nodeOf(graph, one)),
  }
  const { nodes } = mapNodes(graph, n => ({
    ...n,
    parent: children.includes(n.id) ? back.id : n.parent,
    related: relatedBy.includes(n.id) && !n.related.includes(back.id) ? [...n.related, back.id] : n.related,
  }))
  return { ...graph, nodes: { ...nodes, [back.id]: back } }
}

export function newNode(
  title: string,
  fields: Partial<Pick<ConceptNode, 'parent' | 'quote' | 'session'>>,
  now: number,
): ConceptNode {
  return {
    id: slug(title) || `concept-${now}`,
    title: title.trim().slice(0, 80),
    aliases: [],
    parent: fields.parent ?? null,
    related: [],
    summary: '',
    open: [],
    isUnclear: false,
    created: now,
    visited: now,
    questions: 0,
    lastQuestion: '',
    quote: (fields.quote ?? '').slice(0, 4000),
    session: fields.session ?? '',
    review: null,
  }
}

export const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const number = (value: unknown, other: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : other

// A repository can carry someone else's .concepts, so nothing in it is trusted:
// an id names a file and has to be a plain slug.
export function cleanNode(raw: unknown): ConceptNode | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const id = text(r.id)
  if (!id || slug(id) !== id) return undefined
  const due = r.review as { level?: unknown; due?: unknown } | null | undefined
  return {
    id,
    title: text(r.title).replace(/\s+/g, ' ').slice(0, 80) || id,
    aliases: strings(r.aliases),
    parent: text(r.parent) || null,
    related: strings(r.related),
    summary: text(r.summary),
    open: strings(r.open),
    isUnclear: r.isUnclear === true,
    created: number(r.created, 0),
    visited: number(r.visited, 0),
    questions: number(r.questions, 0),
    lastQuestion: text(r.lastQuestion),
    quote: text(r.quote),
    session: text(r.session),
    review:
      due && typeof due === 'object'
        ? { level: Math.max(0, Math.floor(number(due.level, 0))), due: number(due.due, 0) }
        : null,
  }
}

export function cleanGraph(raw: unknown): Graph | undefined {
  const nodes = (raw as { nodes?: unknown } | null)?.nodes
  if (!nodes || typeof nodes !== 'object') return undefined
  const kept = Object.values(nodes).map(cleanNode).filter(n => n !== undefined)
  return { version: 1, nodes: Object.fromEntries(kept.map(n => [n.id, n])) }
}

export type Row = {
  node: ConceptNode
  depth: number
  /** The lines that lead to it, two columns for each step down. */
  guide: string
  children: number
  isCollapsed: boolean
}

export function treeRows(graph: Graph, collapsed: readonly string[]): Row[] {
  const nodes = allNodes(graph)
  const childrenOf = new Map<string, ConceptNode[]>()
  for (const node of nodes) {
    if (!nodeOf(graph, node.parent)) continue
    childrenOf.set(node.parent!, [...(childrenOf.get(node.parent!) ?? []), node])
  }
  const rows: Row[] = []
  const seen = new Set<string>()
  const walk = (node: ConceptNode, depth: number, isShown: boolean, lead = '', turn = '') => {
    if (seen.has(node.id)) return
    seen.add(node.id)
    const children = (childrenOf.get(node.id) ?? []).filter(n => !seen.has(n.id)).sort((a, b) => a.created - b.created)
    const isCollapsed = collapsed.includes(node.id)
    if (isShown) rows.push({ node, depth, guide: lead + turn, children: children.length, isCollapsed })
    const below = depth ? lead + (turn === '└─' ? '  ' : '│ ') : ''
    for (const child of children) {
      walk(child, depth + 1, isShown && !isCollapsed, below, child === children.at(-1) ? '└─' : '├─')
    }
  }
  const recent = [...nodes].sort((a, b) => b.visited - a.visited)
  for (const node of recent) if (!nodeOf(graph, node.parent)) walk(node, 0, true)
  // What is left sits in a loop of parents: show it rather than lose it.
  for (const node of recent) walk(node, 0, true)
  return rows
}

export const ancestors = (graph: Graph, id: string): ConceptNode[] => {
  const found: ConceptNode[] = []
  let at = nodeOf(graph, nodeOf(graph, id)?.parent)
  while (at && at.id !== id && !found.includes(at)) {
    found.unshift(at)
    at = nodeOf(graph, at.parent)
  }
  return found
}

export const isDue = (node: ConceptNode, now: number): boolean =>
  node.review !== null && node.review.due <= now && node.summary !== ''

export const dueNodes = (graph: Graph, now: number): ConceptNode[] =>
  allNodes(graph)
    .filter(n => isDue(n, now))
    .sort((a, b) => a.review!.due - b.review!.due)

/** What goes with a concept when it is deleted, in words. */
export function lossOf(graph: Graph, node: ConceptNode): string {
  const { questions } = node
  const under = linksTo(graph, node.id).children.length
  const parent = nodeOf(graph, node.parent)
  const lost = !questions ? 'No question was asked in it.'
    : questions === 1 ? 'Its question and the answer go with it.' : `Its ${questions} questions and their answers go with it.`
  const kept = under ? ` The ${under === 1 ? 'concept' : `${under} concepts`} under it ${under === 1 ? 'stays' : 'stay'}${parent ? `, under ${parent.title}` : ''}.` : ''
  return lost + kept
}

export const isUnsure = (node: ConceptNode): boolean => node.isUnclear || node.open.length > 0
/** Whether a review went well enough for it to stay away longer. */
export const isRecalled = (node: ConceptNode): boolean => (node.review?.level ?? 0) > 0

/** The last opened concept. */
export const latest = (graph: Graph): ConceptNode | undefined =>
  allNodes(graph).reduce<ConceptNode | undefined>((best, n) => (best && best.visited >= n.visited ? best : n), undefined)

/** The review that comes next, of those not due yet. */
export const nextReview = (graph: Graph, now: number): ConceptNode | undefined =>
  allNodes(graph)
    .filter(n => n.review && n.review.due > now && n.summary)
    .sort((a, b) => a.review!.due - b.review!.due)[0]

export function schedule(level: number, grade: Grade, now: number): { level: number; due: number } {
  const next = grade === 'got' ? Math.min(level + 1, INTERVALS.length - 1) : grade === 'partly' ? level : 0
  return { level: next, due: now + INTERVALS[Math.min(next, INTERVALS.length - 1)]! * DAY }
}

export function ago(then: number, now: number): string {
  const days = Math.floor((now - then) / DAY)
  if (days >= 60) return `${Math.floor(days / 30)} months ago`
  if (days >= 1) return days === 1 ? 'yesterday' : `${days} days ago`
  const minutes = Math.floor((now - then) / 60_000)
  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`
}

/** The same in the few columns at the end of a row. */
export function age(then: number, now: number): string {
  if (!then) return ''
  const minutes = Math.floor((now - then) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`
  const days = Math.floor(minutes / (60 * 24))
  return days < 60 ? `${days}d` : days < 730 ? `${Math.floor(days / 30)}mo` : `${Math.floor(days / 365)}y`
}

export function ahead(due: number, now: number): string {
  const days = Math.ceil((due - now) / DAY)
  return days <= 0 ? 'now' : days === 1 ? 'in a day' : `in ${days} days`
}

const outsideCode = (markdown: string, change: (part: string) => string): string =>
  markdown
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) => (i % 2 ? part : change(part)))
    .join('')

const TERM = /\[\[([^[\]\n|]{1,80})(?:\|([^[\]\n]{1,80}))?\]\]/g

export function linkTerms(markdown: string): { text: string; links: string[] } {
  const links: string[] = []
  const shown = outsideCode(markdown, part =>
    part.replace(TERM, (_, term: string, label?: string) => {
      const title = encodeURIComponent(term.trim()).replace(/[()'*!]/g, c => `%${c.charCodeAt(0).toString(16)}`)
      const href = `${LINK}?t=${title}`
      if (!links.includes(href)) links.push(href)
      return `[${label ?? term}](${href})`
    }),
  )
  return { text: shown, links: links.slice(0, 256) }
}

export const plainTerms = (markdown: string): string =>
  outsideCode(markdown, part => part.replace(TERM, (_, term: string, label?: string) => label ?? term))

export function termOf(href: string): string | undefined {
  if (!href.startsWith(`${LINK}?t=`)) return undefined
  try {
    return decodeURIComponent(href.slice(LINK.length + 3))
  } catch {
    return undefined
  }
}

// Terms as words with a mark, for where a link would show its whole address.
export const markTerms = (markdown: string): string =>
  outsideCode(markdown, part => part.replace(TERM, (_, term: string, label?: string) => `${label ?? term}↗`))

// The passage a term was met in: its paragraph, brackets off.
export function passageOf(texts: readonly string[], term: string): string {
  for (const one of [...texts].reverse()) {
    const hit = one.split(/\n{2,}/).find(p => p.includes(`[[${term}`))
    if (hit) return plainTerms(hit).slice(0, 1200)
  }
  return ''
}
