// Reads a project's `.concepts/` folder, and never writes to it.
import { createHash } from 'node:crypto'
import { access, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { slug } from './text.mjs'

export const text = value => (typeof value === 'string' ? value : '')
const strings = value => (Array.isArray(value) ? value.filter(one => typeof one === 'string') : [])
export const number = value => (Number.isFinite(value) ? value : 0)

const inside = (project, ...names) => join(project, '.concepts', ...names)
const orWhenMissing = other => error => {
  if (error.code === 'ENOENT') return other
  throw error
}

export const hasConcepts = project => access(inside(project)).then(() => true, () => false)

// The folder may come with a repository, so its ids name files only when they
// are plain slugs, as in cleanNode in hooks/graph.ts.
function cleaned(raw) {
  const kept = new Map()
  for (const node of Object.values(raw?.nodes ?? {})) {
    const id = text(node?.id)
    if (!id || slug(id) !== id) continue
    kept.set(id, {
      id,
      title: text(node.title) || id,
      aliases: strings(node.aliases),
      parent: text(node.parent),
      related: strings(node.related),
      summary: text(node.summary),
      open: strings(node.open),
      isUnclear: node.isUnclear === true,
      visited: number(node.visited),
      questions: number(node.questions),
      lastQuestion: text(node.lastQuestion),
      quote: text(node.quote),
      due: node.review && typeof node.review === 'object' ? number(node.review.due) : null,
    })
  }
  return kept
}

// The list asks for every project's again and again, so what was read is kept
// until its file changes.
const read = new Map()

/** A project's concepts by id. */
export async function graphOf(project) {
  const path = inside(project, 'graph.json')
  const now = await stat(path, { bigint: true }).catch(orWhenMissing(null))
  if (!now) return new Map()
  const mark = `${now.ino} ${now.size} ${now.mtimeNs}`
  const held = read.get(path)
  if (held?.mark === mark) return held.nodes
  const nodes = cleaned(JSON.parse(await readFile(path, 'utf8').catch(orWhenMissing('{}'))))
  read.set(path, { mark, nodes })
  return nodes
}

/** How many concepts a project has, and how many want a look: null when it can't be read now. */
export async function countsOf(project) {
  try {
    const nodes = [...(await graphOf(project)).values()]
    return {
      concepts: nodes.length,
      due: nodes.filter(node => node.due !== null && node.due <= Date.now() && node.summary).length,
      unclear: nodes.filter(node => node.isUnclear || node.open.length).length,
    }
  } catch {
    return null
  }
}

/** The turns of a concept's note, as parseNode in hooks/store.ts reads them, and a mark that changes with them. */
export async function chatOf(project, id) {
  const file = await readFile(inside(project, 'nodes', `${id}.md`), 'utf8').catch(orWhenMissing(''))
  const parts = file.split(/^<!-- concept-wiki:(user|assistant) (chat|dig) (\S+) -->\n/m)
  const turns = []
  for (let i = 1; i + 3 < parts.length; i += 4) {
    turns.push({ role: parts[i], kind: parts[i + 1], text: parts[i + 3].replace(/^### .*\n\n?/, '').trim() })
  }
  return { turns, version: createHash('sha256').update(JSON.stringify(turns)).digest('base64url').slice(0, 16) }
}
