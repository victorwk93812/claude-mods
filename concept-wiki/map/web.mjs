// What the browser gets. It names a project by its place, never by a path, and
// what it asks goes to the one session it names by `run`.
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import { chatOf, countsOf, graphOf, hasConcepts, text } from './concepts.mjs'
import { isSame, readKey } from './key.mjs'
import { TOO_MANY } from './members.mjs'
import { tellApart, unlisted } from './projects.mjs'
import { slug } from './text.mjs'

const MAX_BODY = 16 * 1024
const OFFLINE = 'This project is offline. Open Claude Code in it to ask.'

const beside = name => readFile(new URL(name, import.meta.url), 'utf8')
const shared = (await beside('./text.mjs')).replace(/^export /gm, '')
const page = (await beside('./index.html')).replace('/* __SHARED__ */', () => shared)

/** The request's body as text; undefined when it is over the limit. */
function body(request) {
  return new Promise((resolve, reject) => {
    let pieces = []
    let size = 0
    request.on('data', piece => {
      size += piece.length
      if (size <= MAX_BODY) return pieces.push(piece)
      // The rest is read and dropped, so that the refusal still gets through.
      pieces = []
      resolve(undefined)
    })
    request.on('end', () => resolve(Buffer.concat(pieces).toString('utf8')))
    request.on('error', reject)
  })
}

function fieldsOf(raw) {
  try {
    const value = JSON.parse(raw)
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

const SAFE = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }

/** `isKnown` tells requests to a name that this map is reached by from all others. */
export function webHandler({ projects, members, isKnown }) {
  async function list() {
    const kept = await projects.all()
    // With no concepts yet a project is here while its session is, so that it can get the first.
    const others = [...new Set(members.folders())].filter(folder => !kept.some(one => one.folder === folder))
    const all = [...kept.map(one => ({ ...one, canHide: true })), ...others.map(folder => ({ ...unlisted(folder), canHide: false }))]
    const areThere = await Promise.all(all.map(async one => !!members.at(one.place) || hasConcepts(one.folder)))
    const shown = all.filter((_, i) => areThere[i])
    const where = tellApart(shown.map(one => one.folder))
    const counts = await Promise.all(shown.map(one => countsOf(one.folder)))
    return shown
      .map(({ place, name, seen, isHidden, canHide }, i) => ({
        place, name, where: where[i], isOnline: !!members.at(place), isHidden, canHide, seen, counts: counts[i],
      }))
      .sort((a, b) =>
        b.isOnline - a.isOnline || (a.isOnline ? 0 : b.seen - a.seen) || a.name.localeCompare(b.name) || a.where.localeCompare(b.where))
  }

  async function answer(request, response) {
    const reply = (status, body = '', type = 'text/plain; charset=utf-8', more = {}) =>
      response.writeHead(status, { 'content-type': type, ...SAFE, ...more }).end(body)
    const json = value => reply(200, JSON.stringify(value), 'application/json')

    if ('tailscale-funnel-request' in request.headers || !(await isKnown(request))) {
      return reply(403, 'forbidden')
    }
    const url = new URL(request.url, 'http://127.0.0.1')
    const route = `${request.method} ${url.pathname}`

    // Served to anyone, so there is nothing in it but the program.
    if (route === 'GET /') {
      const nonce = randomBytes(16).toString('base64')
      return reply(200, page.replaceAll('__NONCE__', nonce), 'text/html; charset=utf-8', {
        'content-security-policy': `default-src 'none'; connect-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      })
    }

    // A header another site can't set without asking, which nothing here allows.
    // The key is read each time, so a new one counts at once.
    if (!isSame(request.headers['x-concepts-token'], await readKey())) return reply(401, 'not signed in')
    if (route === 'GET /projects') return json({ projects: await list() })

    if (!['GET /data', 'GET /chat', 'POST /open', 'POST /ask', 'POST /new', 'POST /hide'].includes(route)) {
      return reply(404, 'not found')
    }
    const place = url.searchParams.get('place') ?? ''
    const found = await projects.find(place)
    const member = members.at(place)
    const project = found ?? (member && unlisted(member.folder))
    if (!project) return reply(404, "That project isn't listed here. Reload the page.")
    const run = member?.run ?? ''

    if (route === 'GET /data') {
      return json({ run, place, project: project.name, nodes: [...(await graphOf(project.folder)).values()] })
    }
    const nodes = await graphOf(project.folder)
    const missing = () => reply(404, 'no such concept')
    const id = url.searchParams.get('id') ?? ''

    if (route === 'GET /chat') {
      if (!nodes.has(id)) return missing()
      // Before the note is read, so an answer called saved is in what follows.
      const { state = '', reason = '', partial = '' } = members.askAt(place, id) ?? {}
      const { turns, version } = await chatOf(project.folder, id)
      const isNew = url.searchParams.get('have') !== version
      return json({ run, version, turns: isNew ? turns : null, state, reason, partial })
    }

    if (route !== 'POST /hide') {
      if (!member) return reply(409, OFFLINE)
      if (request.headers['x-concepts-run'] !== run) return reply(412, 'Another session answers for this project now. Try again.')
    }
    if (route === 'POST /open') {
      if (!nodes.has(id)) return missing()
      members.open(member, id)
      return reply(204)
    }

    const raw = await body(request)
    if (raw === undefined) return reply(413, 'That is too long.', undefined, { connection: 'close' })
    const fields = fieldsOf(raw)

    if (route === 'POST /hide') {
      if (typeof fields.isHidden !== 'boolean') return reply(400, 'Say whether to hide it.')
      const isDone = await projects.hide(place, fields.isHidden)
      return isDone ? reply(204) : reply(409, 'It can be hidden once it has a concept.')
    }

    // It may have gone while the body came in.
    if (members.at(place) !== member) return reply(409, 'The session closed just now. Try again.')
    const question = text(fields.question).trim()

    if (route === 'POST /ask') {
      const asked = text(fields.id)
      if (!nodes.has(asked)) return missing()
      if (!question) return reply(400, 'Write a question first.')
      if (members.isAsking(place, asked)) return reply(409, 'Still answering the last question here.')
      if (members.isFull(place)) return reply(429, TOO_MANY)
      members.ask(member, asked, question)
      return reply(202)
    }

    const title = text(fields.title).replace(/\s+/g, ' ').trim()
    const parent = text(fields.parent)
    if (!slug(title)) return reply(400, 'Give it a title first.')
    if (title.length > 80) return reply(400, 'That title is too long.')
    if (parent && !nodes.has(parent)) return missing()
    if (members.isFull(place)) return reply(429, TOO_MANY)
    const made = await members.make(member, { title, quote: text(fields.quote).trim(), question, parent })
    return made.id ? json({ id: made.id }) : reply(503, made.reason)
  }

  return (request, response) =>
    answer(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(503, SAFE)
      response.end('try again')
    })
}
