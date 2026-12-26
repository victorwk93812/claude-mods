// What the browser gets. It names a project by its place, never by a path, and
// what it asks goes to the one session it names by `run`.
import { randomBytes } from 'node:crypto'

import { chatOf, countsOf, graphOf, hasConcepts, text } from './concepts.mjs'
import { isSame, readKey } from './key.mjs'
import { TOO_MANY } from './members.mjs'
import { icon, manifest, page } from './page.mjs'
import { tellApart, unlisted } from './projects.mjs'
import { slug } from './text.mjs'

const MAX_BODY = 16 * 1024
const OFFLINE = 'This project is offline. Open Claude Code in it to ask.'
const UNABLE = 'The session in this project has an older version of this mod, which cannot do that. Restart it.'
// So often a line says that it is still there, and looks whether its key is still the one.
const SIGN_MS = 5000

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

/** Waits until a slow reader has taken in what was written, or has gone. */
const roomIn = response =>
  new Promise(resolve => {
    const go = () => {
      for (const name of ['drain', 'close']) response.off(name, go)
      resolve()
    }
    if (response.destroyed) return resolve()
    for (const name of ['drain', 'close']) response.on(name, go)
  })

const SAFE = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }

/**
 * `isKnown` tells requests to a name that this map is reached by from all others, and
 * `codes` (codes.mjs) are what a browser can get the key for.
 */
export function webHandler({ projects, members, codes, isKnown }) {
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

  /**
   * Sends an answer as it is written, until it is over: each time what was added, or
   * all of it where it doesn't go on from before. `at` says where in the text it goes.
   */
  async function stream(request, response, place, id) {
    let wake = () => undefined
    const unwatch = members.watch(place, id, () => wake())
    response.on('close', () => wake())
    // Tailscale and other proxies pass this kind of reply on as it comes.
    response.writeHead(200, { 'content-type': 'text/event-stream', ...SAFE, 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' })
    response.write(': here\n\n')
    const told = { state: '', text: '' }
    try {
      while (!response.destroyed && isSame(request.headers['x-concepts-token'], await readKey())) {
        const { state = '', partial = '' } = members.askAt(place, id) ?? {}
        const isGoingOn = members.isAsking(place, id)
        if (state !== told.state || partial !== told.text) {
          const at = isGoingOn && partial.startsWith(told.text) ? told.text.length : 0
          const isRoom = response.write(`data: ${JSON.stringify({ state, at, add: partial.slice(at) })}\n\n`)
          Object.assign(told, { state, text: partial })
          // A slow line gets the newest once it has taken this in.
          if (!isRoom) await roomIn(response)
        }
        if (!isGoingOn) break
        const now = members.askAt(place, id)
        if (now?.state !== told.state || now.partial !== told.text) continue
        const isChanged = await new Promise(resolve => {
          const timer = setTimeout(() => resolve(false), SIGN_MS)
          wake = () => {
            clearTimeout(timer)
            resolve(true)
          }
        })
        if (!isChanged) response.write(': here\n\n')
      }
    } finally {
      unwatch()
      response.end()
    }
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
        'content-security-policy': `default-src 'none'; connect-src 'self'; img-src 'self'; manifest-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      })
    }

    if (route === 'GET /icon.svg') return reply(200, icon, 'image/svg+xml')
    if (route === 'GET /manifest.webmanifest') return reply(200, manifest, 'application/manifest+json')

    // A code and the key come in a header, which another site can't set without asking, and
    // nothing here allows that. The key is read each time, so a new one counts at once.
    const key = await readKey()
    if (route === 'POST /once') {
      return codes.spend(request.headers['x-concepts-once'], key) ? reply(200, key) : reply(401, 'no such code')
    }
    if (!isSame(request.headers['x-concepts-token'], key)) return reply(401, 'not signed in')
    if (route === 'GET /projects') return json({ projects: await list() })

    if (!['GET /data', 'GET /chat', 'GET /stream', 'POST /open', 'POST /ask', 'POST /new', 'POST /hide', 'POST /stop', 'POST /unclear', 'POST /remove', 'POST /restore'].includes(route)) {
      return reply(404, 'not found')
    }
    const place = url.searchParams.get('place') ?? ''
    const found = await projects.find(place)
    const member = members.at(place)
    const project = found ?? (member && unlisted(member.folder))
    if (!project) return reply(404, "That project isn't listed here. Reload the page.")
    const { run = '', can = [] } = member ?? {}

    if (route === 'GET /data') {
      return json({ run, can, place, project: project.name, nodes: [...(await graphOf(project.folder)).values()] })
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
      return json({ run, can, version, turns: isNew ? turns : null, state, reason, partial })
    }

    if (route === 'GET /stream') return nodes.has(id) ? stream(request, response, place, id) : missing()

    if (route !== 'POST /hide') {
      if (!member) return reply(409, OFFLINE)
      if (request.headers['x-concepts-run'] !== run) return reply(412, 'Another session answers for this project now. Try again.')
    }
    if (route === 'POST /open') {
      if (!nodes.has(id)) return missing()
      members.open(member, id)
      return reply(204)
    }
    if (route === 'POST /stop') {
      if (!nodes.has(id)) return missing()
      if (!members.isAsking(place, id)) return reply(204)
      // The one that is answering, which may no longer be the one that is asked.
      const { member: writer } = members.askAt(place, id)
      if (!writer.can.includes('stop')) return reply(501, UNABLE)
      members.stop(writer, id)
      return reply(202)
    }

    if (route === 'POST /remove') {
      if (!nodes.has(id)) return missing()
      if (!can.includes('remove')) return reply(501, UNABLE)
      const { stamp, reason } = await members.remove(member, id)
      return reason ? reply(503, reason) : json({ stamp })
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
    if (route === 'POST /unclear') {
      if (!nodes.has(id)) return missing()
      if (typeof fields.isUnclear !== 'boolean') return reply(400, 'Say whether it is unclear.')
      if (!can.includes('unclear')) return reply(501, UNABLE)
      members.mark(member, id, fields.isUnclear)
      return reply(202)
    }
    if (route === 'POST /restore') {
      // It is in no graph now, and names a file all the same.
      if (!id || slug(id) !== id || !Number.isSafeInteger(fields.stamp)) return missing()
      if (!can.includes('remove')) return reply(501, UNABLE)
      const { reason } = await members.restore(member, id, fields.stamp)
      return reason ? reply(503, reason) : reply(204)
    }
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
